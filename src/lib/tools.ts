import type { ChatMode, ConfirmRequest, ImageRef, KnowledgeDoc, MemoryScope, Skill } from "../types";
import { backend } from "./backend";
import { commandControl, formatResult, runCommand, timeoutSeconds } from "./commands";
import { searchDocs } from "./knowledge";
import { MEMORY_FILE } from "./memory";
import type { ToolSpec } from "./llm";
import { mcp, toolFunctionNames, type McpImage } from "./mcp";
import { inArea } from "./areas";
import { catalog, compactJson, ResultStore, shouldDefer, slimSchema } from "./saving";
import { Unverified } from "./verify";

const MAX_OUTPUT = 30_000;
/** Risultati di search_files mostrati, e quanti se ne esaminano quando la ricerca è ristretta. */
const MAX_HITS = 100;
const MAX_SCAN = 5000;
/** Caratteri di un file per lettura, di un elenco e di un risultato MCP: il resto si chiede. */
const MAX_READ = 30_000;
const MAX_LIST = 30_000;
const MAX_MCP = 30_000;

/** Strumenti che modificano qualcosa: esclusi in modalità Plan. */
export const MUTATING_TOOLS = ["write_file", "edit_file", "run_command"];

export interface ToolContext {
  workspace?: string;
  skills: Skill[];
  mcpServers: string[];
  knowledge: KnowledgeDoc[];
  /** Assente = build. */
  mode?: ChatMode;
  /** Strumento run_command abilitato nelle Impostazioni. */
  allowCommands?: boolean;
  confirm(req: ConfirmRequest): Promise<boolean>;
  /** Chiamato dopo ogni scrittura approvata, per poterla annullare. */
  onChange?(change: { path: string; before: string | null; after: string }): void;
  /** Ispezione di una pagina della cartella con Go Live (solo app desktop, solo chat interattive). */
  inspectPage?(path: string, screenshot: boolean, signal?: AbortSignal): Promise<ToolOutput>;
  /** Chiamato dopo l'approvazione e prima di eseguire un comando (istantanea della cartella). */
  beforeCommand?(command: string): Promise<void>;
  /** Domanda all'utente con risposte suggerite (modalità Plan); assente = nessuno può rispondere. */
  askUser?(question: AskQuestion, signal?: AbortSignal): Promise<string>;
  /** File e cartelle in cui si può scrivere (sotto-agenti); assente = tutta la cartella. */
  writeScope?: string[];
  /** Strumenti remember/forget; assente = memoria spenta, sotto-agenti e attività pianificate. */
  memory?: MemoryTools;
  /** "Chiedi prima di modificare la memoria": vale anche per write_file ed edit_file su un MEMORY.md. */
  memoryConfirm?: boolean;
  /** Strumenti loop_start/loop_finish; presenti solo con una skill ciclica nelle chat con un solo agente. */
  loop?: LoopTools;
  /** File il cui contenuto è già nel messaggio (allegati): si possono riscrivere senza rileggerli. */
  knownFiles?: { path: string; content: string }[];
  /** Salva un'immagine restituita da uno strumento MCP nella cartella dati della chat. */
  saveToolImage?(name: string, image: McpImage): Promise<ImageRef>;
}

export interface LoopTools {
  /** Avvia il loop e restituisce l'esito per il modello. */
  start(skill: string, goal: string): string;
  finish(summary: string): string;
}

function loopTools(loop: LoopTools): ToolImpl[] {
  return [
    {
      spec: fn(
        "loop_start",
        "Avvia un loop agentico con una skill ciclica già caricata: dopo ogni tua risposta Hexagon ti rilancia, finché non chiami loop_finish.",
        {
          skill: { type: "string", description: "Nome della skill ciclica." },
          goal: { type: "string", description: "Obiettivo del loop, in una o due frasi." },
        },
        ["skill", "goal"],
      ),
      async run(args) {
        return loop.start(str(args, "skill"), str(args, "goal"));
      },
    },
    {
      spec: fn("loop_finish", "Chiude il loop agentico in corso: obiettivo raggiunto, oppure impossibile proseguire.", {
        summary: { type: "string", description: "Com'è finito il lavoro, in poche righe." },
      }, ["summary"]),
      async run(args) {
        return loop.finish(str(args, "summary"));
      },
    },
  ];
}

