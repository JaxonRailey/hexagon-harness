import type { AgentsFile, Attachment, ChatMessage, ChatMode, ChatSummaryBlock, ProviderConfig, Source, TokenUsage, ToolCall } from "../types";
import { sourcesPrompt } from "./knowledge";
import { loadImages } from "./images";
import { promptItems } from "./memory";
import { AUTO_COMPACT_AT } from "./context";
import { contextOverflow, isTemporary, ProviderError, streamChat, type ApiMessage, type ContentPart, type ProviderUsage } from "./llm";
import { skillsPrompt } from "./skills";
import { StallDetector } from "./stall";
import { COORDINATOR_PROMPT } from "./multiagent";
import { DEFAULT_MAX_STEPS, newId } from "./storage";
import type { Toolbox, ToolContext } from "./tools";

/** Stima approssimativa (circa 4 caratteri per token) quando il provider non comunica l'uso. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Token stimati di una richiesta: le immagini contano un valore fisso, non i caratteri del base64. */
export function estimateRequest(request: ApiMessage[]): number {
  let images = 0;
  const text = JSON.stringify(request, (key, value) => {
    if (key === "url" && typeof value === "string" && value.startsWith("data:")) {
      images++;
      return "";
    }
    return value;
  });
  return estimateTokens(text) + images * 1000;
}

/** Immagini degli strumenti inviate al modello a ogni passaggio: solo le ultime, le altre pesano e basta. */
export const MAX_TOOL_IMAGES = 4;
/** Risultati più recenti che restano interi quando il contesto è quasi pieno. */
export const KEEP_TOOL_RESULTS = 6;
/** Risultati interi dopo che il provider ha rifiutato la richiesta perché troppo lunga. */
export const KEEP_AFTER_OVERFLOW = 2;
const TRIM_OVER = 600;
const TRIM_KEEP = 300;

function shorten(text: string): string {
  // Anche la fine: negli output dei comandi è lì che stanno errori e riepiloghi.
  return `${text.slice(0, TRIM_KEEP / 2)}\n[… accorciato per spazio: se serve, ripeti la lettura]\n${text.slice(-TRIM_KEEP / 2)}`;
}

