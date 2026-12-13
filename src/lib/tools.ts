import { pick, t } from "../i18n";
import { evidenceSchema, tasksSchema } from "./loopPlan";
import { noteFields } from "./loopNotes";
import type { ChatMessage, ChatMode, ConfirmRequest, ImageRef, KnowledgeDoc, MemoryScope, Skill, TokenUsage } from "../types";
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
  start(skill: string, goal: string, tasks: unknown): string;
  extend(tasks: unknown): string;
  notes?: {
    record(args: Record<string, unknown>): string;
    recall(task: unknown): string;
  };
  submit(summary: string, outcome: "completed" | "blocked" | "failed", opts: RunOptions, evidence: unknown, task?: number): Promise<ToolOutput>;
}

function loopTools(loop: LoopTools): ToolImpl[] {
  const notes = loop.notes;
  const notebook: ToolImpl[] = notes ? [
    {
      spec: fn("loop_note", t.prompt.noteRecord, noteFields, ["task"]),
      async run(args) { return notes.record(args); },
    },
    {
      spec: fn("loop_recall", t.prompt.noteRecall, { task: noteFields.task }, ["task"]),
      async run(args) { return notes.recall(args.task); },
    },
  ] : [];
  return [
    ...notebook,
    {
      spec: fn(
        "loop_start",
        t.prompt.planStart,
        {
          tasks: tasksSchema,
          skill: { type: "string", description: pick("Nome della skill ciclica.", "Name of the cyclic skill.") },
          goal: { type: "string", description: pick("Obiettivo del loop, in una o due frasi.", "Goal of the loop, in one or two sentences.") },
        },
        ["skill", "goal", "tasks"],
      ),
      async run(args) {
        return loop.start(str(args, "skill"), str(args, "goal"), args.tasks);
      },
    },
    {
      spec: fn("loop_extend", t.prompt.planExtend, { tasks: tasksSchema }, ["tasks"]),
      async run(args) { return loop.extend(args.tasks); },
    },
    {
      spec: fn("loop_task", t.prompt.planTask, {
        task: { type: "integer", minimum: 1 }, evidence: evidenceSchema,
      }, ["task", "evidence"]),
      async run(args, opts) {
        if (typeof args.task !== "number" || !Number.isInteger(args.task)) throw new Error(t.prompt.planTask);
        return loop.submit("", "completed", opts, args.evidence, args.task);
      },
    },
    {
      spec: fn("loop_finish", t.prompt.planFinish, {
        evidence: evidenceSchema,
        outcome: { type: "string", enum: ["completed", "blocked", "failed"] },
        summary: { type: "string", description: pick("Com'è finito il lavoro, in poche righe.", "How the work ended, in a few lines.") },
      }, ["summary", "outcome"]),
      async run(args, opts) {
        const outcome = str(args, "outcome", "completed");
        if (outcome !== "completed" && outcome !== "blocked" && outcome !== "failed") throw new Error(pick("Esito non valido.", "Invalid outcome."));
        return loop.submit(str(args, "summary"), outcome, opts, args.evidence);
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
    if (scope === "project" && !mem.project) throw new Error(pick("Questa chat non ha una cartella di lavoro: usa scope \"global\".", "This chat has no working folder: use scope \"global\"."));
    return scope;
  };
  const scopeParam = {
    type: "string",
    enum: mem.project ? ["global", "project"] : ["global"],
    description: pick("\"global\" per ciò che riguarda l'utente (vale in tutte le chat)", "\"global\" for what concerns the user (applies in all chats)") +
      (mem.project ? pick(", \"project\" per ciò che riguarda il progetto della cartella di lavoro.", ", \"project\" for what concerns the working folder's project.") : "."),
  };
  return [
    {
      spec: fn(
        "remember",
        pick("Salva un ricordo per le chat future: una frase breve e autonoma. Con «replaces» sostituisce un ricordo superato ", "Saves a memory for future chats: one short, self-contained sentence. With \"replaces\" it replaces an outdated memory ") +
          pick("(indicane il testo esatto come compare nella sezione Memoria).", "(give its exact text as it appears in the Memory section)."),
        {
          text: { type: "string", description: pick("Il ricordo, una frase (massimo 300 caratteri).", "The memory, one sentence (at most 300 characters).") },
          scope: scopeParam,
          replaces: { type: "string", description: pick("Testo esatto del ricordo da sostituire, se ne aggiorna uno.", "Exact text of the memory to replace, if updating one.") },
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
      spec: fn("forget", pick("Cancella un ricordo non più valido, indicandone il testo esatto.", "Deletes a memory that is no longer valid, giving its exact text."), {
        text: { type: "string", description: pick("Testo esatto del ricordo da cancellare.", "Exact text of the memory to delete.") },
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
  if (!question) throw new Error(pick("Parametro «question» mancante", "Missing parameter \"question\""));
  const raw = Array.isArray(args.options) ? args.options : [];
  const options = [...new Set(raw.map((o) => (typeof o === "string" ? o : (o as { label?: unknown })?.label)).filter((o): o is string => typeof o === "string" && !!o.trim()).map((o) => o.trim()))];
  return { question, options: options.slice(0, MAX_OPTIONS) };
}

function inspectTool(inspect: NonNullable<ToolContext["inspectPage"]>): ToolImpl {
  return {
    spec: fn(
      "inspect_page",
      pick("Apre una pagina web della cartella di lavoro con Go Live (server locale) come farebbe un browser e restituisce ", "Opens a web page of the working folder with Go Live (local server) as a browser would and returns ") +
        pick("titolo, testo visibile, errori e avvisi della console JavaScript e risorse non caricate, più uno screenshot se richiesto. ", "title, visible text, JavaScript console errors and warnings and resources that failed to load, plus a screenshot if requested. ") +
        pick("Usalo per verificare pagine HTML/CSS/JS dopo averle create o modificate. Non modifica nulla.", "Use it to verify HTML/CSS/JS pages after creating or modifying them. It changes nothing."),
      {
        path: { type: "string", description: pick("Percorso relativo della pagina (es. \"index.html\" o \"docs/\"); vuoto = pagina principale.", "Relative path of the page (e.g. \"index.html\" or \"docs/\"); empty = main page.") },
        screenshot: { type: "boolean", description: pick("true per ricevere anche un'immagine della pagina (solo se sai leggere le immagini). Predefinito true.", "true to also receive an image of the page (only if you can read images). Default true.") },
      },
    ),
    async run(args, opts) {
      const path = typeof args.path === "string" ? args.path : "";
      if (path.split(/[\\/]/).includes("..")) throw new Error(pick("Percorso non consentito", "Path not allowed"));
      return inspect(path, args.screenshot !== false, opts.signal);
    },
  };
}

function askTool(ask: NonNullable<ToolContext["askUser"]>): ToolImpl {
  return {
    spec: fn(
      ASK_TOOL,
      pick("Fa una domanda all'utente e attende la risposta. Una sola domanda per chiamata, con 2-4 risposte suggerite brevi; ", "Asks the user a question and waits for the answer. One question per call, with 2-4 short suggested answers; ") +
        pick("l'utente può sceglierne una o scrivere una risposta diversa.", "the user can pick one or write a different answer."),
      {
        question: { type: "string", description: pick("La domanda, breve e chiara.", "The question, short and clear.") },
        options: { type: "array", items: { type: "string" }, description: pick("Da 2 a 4 risposte suggerite, brevi.", "2 to 4 short suggested answers.") },
      },
      ["question", "options"],
    ),
    async run(args, opts) {
      const answer = await ask(parseAsk(args), opts.signal);
      return pick(`Risposta dell'utente: ${answer}`, `User's answer: ${answer}`);
    },
  };
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Una pausa del loop può annullare l'attesa, ma non il processo già avviato. */
  finishCommand?: boolean;
  /** Output parziale (comandi in esecuzione). */
  onProgress?(text: string): void;
}

/** Esito di uno strumento: testo per il modello e, se serve, immagini (es. screenshot). */
export interface ToolOutput {
  text: string;
  commandStatus?: ChatMessage["commandStatus"];
  writtenPath?: string;
  goalReview?: ChatMessage["goalReview"];
  finalPlan?: ChatMessage["finalPlan"];
  reviewUsage?: TokenUsage;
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
  throw new Error(pick(`Parametro «${key}» mancante`, `Missing parameter "${key}"`));
}

function truncate(text: string): string {
  return text.length > MAX_OUTPUT ? text.slice(0, MAX_OUTPUT) + pick(`\n\n[… troncato, ${text.length - MAX_OUTPUT} caratteri omessi]`, `\n\n[… truncated, ${text.length - MAX_OUTPUT} characters omitted]`) : text;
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
  if (from > lines.length) throw new Error(pick(`Il file ha ${lines.length} righe: la riga ${from} non esiste.`, `The file has ${lines.length} lines: line ${from} does not exist.`));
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
  return last < lines.length ? pick(`${out}\n\n[… righe ${from}-${last} di ${lines.length}: per continuare usa start_line ${last + 1}]`, `${out}\n\n[… lines ${from}-${last} of ${lines.length}: to continue use start_line ${last + 1}]`) : out;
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
  if (!oldText) throw new Error(pick("«old_text» non può essere vuoto", "\"old_text\" cannot be empty"));
  // I modelli scrivono a capo semplici: nei file Windows (CRLF) il testo non si troverebbe mai.
  if (isCrlf(content)) [oldText, newText] = [toCrlf(oldText), toCrlf(newText)];
  const first = content.indexOf(oldText);
  if (first === -1) throw new Error(pick("Testo da sostituire non trovato nel file. Rileggi il file e riprova.", "Text to replace not found in the file. Re-read the file and try again."));
  if (content.indexOf(oldText, first + 1) !== -1) {
    const lines: number[] = [];
    for (let at = first; at !== -1 && lines.length < 10; at = content.indexOf(oldText, at + 1)) lines.push(content.slice(0, at).split("\n").length);
    throw new Error(pick(`Il testo da sostituire compare più volte (righe ${lines.join(", ")}): includi più righe di contesto per renderlo unico.`, `The text to replace appears more than once (lines ${lines.join(", ")}): include more lines of context to make it unique.`));
  }
  return content.slice(0, first) + newText + content.slice(first + oldText.length);
}

function commandTool(root: string, unverified: Unverified, confirm: ToolContext["confirm"], beforeCommand?: ToolContext["beforeCommand"]): ToolImpl {
  return {
    spec: fn(
      "run_command",
      pick("Esegue un comando nella cartella di lavoro (test, build, git…). Non usarlo per leggere o modificare file.", "Runs a command in the working folder (tests, build, git…). Do not use it to read or modify files."),
      {
        command: { type: "string", description: pick("Riga di comando.", "Command line.") },
        timeout_seconds: { type: "number", description: pick("Predefinito 120, massimo 600.", "Default 120, maximum 600.") },
      },
      ["command"],
    ),
    async run(args, opts) {
      const command = str(args, "command").trim();
      if (!command) throw new Error(pick("Comando vuoto", "Empty command"));
      const ok = await confirm({ kind: "command", command, cwd: root });
      if (opts.signal?.aborted) return t.prompt.interrupted;
      unverified.ran(command);
      if (!ok) {
        return { commandStatus: "denied", text: pick("L'utente ha rifiutato il comando. Chiedi come preferisce procedere.", "The user rejected the command. Ask how they prefer to proceed.") };
      }
      // Un'istantanea non riuscita non blocca il comando: semplicemente non sarà annullabile.
      await beforeCommand?.(command).catch(() => {});
      if (opts.signal?.aborted) return t.prompt.interrupted;
      const seconds = timeoutSeconds(args.timeout_seconds);
      const signal = commandControl.signal(opts.finishCommand ? undefined : opts.signal);
      try {
        const result = await runCommand(root, command, seconds, { ...opts, signal });
        return { text: formatResult(result, seconds), commandStatus: result.code === 0 && !result.timedOut && !result.aborted ? "passed" : "failed" };
      } finally {
        commandControl.release(signal);
      }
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
        ? pick(`${path} esiste già e non l'hai letto per intero: leggilo con read_file prima di riscriverlo, oppure cambia solo una parte con edit_file.`, `${path} already exists and you have not read it in full: read it with read_file before rewriting it, or change only a part with edit_file.`)
        : pick(`${path} è cambiato da quando l'hai letto: rileggilo con read_file prima di riscriverlo.`, `${path} has changed since you read it: re-read it with read_file before rewriting it.`),
    );
  };
  const write = async (path: string, before: string | null, after: string, wholeFile = false) => {
    if (ctx.writeScope && !inArea(path, ctx.writeScope)) {
      throw new Error(
        ctx.writeScope.length
          ? pick(`File fuori dalla tua area: puoi modificare solo ${ctx.writeScope.join(", ")}. Gli altri file sono assegnati ad altri agenti.`, `File outside your area: you can only modify ${ctx.writeScope.join(", ")}. The other files are assigned to other agents.`)
          : pick("Il tuo compito è di sola lettura: non puoi modificare file.", "Your task is read-only: you cannot modify files."),
      );
    }
    const memory = ctx.memoryConfirm && isMemoryFile(path) ? true : undefined;
    if (!(await confirm({ kind: "write", path, before, after, ...(memory && { memory }) }))) {
      return pick("L'utente ha rifiutato la modifica. Chiedi come preferisce procedere.", "The user rejected the change. Ask how they prefer to proceed.");
    }
    await (await backend()).write(root, path, after);
    unverified.wrote(path);
    ctx.onChange?.({ path, before, after });
    // Dopo edit_file si conosce tutto il file solo se lo si conosceva già.
    if (before === null || wholeFile || seen.get(path) === before) seen.set(path, after);
    return { writtenPath: path, text: before === null ? pick(`File creato: ${path}`, `File created: ${path}`) : pick(`File aggiornato: ${path}`, `File updated: ${path}`) };
  };

  return [
    {
      spec: fn("list_files", pick("Elenca file e cartelle.", "Lists files and folders."), {
        path: { type: "string", description: pick("Cartella (vuoto = radice).", "Folder (empty = root).") },
        recursive: { type: "boolean", description: pick("Includi le sottocartelle.", "Include subfolders.") },
      }),
      async run(args) {
        const entries = await (await backend()).list(root, str(args, "path", ""), args.recursive === true);
        if (!entries.length) return pick("(cartella vuota)", "(empty folder)");
        const lines = entries.map((e) => (e.isDir ? `${e.path}/` : `${e.path} (${e.size} B)`));
        // Con le sottocartelle, le cartelle si vedono già dai percorsi dei file: restano solo quelle vuote.
        const parents = new Set(entries.map((e) => e.path.slice(0, e.path.lastIndexOf("/") + 1)));
        const shown = args.recursive === true ? lines.filter((l) => !parents.has(l)) : lines;
        let n = 0;
        for (let size = 0; n < shown.length && (size += shown[n].length + 1) <= MAX_LIST; ) n++;
        const list = shown.slice(0, n).join("\n");
        return n < shown.length ? pick(`${list}\n\n[… altri ${shown.length - n}: elenca una sottocartella con path]`, `${list}\n\n[… ${shown.length - n} more: list a subfolder with path]`) : list;
      },
    },
    {
      spec: fn("read_file", pick("Legge un file di testo, anche solo in parte.", "Reads a text file, even only partially."), {
        path: { type: "string" },
        start_line: { type: "number", description: pick("Prima riga (predefinito 1).", "First line (default 1).") },
        max_lines: { type: "number" },
      }, ["path"]),
      async run(args) {
        const path = str(args, "path");
        const text = await (await backend()).read(root, path);
        if (text === null) throw new Error(pick(`File non trovato: ${path}`, `File not found: ${path}`));
        const start = num(args, "start_line");
        return readRange(text, start, num(args, "max_lines"), (from, count) => seen.read(path, text, from, count));
      },
    },
    {
      spec: fn("search_files", pick("Cerca un testo nei file, senza distinguere maiuscole.", "Searches for a text in the files, case-insensitive."), {
        query: { type: "string", description: pick("Testo semplice, non un'espressione regolare.", "Plain text, not a regular expression.") },
        path: { type: "string", description: pick("Facoltativo: cerca solo in questa cartella o file.", "Optional: search only in this folder or file.") },
        extension: { type: "string", description: pick("Facoltativo: solo i file con questa estensione.", "Optional: only files with this extension.") },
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
        const note = cut ? pick("\n\n[… elenco incompleto: restringi la ricerca con un testo più preciso, path o extension]", "\n\n[… incomplete list: narrow the search with more precise text, path or extension]") : "";
        if (!hits.length) return pick(`Nessun risultato.${note}`, `No results.${note}`);
        // Il percorso una volta per file.
        const byFile = new Map<string, string[]>();
        for (const h of hits.slice(0, MAX_HITS)) byFile.set(h.path, [...(byFile.get(h.path) ?? []), `${h.line}: ${h.text}`]);
        return [...byFile].map(([path, lines]) => (lines.length === 1 ? `${path}:${lines[0]}` : `${path}\n  ${lines.join("\n  ")}`)).join("\n") + note;
      },
    },
    {
      spec: fn("write_file", pick("Crea un file o lo riscrive per intero. Per cambiarne una parte usa edit_file.", "Creates a file or rewrites it entirely. To change a part of it use edit_file."), {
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
      spec: fn("edit_file", pick("Sostituisce in un file un testo esatto, che deve comparire una sola volta.", "Replaces an exact text in a file, which must appear only once."), {
        path: { type: "string" },
        old_text: { type: "string", description: pick("Il minimo che lo rende unico.", "The minimum that makes it unique.") },
        new_text: { type: "string" },
      }, ["path", "old_text", "new_text"]),
      async run(args) {
        const path = str(args, "path");
        const before = await (await backend()).read(root, path);
        if (before === null) throw new Error(pick(`File non trovato: ${path}`, `File not found: ${path}`));
        return write(path, before, applyEdit(before, str(args, "old_text"), str(args, "new_text")));
      },
    },
  ];
}

function skillTools(skills: Skill[]): ToolImpl[] {
  const find = (name: string) => {
    const s = skills.find((x) => x.name === name || x.folder === name);
    if (!s) throw new Error(pick(`Skill non trovata: ${name}. Disponibili: ${skills.map((x) => x.name).join(", ")}`, `Skill not found: ${name}. Available: ${skills.map((x) => x.name).join(", ")}`));
    return s;
  };
  return [
    {
      spec: fn("load_skill", pick("Carica le istruzioni complete di una skill.", "Loads the full instructions of a skill."), {
        name: { type: "string", description: pick("Nome della skill.", "Name of the skill.") },
      }, ["name"]),
      async run(args) {
        const s = find(str(args, "name"));
        const files = (await (await backend()).list(null, `skills/${s.folder}`, true))
          .filter((f) => !f.isDir && f.name !== "SKILL.md")
          .map((f) => f.path.replace(`skills/${s.folder}/`, ""));
        const extra = files.length
          ? pick(`\n\n---\nFile aggiuntivi della skill (leggibili con read_skill_file): ${files.join(", ")}`, `\n\n---\nAdditional files of the skill (readable with read_skill_file): ${files.join(", ")}`)
          : "";
        return truncate(s.body + extra);
      },
    },
    {
      spec: fn("read_skill_file", pick("Legge un file aggiuntivo all'interno di una skill.", "Reads an additional file inside a skill."), {
        name: { type: "string", description: pick("Nome della skill.", "Name of the skill.") },
        path: { type: "string", description: pick("Percorso relativo del file nella skill.", "Relative path of the file in the skill.") },
      }, ["name", "path"]),
      async run(args) {
        const s = find(str(args, "name"));
        const rel = str(args, "path");
        if (rel.split(/[\\/]/).includes("..")) throw new Error(pick("Percorso non consentito", "Path not allowed"));
        const text = await (await backend()).read(null, `skills/${s.folder}/${rel}`);
        if (text === null) throw new Error(pick(`File non trovato nella skill: ${rel}`, `File not found in the skill: ${rel}`));
        return truncate(text);
      },
    },
  ];
}

function knowledgeTools(docs: KnowledgeDoc[]): ToolImpl[] {
  return [
    {
      spec: fn("search_knowledge", pick("Cerca altri passaggi nei documenti della knowledge.", "Searches for more passages in the knowledge documents."), {
        query: { type: "string", description: pick("Parole chiave da cercare.", "Keywords to search for.") },
      }, ["query"]),
      async run(args) {
        const found = searchDocs(docs, str(args, "query"), 8);
        if (!found.length) return pick("Nessun passaggio pertinente.", "No relevant passage.");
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
        return pick("L'utente ha rifiutato la chiamata allo strumento.", "The user rejected the tool call.");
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
    spec: fn("read_result", pick("Legge il resto di un risultato troncato, o le parti che contengono un testo.", "Reads the rest of a truncated result, or the parts that contain a text."), {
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
  const toolByName = (name: string) => {
    const t = byName.get(name.trim());
    if (!t) throw new Error(pick(`Strumento sconosciuto: ${name}. Usa un nome del catalogo di find_tools.`, `Unknown tool: ${name}. Use a name from the find_tools catalog.`));
    return t;
  };
  return [
    {
      spec: fn("find_tools", pick(`Restituisce gli schemi degli strumenti indicati, da usare con call_tool. Catalogo:\n${catalog(tools.map((t) => t.spec))}`, `Returns the schemas of the given tools, to use with call_tool. Catalog:\n${catalog(tools.map((t) => t.spec))}`), {
        names: { type: "array", items: { type: "string" }, description: pick("Nomi dal catalogo, tutti quelli che servono.", "Names from the catalog, all the ones you need.") },
      }, ["names"]),
      async run(args) {
        const names = (Array.isArray(args.names) ? args.names : [args.names]).filter((n): n is string => typeof n === "string");
        if (!names.length) throw new Error(pick("Parametro «names» mancante", "Missing parameter \"names\""));
        return names.map((n) => JSON.stringify(toolByName(n).spec.function)).join("\n");
      },
    },
    {
      spec: fn("call_tool", pick("Esegue uno strumento del catalogo di find_tools, dopo averne letto lo schema.", "Runs a tool from the find_tools catalog, after reading its schema."), {
        name: { type: "string" },
        args: { type: "object", description: pick("Argomenti secondo lo schema.", "Arguments according to the schema.") },
      }, ["name"]),
      async run(args, opts) {
        const tool = toolByName(str(args, "name"));
        const raw = typeof args.args === "string" ? (JSON.parse(args.args || "{}") as unknown) : args.args ?? {};
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(pick("«args» deve essere un oggetto JSON", "\"args\" must be a JSON object"));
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
  async run(name: string, rawArgs: string, opts: RunOptions = {}): Promise<{ output: string; error: boolean } & Omit<ToolOutput, "text">> {
    const tool = this.tools.get(name);
    if (!tool) return { output: pick(`Strumento sconosciuto: ${name}`, `Unknown tool: ${name}`), error: true };
    let args: Record<string, unknown>;
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return { output: pick("Argomenti non validi: serve un oggetto JSON.", "Invalid arguments: a JSON object is required."), error: true };
    }
    try {
      const res = await tool.run(args, opts);
      if (typeof res === "string") return { output: res, error: false };
      if (!this.tools.has("loop_finish") && !res.images) return { output: res.text, error: false };
      const { text, ...metadata } = res;
      return { ...metadata, output: text, error: false };
    } catch (e) {
      return { output: pick(`Errore: ${e instanceof Error ? e.message : String(e)}`, `Error: ${e instanceof Error ? e.message : String(e)}`), error: true };
    }
  }
}