export type MemoryOp =
  | { action: "add"; scope: MemoryScope; text: string }
  | { action: "update"; scope: MemoryScope; text: string; previous: string }
  | { action: "remove"; scope: MemoryScope; text: string };

export interface MemoryTools {
  /** true se la chat ha una cartella di lavoro (memoria del progetto). */
  project: boolean;
  /** Applica la modifica (con conferma se richiesta) e restituisce l'esito per il modello. */
  change(op: MemoryOp): Promise<string>;
}

function memoryTools(mem: MemoryTools): ToolImpl[] {
  const scopeOf = (args: Record<string, unknown>): MemoryScope => {
    const scope = args.scope === "project" ? "project" : "global";
    if (scope === "project" && !mem.project) throw new Error("Questa chat non ha una cartella di lavoro: usa scope \"global\".");
    return scope;
  };
  const scopeParam = {
    type: "string",
    enum: mem.project ? ["global", "project"] : ["global"],
    description: "\"global\" per ciò che riguarda l'utente (vale in tutte le chat)" +
      (mem.project ? ", \"project\" per ciò che riguarda il progetto della cartella di lavoro." : "."),
  };
  return [
    {
      spec: fn(
        "remember",
        "Salva un ricordo per le chat future: una frase breve e autonoma. Con «replaces» sostituisce un ricordo superato " +
          "(indicane il testo esatto come compare nella sezione Memoria).",
        {
          text: { type: "string", description: "Il ricordo, una frase (massimo 300 caratteri)." },
          scope: scopeParam,
          replaces: { type: "string", description: "Testo esatto del ricordo da sostituire, se ne aggiorna uno." },
        },
        ["text", "scope"],
      ),
      async run(args) {
        const scope = scopeOf(args);
        const text = str(args, "text");
        const previous = typeof args.replaces === "string" && args.replaces.trim() ? args.replaces : undefined;
        return mem.change(previous ? { action: "update", scope, text, previous } : { action: "add", scope, text });
      },
    },
    {
      spec: fn("forget", "Cancella un ricordo non più valido, indicandone il testo esatto.", {
        text: { type: "string", description: "Testo esatto del ricordo da cancellare." },
        scope: scopeParam,
      }, ["text", "scope"]),
      async run(args) {
        return mem.change({ action: "remove", scope: scopeOf(args), text: str(args, "text") });
      },
    },
  ];
}

export interface AskQuestion {
  question: string;
  options: string[];
}

export const ASK_TOOL = "ask_user";
const MAX_OPTIONS = 5;

/** Legge gli argomenti di ask_user, anche quando il modello li manda in forma imperfetta. */
export function parseAsk(args: Record<string, unknown>): AskQuestion {
  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (!question) throw new Error("Parametro «question» mancante");
  const raw = Array.isArray(args.options) ? args.options : [];
  const options = [...new Set(raw.map((o) => (typeof o === "string" ? o : (o as { label?: unknown })?.label)).filter((o): o is string => typeof o === "string" && !!o.trim()).map((o) => o.trim()))];
  return { question, options: options.slice(0, MAX_OPTIONS) };
}