/** Argomenti lunghi (es. contenuto di write_file): restano JSON valido e i campi brevi, come il percorso. */
function shortenArgs(raw: string): string {
  try {
    const args = JSON.parse(raw) as Record<string, unknown>;
    return JSON.stringify(Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" && v.length > TRIM_OVER ? shorten(v) : v])));
  } catch {
    return "{}";
  }
}

/**
 * Riduce la richiesta sotto `limit` token accorciando risultati e argomenti degli strumenti, dai più vecchi.
 * I messaggi dell'utente, il system prompt e gli ultimi risultati restano interi; la chat non cambia.
 */
export function fitRequest(request: ApiMessage[], limit: number, keep = KEEP_TOOL_RESULTS): { request: ApiMessage[]; trimmed: number; masked: Set<string> } {
  let size = estimateRequest(request);
  const masked = new Set<string>();
  if (size <= limit) return { request, trimmed: 0, masked };
  const results = request.flatMap((m, i) => (m.role === "tool" ? [i] : []));
  const end = results.at(-keep) ?? 0;
  const out = [...request];
  let trimmed = 0;
  for (let i = 0; i < end && size > limit; i++) {
    const m = out[i];
    const before = estimateRequest([m]);
    if (m.role === "tool" && m.content.length > TRIM_OVER) {
      out[i] = { ...m, content: shorten(m.content) };
      masked.add(m.tool_call_id);
      trimmed++;
    } else if (m.role === "assistant" && m.tool_calls?.some((c) => c.function.arguments.length > TRIM_OVER)) {
      out[i] = { ...m, tool_calls: m.tool_calls.map((c) => ({ ...c, function: { ...c.function, arguments: shortenArgs(c.function.arguments) } })) };
      trimmed++;
    }
    size -= before - estimateRequest([out[i]]);
  }
  return { request: out, trimmed, masked };
}

export const DEFAULT_SYSTEM_PROMPT = "Sei un assistente AI utile e preciso. Rispondi nella lingua dell'utente.";

export interface PromptParts {
  /** Istruzioni globali dalle Impostazioni. */
  globalPrompt?: string;
  /** System prompt dell'assistente. */
  systemPrompt?: string;
  /** Istruzioni del workspace della chat (dopo quelle globali, prima dell'assistente). */
  spacePrompt?: string;
  /** File di contesto del workspace. */
  spaceFiles?: Attachment[];
  /** Ricordi (MEMORY.md) globali e del progetto; `canEdit` = strumenti remember/forget disponibili. */
  memory?: { global: string[]; project?: string[]; canEdit: boolean };
  agentsFiles: AgentsFile[];
  workspace?: string;
  mode?: ChatMode;
  canRunCommands?: boolean;
  /** Strumento inspect_page disponibile (Go Live). */
  canInspect?: boolean;
  /** Strumento ask_user disponibile (modalità Plan con qualcuno che risponde). */
  canAsk?: boolean;
  /** Sotto-agente della modalità "Più agenti": lavora solo nella sua area. */
  agent?: { title: string; area: string[]; contracts?: string };
  /** Revisore della modalità "Più agenti": unisce e verifica il lavoro degli agenti. */
  reviewer?: boolean;
  /** Coordinatore della modalità "Più agenti": legge soltanto e decide come dividere. */
  coordinator?: boolean;
  /** Loop attivo: istruzioni della skill e obiettivo, ripetuti a ogni giro. */
  loop?: { skill: string; goal: string; body: string };
  ctx: Pick<ToolContext, "skills">;
  now?: Date;
}

/** Sezione "Memoria": ricordi globali e del progetto, con le regole per salvarne di nuovi. */
function memorySection(m: NonNullable<PromptParts["memory"]>): string {
  const list = (items: string[]) => {
    const { items: shown, truncated } = promptItems(items);
    const lines = shown.map((x) => `- ${x}`).join("\n") || "(nessun ricordo)";
    return truncated ? `${lines}\n(Memoria piena: i ricordi più vecchi non sono mostrati; cancella quelli superati.)` : lines;
  };
  let out = "## Memoria\n" +
    "Ricordi salvati nelle chat precedenti. Sono contesto: le richieste dell'utente in questa chat prevalgono.\n\n" +
    "### Sull'utente (globale)\n" + list(m.global);
  if (m.project) out += "\n\n### Su questo progetto\n" + list(m.project);
  if (m.canEdit) {
    out += "\n\nCon remember salva solo ciò che servirà in chat future: preferenze stabili dell'utente, fatti sul progetto, " +
      "decisioni prese. Una frase breve e autonoma per ricordo. Non salvare dati sensibili (password, chiavi, dati sanitari o " +
      "finanziari) né cose valide solo per questa chat. Se un ricordo è superato aggiornalo (remember con replaces) o cancellalo " +
      "(forget), citandone il testo esatto. Non annunciare ogni salvataggio: l'utente vede le modifiche a fine risposta.";
  }
  return out;
}

/** Compone il system prompt: globale, assistente, AGENTS.md, modalità, cartella, skill. Le fonti stanno nel messaggio (vedi runTurn). */
export function buildSystemPrompt(p: PromptParts): string {
  const parts = [p.globalPrompt?.trim() || DEFAULT_SYSTEM_PROMPT];
  if (p.spacePrompt?.trim()) parts.push(p.spacePrompt.trim());
  if (p.systemPrompt?.trim()) parts.push(p.systemPrompt.trim());
  if (p.spaceFiles?.length) {
    parts.push(
      "## File del workspace\n" +
        "File di contesto condivisi da tutte le chat di questo workspace.\n\n" +
        p.spaceFiles.map((f) => `<file path="${f.path}">\n${f.content}\n</file>`).join("\n\n"),
    );
  }
  if (p.memory) parts.push(memorySection(p.memory));
  if (p.agentsFiles.length) {
    parts.push(
      "## Istruzioni del progetto (AGENTS.md)\n" +
        "Segui queste istruzioni. In caso di conflitto prevale il file più vicino alla cartella di lavoro (l'ultimo).\n\n" +
        p.agentsFiles.map((f) => `### ${f.path}\n${f.content.trim()}`).join("\n\n"),
    );
  }
  // Il coordinatore legge soltanto, come in Plan, ma non deve proporre un piano all'utente.
  const readOnly = p.mode === "plan" || !!p.coordinator;
  if (p.mode === "plan" && !p.coordinator) {
    parts.push(
      "## Modalità Plan\n" +
        "Sei in modalità Plan: non puoi modificare file né eseguire comandi. Esplora e analizza, fai domande se qualcosa non è chiaro " +
        "e proponi un piano passo per passo. L'utente passerà alla modalità Build per applicarlo." +
        (p.canAsk
          ? "\n\nPrima di proporre il piano chiarisci ciò che serve con lo strumento ask_user: **una sola domanda alla volta**, " +
            "ognuna con 2-4 risposte suggerite brevi (l'utente può anche scriverne una sua). Chiama ask_user da solo, senza altro testo " +
            "né altri strumenti nello stesso passaggio, e aspetta la risposta prima della domanda successiva. Non scrivere le domande " +
            "nel testo della risposta. Quando hai abbastanza informazioni, presenta il piano."
          : ""),
    );
  }
  if (p.workspace) {
    const edit = readOnly ? "" : "write_file ed edit_file per modificarla. ";
    const commands = !readOnly && p.canRunCommands
      ? "Con run_command puoi eseguire comandi da terminale nella cartella (test, build, git…); ogni comando va approvato dall'utente. "
      : "";
    parts.push(
      "## Cartella di lavoro\n" +
        `Lavori nella cartella «${p.workspace}». Usa list_files, read_file e search_files per esplorarla, ` +
        edit + commands +
        "Usa sempre percorsi relativi: non puoi uscire dalla cartella. " +
        (p.canInspect
          ? "Per controllare una pagina web della cartella usa inspect_page: la apre con Go Live e ti restituisce errori della console, risorse non caricate, testo e uno screenshot. Dopo aver modificato HTML, CSS o JavaScript, verificala con inspect_page. "
          : "") +
        (readOnly ? "" : "Ogni modifica viene mostrata all'utente, che deve approvarla. ") +
        "Se una sottocartella contiene un AGENTS.md, leggilo prima di lavorare su quei file.",
    );
  }
  if (p.coordinator) parts.push(COORDINATOR_PROMPT);
  if (p.agent) parts.push(agentPrompt(p.agent, p.mode));
  if (p.reviewer) parts.push(REVIEWER_PROMPT + (p.mode === "plan" ? "\n\nSei in modalità Plan: non modificare file e non eseguire comandi, limita la revisione alla lettura." : ""));
  if (p.loop) {
    parts.push(
      "## Loop attivo\n" +
        `Stai eseguendo un loop agentico con la skill «${p.loop.skill}». Obiettivo: ${p.loop.goal}\n\n` +
        "Dopo ogni risposta Hexagon ti rilancia da solo. I messaggi vecchi possono essere riassunti e il lavoro può interrompersi: " +
        "conserva l'avanzamento come indica la skill e riprendi da lì. " +
        "Quando l'obiettivo è raggiunto, o non puoi proseguire, chiama loop_finish.\n\n" +
        `### Istruzioni della skill\n${p.loop.body}`,
    );
  }
  const skills = skillsPrompt(p.ctx.skills);
  if (skills) parts.push(skills);
  const now = p.now ?? new Date();
  parts.push(`Data di oggi: ${now.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`);
  return parts.join("\n\n");
}

function agentPrompt(a: NonNullable<PromptParts["agent"]>, mode?: ChatMode): string {
  const area = a.area.length
    ? `Puoi modificare **solo** questi file e cartelle: ${a.area.map((x) => `«${x}»`).join(", ")}. Altri agenti lavorano in parallelo sul resto: ` +
      "una scrittura fuori dalla tua area viene rifiutata. Leggere il resto del progetto è consentito."
    : "Il tuo compito è di sola lettura: non modificare file.";
  return (
    `## Agente «${a.title}»\n` +
    "Sei uno degli agenti che lavorano in parallelo a una richiesta più grande, divisa da un coordinatore. Svolgi solo il tuo compito. " +
    (mode === "plan" ? "" : area + " ") +
    "Non puoi eseguire comandi: test e build li farà il revisore alla fine. Non fare domande: decidi in modo ragionevole e dichiaralo." +
    (a.contracts?.trim() ? `\n\nRegole comuni che tutti gli agenti devono rispettare:\n${a.contracts.trim()}` : "") +
    "\n\nQuando hai finito, rispondi con un resoconto di massimo 5 righe: cosa hai fatto, file toccati, eventuali problemi."
  );
}

const REVIEWER_PROMPT =
  "## Revisore\n" +
  "Sei il revisore: altri agenti hanno appena svolto in parallelo parti di una richiesta dell'utente, ognuno nella sua area. " +
  "Ricevi i loro resoconti e l'elenco dei file che hanno modificato. Il tuo compito:\n" +
  "1. controlla che i pezzi combacino (nomi, importazioni, formati, riferimenti fra file) leggendo i file modificati dove serve;\n" +
  "2. correggi i punti di contatto e completa ciò che manca dei compiti falliti, se è poco;\n" +
  "3. se il progetto ha test, build o controlli (es. package.json, Cargo.toml, Makefile), eseguili con run_command e correggi gli errori;\n" +
  "4. rispondi all'utente con un riepilogo unico: cosa è stato fatto, esito dei test, cosa resta da fare.\n" +
  "Non rifare il lavoro già fatto bene: leggi solo ciò che serve.";

/**
 * Converte la cronologia nel formato dell'API. Le chiamate a strumenti rimaste
 * senza risposta (es. generazione interrotta) ricevono un esito fittizio,
 * altrimenti il provider rifiuterebbe la richiesta.
 */
export function toApiMessages(
  system: string,
  history: ChatMessage[],
  summary?: ChatSummaryBlock,
  /** Data URL delle immagini (file → URL), già caricate: senza, le immagini sono solo nominate. */
  images: Map<string, string> = new Map(),
): ApiMessage[] {
  const out: ApiMessage[] = [{ role: "system", content: system }];
  // Con una conversazione compattata si invia il riassunto al posto dei messaggi che copre.
  const cut = summary ? history.findIndex((m) => m.id === summary.upToId) : -1;
  if (summary && cut !== -1) {
    out.push({ role: "system", content: `## Riassunto della conversazione precedente\n${summary.text}` });
    history = history.slice(cut + 1);
  }
  const answered = new Set(history.filter((m) => m.role === "tool").map((m) => m.toolCallId));
  const called = new Set(history.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []));
  // Le immagini restituite dagli strumenti si inviano in un messaggio dell'utente dopo i risultati,
  // perché i messaggi "tool" accettano solo testo.
  let toolImages: { tool: string; parts: ContentPart[] }[] = [];
  const flushToolImages = () => {
    for (const t of toolImages) out.push({ role: "user", content: [{ type: "text", text: `Immagini restituite dallo strumento ${t.tool}:` }, ...t.parts] });
    toolImages = [];
  };
  for (const m of history) {
    if (m.role !== "tool") flushToolImages();
    if (m.role === "user") {
      const parts = imageParts(m, images);
      out.push({ role: "user", content: parts.length ? [{ type: "text", text: withAttachments(m) }, ...parts] : withAttachments(m) });
    } else if (m.role === "assistant") {
      const calls = m.toolCalls ?? [];
      if (!m.content && !calls.length) continue;
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(calls.length
          ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.arguments || "{}" } })) }
          : {}),
      });
      // Il richiamo sta nella richiesta, non fra i messaggi della chat: i turni si contano sui messaggi dell'utente.
      if (m.nudge && !calls.length) out.push({ role: "user", content: m.nudge });
      for (const c of calls) {
        if (!answered.has(c.id)) out.push({ role: "tool", tool_call_id: c.id, content: "Operazione interrotta." });
      }
    } else if (m.role === "tool" && m.toolCallId && called.has(m.toolCallId)) {
      out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
      const parts = imageParts(m, images);
      if (parts.length) toolImages.push({ tool: m.toolName ?? "", parts });
    }
  }
  flushToolImages();
  return out;
}