function inspectTool(inspect: NonNullable<ToolContext["inspectPage"]>): ToolImpl {
  return {
    spec: fn(
      "inspect_page",
      "Apre una pagina web della cartella di lavoro con Go Live (server locale) come farebbe un browser e restituisce " +
        "titolo, testo visibile, errori e avvisi della console JavaScript e risorse non caricate, più uno screenshot se richiesto. " +
        "Usalo per verificare pagine HTML/CSS/JS dopo averle create o modificate. Non modifica nulla.",
      {
        path: { type: "string", description: "Percorso relativo della pagina (es. \"index.html\" o \"docs/\"); vuoto = pagina principale." },
        screenshot: { type: "boolean", description: "true per ricevere anche un'immagine della pagina (solo se sai leggere le immagini). Predefinito true." },
      },
    ),
    async run(args, opts) {
      const path = typeof args.path === "string" ? args.path : "";
      if (path.split(/[\\/]/).includes("..")) throw new Error("Percorso non consentito");
      return inspect(path, args.screenshot !== false, opts.signal);
    },
  };
}

function askTool(ask: NonNullable<ToolContext["askUser"]>): ToolImpl {
  return {
    spec: fn(
      ASK_TOOL,
      "Fa una domanda all'utente e attende la risposta. Una sola domanda per chiamata, con 2-4 risposte suggerite brevi; " +
        "l'utente può sceglierne una o scrivere una risposta diversa.",
      {
        question: { type: "string", description: "La domanda, breve e chiara." },
        options: { type: "array", items: { type: "string" }, description: "Da 2 a 4 risposte suggerite, brevi." },
      },
      ["question", "options"],
    ),
    async run(args, opts) {
      const answer = await ask(parseAsk(args), opts.signal);
      return `Risposta dell'utente: ${answer}`;
    },
  };
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Output parziale (comandi in esecuzione). */
  onProgress?(text: string): void;
}

/** Esito di uno strumento: testo per il modello e, se serve, immagini (es. screenshot). */
export interface ToolOutput {
  text: string;
  images?: ImageRef[];
}

interface ToolImpl {
  spec: ToolSpec;
  run(args: Record<string, unknown>, opts: RunOptions): Promise<string | ToolOutput>;
}

function fn(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolSpec {
  return { type: "function", function: { name, description, parameters: { type: "object", properties, required } } };
}

function str(args: Record<string, unknown>, key: string, fallback?: string): string {
  const v = args[key];
  if (typeof v === "string") return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Parametro «${key}» mancante`);
}

function truncate(text: string): string {
  return text.length > MAX_OUTPUT ? text.slice(0, MAX_OUTPUT) + `\n\n[… troncato, ${text.length - MAX_OUTPUT} caratteri omessi]` : text;
}

/** true se tutti gli a capo del file sono CRLF (con a capo misti non si tocca nulla). */
function isCrlf(text: string): boolean {
  return text.includes("\r\n") && !/(^|[^\r])\n/.test(text);
}

function toCrlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

/** Righe da `start` (la prima è 1), al massimo `limit`, entro MAX_READ; se ne restano, dice come continuare. */
export function readRange(text: string, start?: number, limit?: number, onRead?: (from: number, count: number) => void): string {
  const lines = text.split("\n");
  const from = Math.max(1, Math.floor(start ?? 1));
  if (from > lines.length) throw new Error(`Il file ha ${lines.length} righe: la riga ${from} non esiste.`);
  const max = limit && limit >= 1 ? Math.floor(limit) : Infinity;
  const shown: string[] = [];
  for (let size = 0; from - 1 + shown.length < lines.length && shown.length < max; ) {
    const line = lines[from - 1 + shown.length];
    size += line.length + 1;
    if (size > MAX_READ + 1) {
      // Una sola riga più lunga del massimo (file minificati): se ne mostra l'inizio.
      if (!shown.length) shown.push(`${line.slice(0, MAX_READ)}\n[… riga troncata, ${line.length - MAX_READ} caratteri omessi]`);
      break;
    }
    shown.push(line);
  }
  const last = from - 1 + shown.length;
  // Una riga troncata non conta come letta.
  if (shown[0]?.startsWith(lines[from - 1])) onRead?.(from, shown.length);
  const out = shown.join("\n");
  return last < lines.length ? `${out}\n\n[… righe ${from}-${last} di ${lines.length}: per continuare usa start_line ${last + 1}]` : out;
}

function num(args: Record<string, unknown>, key: string): number | undefined {
  const n = Number(args[key] ?? NaN);
  return Number.isFinite(n) ? n : undefined;
}

/** Chiave di un percorso: stesso file anche con «./», barre inverse o maiuscole diverse. */
function pathKey(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".").join("/").toLowerCase();
}

/** true se il percorso porta a un file di memoria, comunque sia scritto («sub/../memory.md», «MEMORY.md.»). */
function isMemoryFile(path: string): boolean {
  const parts: string[] = [];
  for (const p of path.trim().split(/[\\/]/)) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  return parts.at(-1)?.replace(/[. ]+$/, "").toLowerCase() === MEMORY_FILE.toLowerCase();
}

/** Contenuto dei file che il modello conosce per intero, anche letti a pezzi. */
class SeenFiles {
  private whole = new Map<string, string>();
  private parts = new Map<string, { text: string; lines: Set<number> }>();

  get(path: string): string | undefined {
    return this.whole.get(pathKey(path));
  }

  set(path: string, text: string) {
    this.parts.delete(pathKey(path));
    this.whole.set(pathKey(path), text);
  }

  /** Righe lette da `from` (la prima è 1); se il file è cambiato fra una lettura e l'altra si ricomincia. */
  read(path: string, text: string, from: number, count: number) {
    const key = pathKey(path);
    const part = this.parts.get(key);
    const lines = part?.text === text ? part.lines : new Set<number>();
    for (let i = 0; i < count; i++) lines.add(from + i);
    this.parts.set(key, { text, lines });
    if (lines.size >= text.split("\n").length) this.set(path, text);
  }

  forget(path: string) {
    this.whole.delete(pathKey(path));
    this.parts.delete(pathKey(path));
  }
}

/** Sostituisce `oldText` con `newText`, che deve comparire una sola volta. */
export function applyEdit(content: string, oldText: string, newText: string): string {
  if (!oldText) throw new Error("«old_text» non può essere vuoto");
  // I modelli scrivono a capo semplici: nei file Windows (CRLF) il testo non si troverebbe mai.
  if (isCrlf(content)) [oldText, newText] = [toCrlf(oldText), toCrlf(newText)];
  const first = content.indexOf(oldText);
  if (first === -1) throw new Error("Testo da sostituire non trovato nel file. Rileggi il file e riprova.");
  if (content.indexOf(oldText, first + 1) !== -1) {
    const lines: number[] = [];
    for (let at = first; at !== -1 && lines.length < 10; at = content.indexOf(oldText, at + 1)) lines.push(content.slice(0, at).split("\n").length);
    throw new Error(`Il testo da sostituire compare più volte (righe ${lines.join(", ")}): includi più righe di contesto per renderlo unico.`);
  }
  return content.slice(0, first) + newText + content.slice(first + oldText.length);
}

function commandTool(root: string, unverified: Unverified, confirm: ToolContext["confirm"], beforeCommand?: ToolContext["beforeCommand"]): ToolImpl {
  return {
    spec: fn(
      "run_command",
      "Esegue un comando nella cartella di lavoro (test, build, git…). Non usarlo per leggere o modificare file.",
      {
        command: { type: "string", description: "Riga di comando." },
        timeout_seconds: { type: "number", description: "Predefinito 120, massimo 600." },
      },
      ["command"],
    ),
    async run(args, opts) {
      const command = str(args, "command").trim();
      if (!command) throw new Error("Comando vuoto");
      const ok = await confirm({ kind: "command", command, cwd: root });
      unverified.ran(command);
      if (!ok) {
        return "L'utente ha rifiutato il comando. Chiedi come preferisce procedere.";
      }
      // Un'istantanea non riuscita non blocca il comando: semplicemente non sarà annullabile.
      await beforeCommand?.(command).catch(() => {});
      const seconds = timeoutSeconds(args.timeout_seconds);
      const result = await runCommand(root, command, seconds, { ...opts, signal: commandControl.signal(opts.signal) });
      return formatResult(result, seconds);
    },
  };
}

/** `seen`: contenuto dei file che il modello conosce per intero; senza, una riscrittura perderebbe ciò che non ha letto. */
function workspaceTools(root: string, ctx: ToolContext, seen: SeenFiles, unverified: Unverified): ToolImpl[] {
  const { confirm } = ctx;
  const requireSeen = (path: string, before: string) => {
    // La scrittura fuori area ha un errore suo, più utile (vedi write).
    if (!before.trim() || (ctx.writeScope && !inArea(path, ctx.writeScope))) return;
    const known = seen.get(path);
    if (known === before) return;
    throw new Error(
      known === undefined
        ? `${path} esiste già e non l'hai letto per intero: leggilo con read_file prima di riscriverlo, oppure cambia solo una parte con edit_file.`
        : `${path} è cambiato da quando l'hai letto: rileggilo con read_file prima di riscriverlo.`,
    );
  };
  const write = async (path: string, before: string | null, after: string, wholeFile = false) => {
    if (ctx.writeScope && !inArea(path, ctx.writeScope)) {
      throw new Error(
        ctx.writeScope.length
          ? `File fuori dalla tua area: puoi modificare solo ${ctx.writeScope.join(", ")}. Gli altri file sono assegnati ad altri agenti.`
          : "Il tuo compito è di sola lettura: non puoi modificare file.",
      );
    }
    const memory = ctx.memoryConfirm && isMemoryFile(path) ? true : undefined;
    if (!(await confirm({ kind: "write", path, before, after, ...(memory && { memory }) }))) {
      return "L'utente ha rifiutato la modifica. Chiedi come preferisce procedere.";
    }
    await (await backend()).write(root, path, after);
    unverified.wrote(path);
    ctx.onChange?.({ path, before, after });
    // Dopo edit_file si conosce tutto il file solo se lo si conosceva già.
    if (before === null || wholeFile || seen.get(path) === before) seen.set(path, after);
    return before === null ? `File creato: ${path}` : `File aggiornato: ${path}`;
  };

  return [
    {
      spec: fn("list_files", "Elenca file e cartelle.", {
        path: { type: "string", description: "Cartella (vuoto = radice)." },
        recursive: { type: "boolean", description: "Includi le sottocartelle." },
      }),
      async run(args) {
        const entries = await (await backend()).list(root, str(args, "path", ""), args.recursive === true);
        if (!entries.length) return "(cartella vuota)";
        const lines = entries.map((e) => (e.isDir ? `${e.path}/` : `${e.path} (${e.size} B)`));
        // Con le sottocartelle, le cartelle si vedono già dai percorsi dei file: restano solo quelle vuote.
        const parents = new Set(entries.map((e) => e.path.slice(0, e.path.lastIndexOf("/") + 1)));
        const shown = args.recursive === true ? lines.filter((l) => !parents.has(l)) : lines;
        let n = 0;
        for (let size = 0; n < shown.length && (size += shown[n].length + 1) <= MAX_LIST; ) n++;
        const list = shown.slice(0, n).join("\n");
        return n < shown.length ? `${list}\n\n[… altri ${shown.length - n}: elenca una sottocartella con path]` : list;
      },
    },
    {
      spec: fn("read_file", "Legge un file di testo, anche solo in parte.", {
        path: { type: "string" },
        start_line: { type: "number", description: "Prima riga (predefinito 1)." },
        max_lines: { type: "number" },
      }, ["path"]),
      async run(args) {
        const path = str(args, "path");
        const text = await (await backend()).read(root, path);
        if (text === null) throw new Error(`File non trovato: ${path}`);
        const start = num(args, "start_line");
        return readRange(text, start, num(args, "max_lines"), (from, count) => seen.read(path, text, from, count));
      },
    },
    {
      spec: fn("search_files", "Cerca un testo nei file, senza distinguere maiuscole.", {
        query: { type: "string", description: "Testo semplice, non un'espressione regolare." },
        path: { type: "string", description: "Facoltativo: cerca solo in questa cartella o file." },
        extension: { type: "string", description: "Facoltativo: solo i file con questa estensione." },
      }, ["query"]),
      async run(args) {
        const scope = pathKey(str(args, "path", ""));
        const ext = str(args, "extension", "").trim().replace(/^[*.]+/, "").toLowerCase();
        const limit = scope || ext ? MAX_SCAN : MAX_HITS + 1;
        const found = await (await backend()).search(root, str(args, "query"), limit);
        const hits = found.filter((h) => {
          const p = pathKey(h.path);
          return (!scope || p === scope || p.startsWith(`${scope}/`)) && (!ext || p.endsWith(`.${ext}`));
        });
        const cut = hits.length > MAX_HITS || found.length >= MAX_SCAN;
        const note = cut ? "\n\n[… elenco incompleto: restringi la ricerca con un testo più preciso, path o extension]" : "";
        if (!hits.length) return `Nessun risultato.${note}`;
        // Il percorso una volta per file.
        const byFile = new Map<string, string[]>();
        for (const h of hits.slice(0, MAX_HITS)) byFile.set(h.path, [...(byFile.get(h.path) ?? []), `${h.line}: ${h.text}`]);
        return [...byFile].map(([path, lines]) => (lines.length === 1 ? `${path}:${lines[0]}` : `${path}\n  ${lines.join("\n  ")}`)).join("\n") + note;
      },
    },
    {
      spec: fn("write_file", "Crea un file o lo riscrive per intero. Per cambiarne una parte usa edit_file.", {
        path: { type: "string" },
        content: { type: "string" },
      }, ["path", "content"]),
      async run(args) {
        const path = str(args, "path");
        const before = await (await backend()).read(root, path);
        const content = str(args, "content");
        if (before !== null) requireSeen(path, before);
        return write(path, before, before !== null && isCrlf(before) ? toCrlf(content) : content, true);
      },
    },
    {
      spec: fn("edit_file", "Sostituisce in un file un testo esatto, che deve comparire una sola volta.", {
        path: { type: "string" },
        old_text: { type: "string", description: "Il minimo che lo rende unico." },
        new_text: { type: "string" },
      }, ["path", "old_text", "new_text"]),
      async run(args) {
        const path = str(args, "path");
        const before = await (await backend()).read(root, path);
        if (before === null) throw new Error(`File non trovato: ${path}`);
        return write(path, before, applyEdit(before, str(args, "old_text"), str(args, "new_text")));
      },
    },
  ];
}