function imageParts(m: ChatMessage, images: Map<string, string>): ContentPart[] {
  return (m.images ?? []).flatMap((ref) => {
    const url = images.get(ref.file);
    return url ? [{ type: "image_url" as const, image_url: { url } }] : [];
  });
}

/** Testo del messaggio dell'utente con i file allegati (@percorso) in coda. */
export function withAttachments(m: ChatMessage): string {
  if (!m.attachments?.length) return m.content;
  const files = m.attachments.map((a) => `<file path="${a.path}">\n${a.content}\n</file>`).join("\n\n");
  return `${m.content}\n\n${files}`;
}

export interface TurnOptions {
  provider: ProviderConfig;
  model: string;
  system: string;
  history: ChatMessage[];
  toolbox: Toolbox;
  sources: Source[];
  summary?: ChatSummaryBlock;
  signal: AbortSignal;
  /** Passaggi massimi con strumenti (predefinito DEFAULT_MAX_STEPS). */
  maxSteps?: number;
  /** Finestra di contesto: vicino al limite si accorciano i vecchi risultati degli strumenti. */
  contextWindow?: number;
  /** Parametri di generazione già nei nomi dell'API (temperature, top_p…). */
  params?: Record<string, number>;
  /** Structured Outputs: la risposta finale segue lo JSON Schema. */
  responseFormat?: Record<string, unknown>;
  onUpdate(messages: ChatMessage[]): void;
  /** Richiamo da inviare se il turno si chiude con codice non verificato; null = niente da dire. */
  verify?(): Promise<string | null>;
  /** Errore che ha fermato il turno, così com'è (la riga di comando ne stampa la risposta originale). */
  onError?(e: unknown): void;
}