function skillTools(skills: Skill[]): ToolImpl[] {
  const find = (name: string) => {
    const s = skills.find((x) => x.name === name || x.folder === name);
    if (!s) throw new Error(`Skill non trovata: ${name}. Disponibili: ${skills.map((x) => x.name).join(", ")}`);
    return s;
  };
  return [
    {
      spec: fn("load_skill", "Carica le istruzioni complete di una skill.", {
        name: { type: "string", description: "Nome della skill." },
      }, ["name"]),
      async run(args) {
        const s = find(str(args, "name"));
        const files = (await (await backend()).list(null, `skills/${s.folder}`, true))
          .filter((f) => !f.isDir && f.name !== "SKILL.md")
          .map((f) => f.path.replace(`skills/${s.folder}/`, ""));
        const extra = files.length
          ? `\n\n---\nFile aggiuntivi della skill (leggibili con read_skill_file): ${files.join(", ")}`
          : "";
        return truncate(s.body + extra);
      },
    },
    {
      spec: fn("read_skill_file", "Legge un file aggiuntivo all'interno di una skill.", {
        name: { type: "string", description: "Nome della skill." },
        path: { type: "string", description: "Percorso relativo del file nella skill." },
      }, ["name", "path"]),
      async run(args) {
        const s = find(str(args, "name"));
        const rel = str(args, "path");
        if (rel.split(/[\\/]/).includes("..")) throw new Error("Percorso non consentito");
        const text = await (await backend()).read(null, `skills/${s.folder}/${rel}`);
        if (text === null) throw new Error(`File non trovato nella skill: ${rel}`);
        return truncate(text);
      },
    },
  ];
}

function knowledgeTools(docs: KnowledgeDoc[]): ToolImpl[] {
  return [
    {
      spec: fn("search_knowledge", "Cerca altri passaggi nei documenti della knowledge.", {
        query: { type: "string", description: "Parole chiave da cercare." },
      }, ["query"]),
      async run(args) {
        const found = searchDocs(docs, str(args, "query"), 8);
        if (!found.length) return "Nessun passaggio pertinente.";
        return truncate(found.map((s) => `${s.docName} (parte ${s.chunk + 1}):\n${s.text}`).join("\n\n---\n\n"));
      },
    },
  ];
}

function mcpTools(servers: string[], results: ResultStore, confirm: ToolContext["confirm"], saveImage?: ToolContext["saveToolImage"]): ToolImpl[] {
  // Un server indicato due volte, o che ripete uno strumento, conta una volta sola.
  const unique = new Map(mcp.ready(servers).flatMap((server) => server.tools.map((tool) => [JSON.stringify([server.name, tool.name]), { server, tool }] as const)));
  const found = [...unique.values()];
  const names = toolFunctionNames(found.map(({ server, tool }) => ({ server: server.name, tool: tool.name })));
  return found.map(({ server, tool }, i) => ({
    spec: {
      type: "function" as const,
      function: {
        name: names[i],
        description: `[MCP ${server.name}] ${tool.description ?? tool.name}`.slice(0, 1024),
        parameters: (slimSchema(tool.inputSchema) as Record<string, unknown> | undefined) ?? { type: "object", properties: {} },
      },
    },
    async run(args: Record<string, unknown>) {
      if (!(await confirm({ kind: "mcp", server: server.name, tool: tool.name, args }))) {
        return "L'utente ha rifiutato la chiamata allo strumento.";
      }
      const res = await mcp.call(server.name, tool.name, args);
      if (res.isError) throw new Error(res.text);
      // Un'immagine in un formato non supportato resta solo nominata nel testo.
      const saved = await Promise.all((res.images ?? []).map((img) => saveImage?.(`${tool.name}`, img).catch(() => undefined)));
      return { text: results.keep(compactJson(res.text), MAX_MCP), images: saved.filter((img) => !!img) };
    },
  }));
}