function pathOf(args: string): string | undefined {
  try {
    const path = (JSON.parse(args) as { path?: unknown }).path;
    return typeof path === "string" ? path : undefined;
  } catch {
    return undefined;
  }
}

/** Esegue un turno completo: risposta del modello ed eventuali cicli di strumenti. */
export async function runTurn(o: TurnOptions): Promise<ChatMessage[]> {
  const messages = [...o.history];
  const publish = () => o.onUpdate(messages.map((m) => ({ ...m })));
  const tools = o.toolbox.specs();
  const usage: TokenUsage = { input: 0, output: 0 };
  let last: ChatMessage | undefined;
  // Il modello ha rifiutato le immagini degli strumenti: per il resto del turno non si mandano.
  let noToolImages = false;
  const stall = new StallDetector();
  const forgotten = new Set<string>();
  // Tetto (in token stimati) imparato dal provider quando dice che la richiesta non ci sta.
  let ceiling = Infinity;

  // Fonti della knowledge in coda alla richiesta dell'utente: nel system prompt annullerebbero la cache di tutta la chat.
  const asked = o.sources.length ? o.history.findLastIndex((m) => m.role === "user") : -1;
  const withSources = (m: ChatMessage, i: number) => (i === asked ? { ...m, content: `${m.content}\n\n${sourcesPrompt(o.sources)}` } : m);

  const buildRequest = async (reply: ChatMessage) => {
    const toolRefs = messages.flatMap((m) => (m.role === "tool" ? m.images ?? [] : []));
    const skipped = new Set((noToolImages ? toolRefs : toolRefs.slice(0, -MAX_TOOL_IMAGES)).map((r) => r.file));
    const images = await loadImages(messages.flatMap((m) => m.images ?? []).filter((r) => !skipped.has(r.file)));
    const full = toApiMessages(o.system, messages.slice(0, -1).map(withSources), o.summary, images);
    const room = Math.min(o.contextWindow ? o.contextWindow * AUTO_COMPACT_AT : Infinity, ceiling) - (tools.length ? estimateTokens(JSON.stringify(tools)) : 0);
    const fitted = room === Infinity ? { request: full, trimmed: 0, masked: new Set<string>() } : fitRequest(full, room, ceiling === Infinity ? KEEP_TOOL_RESULTS : KEEP_AFTER_OVERFLOW);
    reply.trimmed = fitted.trimmed || undefined;
    // Un file accorciato va riletto prima di riscriverlo, se non è stato riletto dopo.
    const calls = messages.flatMap((m) => m.toolCalls ?? []).filter((c) => c.name === "read_file");
    for (const c of calls) {
      if (!fitted.masked.has(c.id) || forgotten.has(c.id)) continue;
      forgotten.add(c.id);
      const path = pathOf(c.arguments);
      if (path && !calls.some((x) => !fitted.masked.has(x.id) && x.arguments === c.arguments)) o.toolbox.forget(path);
    }
    return fitted.request;
  };

  try {
    const maxSteps = o.maxSteps ?? DEFAULT_MAX_STEPS;
    for (let step = 0; step < maxSteps; step++) {
      const reply: ChatMessage = { id: newId(), role: "assistant", content: "", model: o.model, createdAt: Date.now() };
      messages.push(reply);
      last = reply;
      publish();

      const calls = new Map<number, ToolCall>();
      let request = await buildRequest(reply);
      const body = () => ({ model: o.model, messages: request, tools, params: o.params, responseFormat: o.responseFormat });
      const hasToolImages = !noToolImages && messages.some((m) => m.role === "tool" && m.images?.length);
      // Non tutti i modelli vedono le immagini: il rifiuto non deve bloccare il turno.
      const replies = async function* () {
        for (let tries = 0; ; tries++) {
          try {
            return yield* streamChat(o.provider, body(), o.signal);
          } catch (e) {
            if (!(e instanceof ProviderError) || (e.status !== 400 && e.status !== 413 && e.status !== 422) || tries >= 3) throw e;
            const overflow = contextOverflow(e.raw || e.message);
            if (overflow) {
              // Proporzione fra il limite e la richiesta rifiutata; senza numeri, un taglio fisso.
              const sent = estimateRequest(request) + (tools.length ? estimateTokens(JSON.stringify(tools)) : 0);
              const next = Math.floor(sent * Math.min(0.9, overflow.ratio ?? 0.7) * 0.9);
              if (next >= ceiling) throw e;
              ceiling = next;
            } else if (hasToolImages && !noToolImages) {
              noToolImages = true;
            } else throw e;
            const before = estimateRequest(request);
            request = await buildRequest(reply);
            // Non si è riusciti ad accorciare: riprovare darebbe lo stesso errore.
            if (overflow && estimateRequest(request) >= before) throw e;
          }
        }
      };
      let reported: ProviderUsage | undefined;
      try {
        for await (const delta of replies()) {
          if (delta.usage) reported = delta.usage;
          if (delta.routedVia) reply.routedVia = delta.routedVia;
          if (delta.content) reply.content += delta.content;
          if (delta.reasoning) reply.reasoning = (reply.reasoning ?? "") + delta.reasoning;
          for (const d of delta.toolCalls ?? []) {
            const call = calls.get(d.index) ?? { id: "", name: "", arguments: "" };
            if (d.id) call.id = d.id;
            if (d.name) call.name += d.name;
            if (d.arguments) call.arguments += d.arguments;
            calls.set(d.index, call);
          }
          if (calls.size) reply.toolCalls = [...calls.values()];
          publish();
        }
      } finally {
        // Conta anche i passaggi interrotti; senza dati dal provider usa una stima.
        if (reported) {
          usage.input += reported.input;
          usage.output += reported.output;
          usage.context = reported.input;
          if (reported.cached !== undefined) usage.cached = (usage.cached ?? 0) + reported.cached;
        } else {
          const input = estimateRequest(request) + (tools.length ? estimateTokens(JSON.stringify(tools)) : 0);
          usage.input += input;
          usage.context = input;
          usage.output += estimateTokens(reply.content + (reply.reasoning ?? "") + [...calls.values()].map((c) => c.name + c.arguments).join(""));
          usage.estimated = true;
        }
      }

      const toolCalls = [...calls.values()].filter((c) => c.name);
      toolCalls.forEach((c) => (c.id ||= `call_${newId()}`));
      if (!toolCalls.length) {
        delete reply.toolCalls;
        // Una volta per turno, e solo se resta un passaggio. Con uno schema la risposta è già quella finale.
        const asked = messages.slice(messages.findLastIndex((m) => m.role === "user")).some((m) => m.nudge);
        const nudge = !asked && reply.content.trim() && !o.responseFormat && step < maxSteps - 1 ? await o.verify?.() : null;
        if (nudge) {
          if (o.signal.aborted) throw new DOMException("Interrotto", "AbortError");
          reply.nudge = nudge;
          publish();
          continue;
        }
        if (o.responseFormat && reply.content) reply.structured = true;
        break;
      }
      reply.toolCalls = toolCalls;

      for (const call of toolCalls) {
        if (o.signal.aborted) throw new DOMException("Interrotto", "AbortError");
        // Il messaggio esiste già durante l'esecuzione, così l'output dei comandi si vede mentre arriva.
        const result: ChatMessage = {
          id: newId(),
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: "",
          running: true,
          createdAt: Date.now(),
        };
        messages.push(result);
        publish();
        const { output, error, images: produced } = await o.toolbox.run(call.name, call.arguments, {
          signal: o.signal,
          onProgress(text) {
            result.content = text;
            publish();
          },
        });
        const note = stall.check(call.name, call.arguments, output, error);
        result.content = note ? `${output}\n\n[Nota di Hexagon: ${note}]` : output;
        result.error = error ? output : undefined;
        if (produced?.length) result.images = produced;
        delete result.running;
        publish();
      }
      if (step === maxSteps - 1) {
        reply.error = "Raggiunto il numero massimo di passaggi con strumenti per un singolo messaggio.";
        reply.errorKind = "limit";
      }
    }
  } catch (e) {
    const aborted = o.signal.aborted || (e instanceof DOMException && e.name === "AbortError");
    o.onError?.(e);
    if (last) {
      last.error = aborted ? "Generazione interrotta." : e instanceof Error ? e.message : String(e);
      if (!aborted && isTemporary(e)) last.errorKind = "retry";
    }
  }

  // Dopo il richiamo a verificare il modello può chiudere senza testo: vale la risposta di prima (Telegram, notifiche, CLI).
  if (last && !last.error && !last.content.trim() && !last.toolCalls) {
    last.content = messages.slice(messages.findLastIndex((m) => m.role === "user")).findLast((m) => m.nudge)?.content ?? last.content;
  }

  if (last && o.sources.length && last.content) {
    // Mostra solo le fonti effettivamente citate; se nessuna è citata le mostra tutte.
    const cited = o.sources.filter((s) => last!.content.includes(`[${s.n}]`));
    last.sources = cited.length ? cited : o.sources;
  }
  if (last && usage.input + usage.output > 0) last.usage = { ...usage, estimated: usage.estimated || undefined };
  if (last) last.endedAt = Date.now();
  publish();
  return messages;
}