/** Lettura a pezzi dei risultati MCP lunghi. */
function resultTool(results: ResultStore): ToolImpl {
  return {
    spec: fn("read_result", "Legge il resto di un risultato troncato, o le parti che contengono un testo.", {
      id: { type: "number" },
      query: { type: "string" },
      offset: { type: "number" },
    }, ["id"]),
    async run(args) {
      return results.read(num(args, "id") ?? 0, str(args, "query", "").trim(), Math.max(0, Math.floor(num(args, "offset") ?? 0)), MAX_MCP);
    },
  };
}

/** Con molti strumenti MCP si manda solo il catalogo: gli schemi si chiedono, e restano in cronologia. */
function deferred(tools: ToolImpl[]): ToolImpl[] {
  const byName = new Map(tools.map((t) => [t.spec.function.name, t]));
  const pick = (name: string) => {
    const t = byName.get(name.trim());
    if (!t) throw new Error(`Strumento sconosciuto: ${name}. Usa un nome del catalogo di find_tools.`);
    return t;
  };
  return [
    {
      spec: fn("find_tools", `Restituisce gli schemi degli strumenti indicati, da usare con call_tool. Catalogo:\n${catalog(tools.map((t) => t.spec))}`, {
        names: { type: "array", items: { type: "string" }, description: "Nomi dal catalogo, tutti quelli che servono." },
      }, ["names"]),
      async run(args) {
        const names = (Array.isArray(args.names) ? args.names : [args.names]).filter((n): n is string => typeof n === "string");
        if (!names.length) throw new Error("Parametro «names» mancante");
        return names.map((n) => JSON.stringify(pick(n).spec.function)).join("\n");
      },
    },
    {
      spec: fn("call_tool", "Esegue uno strumento del catalogo di find_tools, dopo averne letto lo schema.", {
        name: { type: "string" },
        args: { type: "object", description: "Argomenti secondo lo schema." },
      }, ["name"]),
      async run(args, opts) {
        const tool = pick(str(args, "name"));
        const raw = typeof args.args === "string" ? (JSON.parse(args.args || "{}") as unknown) : args.args ?? {};
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("«args» deve essere un oggetto JSON");
        return tool.run(raw as Record<string, unknown>, opts);
      },
    },
  ];
}

export class Toolbox {
  private tools = new Map<string, ToolImpl>();
  /** Codice scritto e non ancora verificato (vedi verify.ts). */
  readonly unverified = new Unverified();
  private seen: SeenFiles;

  constructor(ctx: ToolContext) {
    this.seen = new SeenFiles();
    for (const f of ctx.knownFiles ?? []) this.seen.set(f.path, f.content);
    const results = new ResultStore();
    const remote = mcpTools(ctx.mcpServers, results, ctx.confirm, ctx.saveToolImage);
    const all = [
      ...(ctx.workspace ? workspaceTools(ctx.workspace, ctx, this.seen, this.unverified) : []),
      ...(ctx.workspace && ctx.allowCommands ? [commandTool(ctx.workspace, this.unverified, ctx.confirm, ctx.beforeCommand)] : []),
      ...(ctx.skills.length ? skillTools(ctx.skills) : []),
      ...(ctx.knowledge.length ? knowledgeTools(ctx.knowledge) : []),
      ...(shouldDefer(remote.map((t) => t.spec)) ? deferred(remote) : remote),
      ...(remote.length ? [resultTool(results)] : []),
      ...(ctx.mode === "plan" && ctx.askUser ? [askTool(ctx.askUser)] : []),
      ...(ctx.workspace && ctx.inspectPage ? [inspectTool(ctx.inspectPage)] : []),
      ...(ctx.memory ? memoryTools(ctx.memory) : []),
      ...(ctx.loop ? loopTools(ctx.loop) : []),
    ];
    for (const t of all) {
      // In modalità Plan il modello può solo leggere: niente scritture né comandi.
      if (ctx.mode === "plan" && MUTATING_TOOLS.includes(t.spec.function.name)) continue;
      this.tools.set(t.spec.function.name, t);
    }
  }

  /** Il contenuto del file non è più nel contesto: per riscriverlo va riletto. */
  forget(path: string) {
    this.seen.forget(path);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  specs(): ToolSpec[] {
    return [...this.tools.values()].map((t) => t.spec);
  }

  /** Esegue uno strumento e restituisce sempre un testo per il modello, anche in caso di errore. */
  async run(name: string, rawArgs: string, opts: RunOptions = {}): Promise<{ output: string; error: boolean; images?: ImageRef[] }> {
    const tool = this.tools.get(name);
    if (!tool) return { output: `Strumento sconosciuto: ${name}`, error: true };
    let args: Record<string, unknown>;
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return { output: "Argomenti non validi: serve un oggetto JSON.", error: true };
    }
    try {
      const res = await tool.run(args, opts);
      return typeof res === "string" ? { output: res, error: false } : { output: res.text, error: false, images: res.images };
    } catch (e) {
      return { output: `Errore: ${e instanceof Error ? e.message : String(e)}`, error: true };
    }
  }
}
