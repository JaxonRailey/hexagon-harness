import type {
  AgentsFile, AppConfig, Assistant, Attachment, Chat, ChatLoop, ChatMessage, ChatMode, ConfirmRequest, FileChange, ImageRef, MemoryChange, MultiRun,
  MemoryScope, ProviderConfig, Skill, Snapshot, Space, TokenUsage,
} from "../types";
import { t, pick } from "../i18n";
import { addMemory, cleanMemoryText, loadMemoryItems, readMemory, removeMemory, replaceMemory, resolveItem, rootOf, writeMemory } from "./memory";
import { buildSystemPrompt, runTurn, type PromptParts } from "./agent";
import { backend } from "./backend";
import { AUTO_COMPACT_AT, compactBoundary, compactChat, contextFill, DEFAULT_CONTEXT_WINDOW } from "./context";
import { searchDocs } from "./knowledge";
import { mcp } from "./mcp";
import { enabledSkills } from "./skills";
import { activityOf, agentTrace, ANALYSIS_STEPS, reviewBrief, runMulti, taskBrief, type OnTrace } from "./multiagent";
import { DEFAULT_LOOP_TURNS, features, loadKnowledgeDocs, newId, saveChat } from "./storage";
import { apiParams, mergeParams } from "./params";
import { responseFormat, schemaActive } from "./schema";
import { plainText } from "./text";
import { fromBase64 } from "./bytes";
import { prepareImage, saveImage } from "./images";
import { formatPageReport, pageUrl } from "./inspect";
import { detectChecks, nudgeText } from "./verify";
import { MAX_REVISIONS, reviewGoal } from "./goalReview";
import { Toolbox, type LoopTools, type MemoryTools, type ToolContext } from "./tools";

/** Istantanee conservate per chat (le più vecchie si eliminano). */
const MAX_SNAPSHOTS = 10;
/** Attese prima di ritentare un giro fallito per un errore temporaneo (secondi). */
export const LOOP_RETRY_DELAYS = [30, 60, 120, 300, 600];

/**
 * Impostazioni effettive di una chat. Prevale la chat, poi l'assistente, poi il workspace.
 * MCP e skill: quelli dell'assistente se c'è, altrimenti quelli scelti nel workspace, altrimenti tutti.
 */
export function effective(chat: Chat, assistant: Assistant | undefined, allSkills: Skill[], mcpNames: string[], space?: Space) {
  const skills = assistant?.skills ?? space?.skills;
  const servers = assistant?.mcpServers ?? space?.mcpServers;
  return {
    workspace: chat.workspace ?? assistant?.workspace ?? space?.workspace,
    // Una knowledge alla volta: quella scelta nella chat ("" = nessuna), poi assistente, poi workspace.
    knowledgeId: (chat.knowledgeId ?? assistant?.knowledgeId ?? space?.knowledgeId) || undefined,
    skills: skills ? allSkills.filter((s) => skills.includes(s.folder)) : allSkills,
    mcpServers: servers ? servers.filter((n) => mcpNames.includes(n)) : mcpNames,
  };
}

/** Assistente della chat: quello scelto nella chat, altrimenti quello del workspace. */
export function chatAssistantId(chat: Chat, space?: Space): string | undefined {
  return chat.assistantId ?? space?.assistantId;
}

/** File del workspace inviati a ogni messaggio: massimo complessivo di caratteri. */
export const MAX_SPACE_CHARS = 200_000;

/** Modalità della chat: con la Modalità Plan spenta nelle Impostazioni si lavora sempre in Build. */
export function chatMode(chat: Chat, config: AppConfig): ChatMode {
  return features(config).planMode ? chat.mode ?? "build" : "build";
}

/** File del workspace entro il limite complessivo (gli ultimi oltre il limite vengono troncati). */
function spaceFiles(space?: Space): Attachment[] | undefined {
  if (!space?.attachments?.length) return undefined;
  let left = MAX_SPACE_CHARS;
  const out: Attachment[] = [];
  for (const f of space.attachments) {
    if (left <= 0) break;
    out.push(f.content.length > left ? { ...f, content: f.content.slice(0, left) + "\n[… troncato]" } : f);
    left -= f.content.length;
  }
  return out;
}

export function titleFrom(text: string): string {
  const line = plainText(text);
  return line.length > 60 ? line.slice(0, 57) + "…" : line || t.chat.untitled;
}

export interface SendOptions {
  chat: Chat;
  text: string;
  attachments?: Attachment[];
  /** Immagini già salvate nella cartella dati (incollate, trascinate, scelte o @immagine). */
  images?: ImageRef[];
  /** Messaggio inviato da un'attività pianificata. */
  task?: { id: string; name: string };
  /** Provider e modello già risolti (vedi `resolveModel`). */
  provider: ProviderConfig;
  model: string;
  config: AppConfig;
  assistant?: Assistant;
  /** Workspace della chat (solo se la funzionalità è accesa). */
  space?: Space;
  skills: Skill[];
  mcpNames: string[];
  confirm(req: ConfirmRequest): Promise<boolean>;
  signal: AbortSignal;
  onUpdate(chat: Chat): void;
  onAgents?(files: AgentsFile[]): void;
  /** Passo della preparazione in corso, prima che il modello riceva la richiesta. */
  onPhase?(text: string): void;
  /** Go Live avviato da inspect_page (per aggiornare il pulsante); presente solo nelle chat interattive. */
  onLiveStarted?(root: string, port: number): void;
  /** Risposte alle domande di ask_user (modalità Plan); assente nelle attività pianificate. */
  askUser?: ToolContext["askUser"];
  /** Finestra di contesto del modello, per compattare fra un giro e l'altro del loop. */
  contextWindow?: number;
  /** Salvataggio della chat fra i giri del loop (predefinito saveChat). */
  save?(chat: Chat): Promise<void>;
}

/** Stato del turno condiviso fra gli agenti: ogni aggiornamento parte dall'ultima versione della chat. */
interface Turn {
  chat: Chat;
  user: ChatMessage;
  set(chat: Chat): void;
}

function startTurn(o: SendOptions, loop?: number): Turn {
  const user: ChatMessage = {
    ...(loop ? { loop } : {}),
    id: newId(),
    role: "user",
    content: o.text,
    attachments: o.attachments?.length ? o.attachments : undefined,
    images: o.images?.length ? o.images : undefined,
    task: o.task,
    createdAt: Date.now(),
  };
  const turn: Turn = {
    chat: {
      ...o.chat,
      title: o.chat.messages.length || o.chat.title ? o.chat.title : titleFrom(o.text),
      messages: [...o.chat.messages, user],
      updatedAt: Date.now(),
    },
    user,
    set(chat) {
      turn.chat = chat;
      o.onUpdate(chat);
    },
  };
  o.onUpdate(turn.chat);
  return turn;
}

type Context = Awaited<ReturnType<typeof prepare>>;

/** Contesto del turno (cartella, AGENTS.md, knowledge, MCP) e costruttori di strumenti e system prompt. */
async function prepare(o: SendOptions, turn: Turn, allowLoop = false) {
  const on = features(o.config);
  // Funzionalità spente nelle Impostazioni: il controllo qui vale per chat, Più agenti e attività.
  const space = on.spaces ? o.space : undefined;
  const eff = effective(turn.chat, o.assistant, on.skills ? enabledSkills(o.skills, o.config) : [], on.mcp ? o.mcpNames : [], space);
  const b = await backend();
  let agentsFiles: AgentsFile[] = [];
  if (eff.workspace) {
    o.onPhase?.(t.chat.phase.agents);
    agentsFiles = await b.findAgentsMd(eff.workspace).catch(() => []);
    o.onAgents?.(agentsFiles);
  }
  if (on.knowledge && eff.knowledgeId) o.onPhase?.(t.chat.phase.knowledge);
  const docs = on.knowledge && eff.knowledgeId ? await loadKnowledgeDocs(eff.knowledgeId) : [];
  if (eff.mcpServers.length) o.onPhase?.(t.chat.phase.mcp(eff.mcpServers.join(", ")));
  await mcp.ensure(eff.mcpServers);
  const allowCommands = o.config.allowCommands !== false && b.desktop;
  const mode = chatMode(turn.chat, o.config);
  const canInspect = on.goLive && b.desktop && !!o.onLiveStarted;

  // Memoria: accesa nelle Impostazioni e non spenta nella chat. Si legge sempre (anche nelle attività),
  // si modifica solo nelle chat con qualcuno davanti.
  const useMemory = on.memory && turn.chat.memory !== false;
  if (useMemory) o.onPhase?.(t.chat.phase.memory);
  // Una memoria che non si legge non ferma il turno, ma l'utente deve saperlo: altrimenti i ricordi spariscono in silenzio.
  const unread: string[] = [];
  const failed = (scope: MemoryScope) => (reason: string) => unread.push(t.memory.notRead(scope === "global" ? t.memory.scopeGlobal : t.memory.scopeProject, reason));
  const memoryRead = useMemory
    ? { global: await loadMemoryItems(null, failed("global")), project: eff.workspace ? await loadMemoryItems(eff.workspace, failed("project")) : undefined }
    : undefined;
  if (unread.length) {
    const notice = unread.join("\n");
    turn.set({ ...turn.chat, messages: turn.chat.messages.map((m) => (m.id === turn.user.id ? { ...m, notice } : m)) });
  }
  const memoryTools: MemoryTools | undefined = useMemory && !o.task ? {
    project: !!eff.workspace,
    async change(op) {
      const root = rootOf(op.scope, eff.workspace);
      const before = await readMemory(root);
      // Prima si calcola il risultato: un ricordo inesistente o ripetuto è un errore per il modello, non una domanda.
      const previous = op.action === "update" ? resolveItem(before, op.previous) : undefined;
      const removed = op.action === "remove" ? resolveItem(before, op.text) : undefined;
      const after = op.action === "add" ? addMemory(before, op.text)
        : op.action === "update" ? replaceMemory(before, op.previous, op.text)
        : removeMemory(before, op.text);
      const text = removed ?? cleanMemoryText(op.text);
      // "Chiedi prima" (o modalità Plan): la conferma non la salta neanche "Approva sempre".
      if (o.config.memoryConfirm || mode === "plan") {
        const ok = await o.confirm({ kind: "memory", action: op.action, scope: op.scope, text, previous });
        if (!ok) return pick("L'utente non ha approvato la modifica della memoria: non salvata.", "The user did not approve the memory change: not saved.");
      }
      await writeMemory(root, after);
      const change: MemoryChange = {
        turnId: turn.user.id, scope: op.scope, root: root ?? undefined, action: op.action, text, previous, before, after, at: Date.now(),
      };
      turn.set({ ...turn.chat, memoryChanges: [...(turn.chat.memoryChanges ?? []), change] });
      return op.action === "add" ? pick(`Ricordo salvato: ${text}`, `Memory saved: ${text}`) : op.action === "update" ? pick(`Ricordo aggiornato: ${text}`, `Memory updated: ${text}`) : pick(`Ricordo cancellato: ${text}`, `Memory deleted: ${text}`);
    },
  } : undefined;

  // Il loop lo guida una skill: senza skill cicliche il modello non vede gli strumenti.
  const cyclic = eff.skills.filter((s) => s.loop);
  const loopTools: LoopTools | undefined = allowLoop && loopAllowed(o) && cyclic.length ? {
    start(name, goal) {
      if (!goal.trim()) throw new Error(pick("Specifica l'obiettivo del loop.", "Provide a loop goal."));
      if (turn.chat.loop?.status === "running") return pick("Un loop è già attivo in questa chat.", "A loop is already active in this chat.");
      const skill = cyclic.find((s) => s.name === name || s.folder === name);
      if (!skill) throw new Error(pick(`Skill ciclica non trovata: ${name}. Disponibili: ${cyclic.map((s) => s.name).join(", ")}`, `Cyclic skill not found: ${name}. Available: ${cyclic.map((s) => s.name).join(", ")}`));
      const limit = o.config.maxLoopTurns ?? DEFAULT_LOOP_TURNS;
      turn.set({ ...turn.chat, loop: { startId: turn.user.id, skill: skill.folder, goal: goal.trim(), turns: 1, limit, status: "running" } });
      return pick("Loop avviato: quando questa risposta finisce, Hexagon ti rilancia.", "Loop started: when this reply ends, Hexagon relaunches you.");
    },
    async finish(summary, outcome, opts) {
      const loop = turn.chat.loop;
      if (loop?.status !== "running") throw new Error(pick("Nessun loop attivo.", "No active loop."));
      if (!summary.trim()) throw new Error(pick("Specifica l'esito del loop.", "Provide a loop summary."));
      const check = outcome === "completed" && on.verify;
      if (check) opts.onProgress?.(t.loop.checking);
      const { review, usage } = check
        ? await reviewGoal({ chat: turn.chat, provider: o.provider, model: o.model, signal: o.signal,
            workspace: eff.workspace, contextWindow, summary })
        : { review: { outcome: outcome === "completed" ? "unchecked" as const : outcome, detail: summary.trim() }, usage: undefined };
      if (o.signal.aborted) throw new DOMException(t.prompt.aborted, "AbortError");
      const revisions = (loop.revisions ?? 0) + (review.outcome === "revise" ? 1 : 0);
      const pause = review.outcome === "unavailable" || (review.outcome === "revise" && revisions >= MAX_REVISIONS);
      const text = `${t.loop.verdict[review.outcome]} — ${review.detail}`;
      turn.set({ ...turn.chat, loop: { ...loop, review, revisions,
        status: pause ? "paused" : review.outcome === "revise" ? "running" : "done",
        reason: pause ? "error" : undefined, error: pause ? (review.outcome === "revise" ? t.loop.revisionLimit : t.loop.unavailableReview) : undefined } });
      return { text, goalReview: review, reviewUsage: usage };
    },
  } : undefined;

  const toolbox = (extra: Partial<ToolContext> & { onWrite?(path: string): void } = {}) => {
    const { onWrite, ...ctx } = extra;
    return new Toolbox({
      workspace: eff.workspace,
      skills: eff.skills,
      mcpServers: eff.mcpServers,
      knowledge: docs,
      mode,
      allowCommands,
      confirm: o.confirm,
      askUser: o.askUser,
      memory: memoryTools,
      memoryConfirm: o.config.memoryConfirm,
      loop: loopTools,
      knownFiles: turn.user.attachments,
      async saveToolImage(name, image) {
        const img = await prepareImage(new Blob([fromBase64(image.data) as BlobPart], { type: image.mime }), name);
        URL.revokeObjectURL(img.preview);
        return saveImage(turn.chat.id, img);
      },
      // Pagine della cartella viste dall'AI: avvia Go Live se serve. Solo nell'app desktop e con qualcuno davanti.
      inspectPage: canInspect
        ? async (path, screenshot) => {
            const port = await b.liveStart(eff.workspace!);
            o.onLiveStarted?.(eff.workspace!, port);
            const res = await b.inspectPage(pageUrl(port, path), 1500, screenshot);
            const images = res.screenshot
              ? [await saveImage(turn.chat.id, { name: `screenshot ${path || "index"}.png`, mime: "image/png", bytes: fromBase64(res.screenshot) })]
              : [];
            const note = screenshot && !res.screenshot && res.report ? pick(`Screenshot non disponibile: ${res.screenshotError ?? "motivo sconosciuto"}.`, `Screenshot not available: ${res.screenshotError ?? "unknown reason"}.`) : "";
            return { text: formatPageReport(res.report, note), images };
          }
        : undefined,
      // Prima del primo comando del turno si copia la cartella, così si possono annullare anche i suoi effetti.
      async beforeCommand(command) {
        if (!eff.workspace || turn.chat.snapshots?.some((s) => s.turnId === turn.user.id)) return;
        const chatId = turn.chat.id;
        const id = newId();
        const at = Date.now();
        const info = await b.snapshotCreate(eff.workspace, chatId, id);
        const snap: Snapshot = { id, turnId: turn.user.id, root: eff.workspace, at, command, files: info.files, complete: info.complete };
        // Si tengono le ultime istantanee: quelle più vecchie occupano spazio e si eliminano.
        const all = [...(turn.chat.snapshots ?? []), snap];
        const old = all.slice(0, Math.max(0, all.length - MAX_SNAPSHOTS));
        for (const s of old) await b.snapshotDelete(chatId, s.id).catch(() => {});
        turn.set({ ...turn.chat, snapshots: all.slice(old.length) });
      },
      // Le modifiche approvate si registrano subito: restano annullabili anche se il turno si interrompe.
      onChange(c) {
        const change: FileChange = { ...c, turnId: turn.user.id, root: eff.workspace!, at: Date.now() };
        turn.set({ ...turn.chat, changes: [...(turn.chat.changes ?? []), change] });
        onWrite?.(c.path);
      },
      ...ctx,
    });
  };

  // Fine turno con codice cambiato e non verificato: i controlli del progetto si cercano solo in quel momento.
  const verifier = (tools: Toolbox) => async () => {
    if (!on.verify || !eff.workspace || !tools.names().includes("run_command") || !tools.unverified.pending) return null;
    const checks = await detectChecks(eff.workspace);
    return checks.length ? nudgeText(checks) : null;
  };

  // Le istruzioni della skill stanno nel system prompt: restano anche dopo una compattazione.
  const loopRun = turn.chat.loop?.status === "running" ? turn.chat.loop : undefined;
  const loopSkill = loopRun && cyclic.find((s) => s.folder === loopRun.skill);

  const system = (extra: Partial<PromptParts> = {}) =>
    buildSystemPrompt({
      globalPrompt: o.config.systemPrompt,
      spacePrompt: space?.systemPrompt,
      spaceFiles: spaceFiles(space),
      systemPrompt: o.assistant?.systemPrompt,
      agentsFiles,
      workspace: eff.workspace,
      mode,
      canRunCommands: allowCommands,
      canAsk: mode === "plan" && !!o.askUser,
      canInspect,
      memory: memoryRead && { ...memoryRead, canEdit: !!memoryTools },
      loop: loopRun && loopSkill ? { skill: loopSkill.name, goal: loopRun.goal, body: loopSkill.body } : undefined,
      ctx: { skills: eff.skills },
      ...extra,
    });

  // Parametri di generazione (chat sopra globali) e Structured Outputs, se le funzionalità sono accese.
  const params = on.params ? apiParams(mergeParams(o.config.modelParams, space?.params, turn.chat.params)) : undefined;
  const schema = on.schema && !o.task && schemaActive(turn.chat.schema) ? responseFormat(turn.chat.schema) : undefined;
  const contextWindow = o.contextWindow ?? o.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const request = { provider: o.provider, model: o.model, params, maxSteps: o.config.maxSteps, contextWindow };

  return { docs, toolbox, verifier, system, request, responseFormat: schema, loopReady: !loopRun || !!loopSkill };
}

/** Turno normale con un solo agente sulla conversazione intera. */
async function singleTurn(o: SendOptions, turn: Turn, ctx: Context) {
  const sources = searchDocs(ctx.docs, turn.user.loop ? turn.chat.loop!.goal : o.text);
  const toolbox = ctx.toolbox();
  const messages = await runTurn({
    ...ctx.request,
    responseFormat: ctx.responseFormat,
    system: ctx.system(),
    history: turn.chat.messages,
    toolbox,
    verify: ctx.verifier(toolbox),
    loopPaused: () => turn.chat.loop?.status === "paused",
    sources,
    summary: turn.chat.summary,
    signal: o.signal,
    async onLoopChange() {
      try {
        await saveLoop(o, turn.chat);
      } catch (e) {
        // Un errore locale non deve avviare i tentativi automatici del provider.
        if (turn.chat.loop?.status === "running") {
          turn.chat = stopLoop(o, turn.chat, "error", e instanceof Error ? e.message : String(e));
        }
        throw e;
      }
    },
    onUpdate(messages) {
      turn.set({ ...turn.chat, messages, updatedAt: Date.now() });
    },
  });
  turn.chat = { ...turn.chat, messages, updatedAt: Date.now() };
}

/** Aggiunge il messaggio dell'utente, prepara il contesto ed esegue il turno; se un loop è attivo, lo porta avanti. */
export async function sendMessage(o: SendOptions): Promise<Chat> {
  const turn = startTurn(o);
  await singleTurn(o, turn, await prepare(o, turn, true));
  return driveLoop(o, turn.chat);
}

function saveLoop(o: SendOptions, chat: Chat): Promise<void> {
  return (o.save ?? saveChat)(chat);
}

function loopAllowed(o: Omit<SendOptions, "text">): boolean {
  return !o.task && chatMode(o.chat, o.config) !== "plan" && !(o.chat.multi && features(o.config).multiAgent);
}

/** Attesa interrompibile; alla fine si controlla `signal`. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function stopLoop(o: SendOptions, chat: Chat, reason: NonNullable<ChatLoop["reason"]>, error?: string): Chat {
  const stopped: Chat = { ...chat, loop: { ...chat.loop!, status: "paused", reason, error } };
  o.onUpdate(stopped);
  return stopped;
}

/** Riassume i messaggi vecchi quando il contesto è quasi pieno; se non riesce, il giro parte comunque. */
async function compactLoop(o: SendOptions, chat: Chat): Promise<Chat> {
  const fill = contextFill(chat, o.contextWindow ?? o.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW);
  if (!fill || fill.ratio < AUTO_COMPACT_AT || compactBoundary(chat.messages) < 0) return chat;
  return compactChat(chat, o.provider, o.model, o.signal).catch(() => chat);
}

/**
 * Rilancia il modello finché il loop è attivo. La skill decide cosa fare a ogni giro;
 * qui si gestiscono solo limite di giri, interruzioni e tentativi dopo gli errori temporanei.
 * `resumed`: l'esito dell'ultimo giro è già stato gestito, non va valutato di nuovo.
 */
async function driveLoop(o: SendOptions, start: Chat, resumed = false): Promise<Chat> {
  if (start.loop?.status !== "running") return start;
  let chat = start;
  let failures = 0;
  let previous: string | undefined;
  let repeats = 0;
  let judge = !resumed;
  while (chat.loop?.status === "running") {
    if (!loopAllowed(o)) {
      chat = stopLoop(o, chat, "error", t.loop.unavailable);
      break;
    }
    try {
      await saveLoop(o, chat);
    } catch (e) {
      chat = stopLoop(o, chat, "error", e instanceof Error ? e.message : String(e));
      break;
    }
    if (o.signal.aborted) {
      chat = stopLoop(o, chat, "user");
      break;
    }
    const reply = judge ? chat.messages.findLast((m) => m.role === "assistant") : undefined;
    judge = true;
    const failed = !!reply?.error && reply.errorKind !== "limit";
    if (failed) {
      repeats = 0;
      if (reply.errorKind !== "retry" || failures >= LOOP_RETRY_DELAYS.length) {
        chat = stopLoop(o, chat, "error", reply.error);
        break;
      }
      const seconds = LOOP_RETRY_DELAYS[failures++];
      o.onPhase?.(t.loop.retrying(seconds));
      await pause(seconds * 1000, o.signal);
      if (o.signal.aborted) continue;
    } else {
      failures = 0;
      if (chat.loop.turns >= chat.loop.limit) {
        chat = stopLoop(o, chat, "limit");
        break;
      }
      // Solo giri automatici senza strumenti. Un controllo ripetuto può essere voluto.
      const lastUser = chat.messages.findLastIndex((m) => m.role === "user");
      if (reply && chat.messages[lastUser]?.loop && !chat.messages.slice(lastUser).some((m) => m.toolCalls?.length)) {
        const answer = reply.content.trim().replace(/\s+/g, " ");
        repeats = answer === previous ? repeats + 1 : 1;
        previous = answer;
        if (repeats >= 3) {
          chat = stopLoop(o, chat, "stalled");
          break;
        }
      } else {
        repeats = 0;
      }
    }
    try {
      chat = await compactLoop(o, chat);
      if (o.signal.aborted) {
        chat = stopLoop(o, chat, "user");
        break;
      }
      const turns = chat.loop!.turns + (failed ? 0 : 1);
      const turn = startTurn({ ...o, chat: { ...chat, loop: { ...chat.loop!, turns } }, text: t.loop.next(turns), attachments: undefined, images: undefined }, turns);
      const ctx = await prepare(o, turn, true);
      if (o.signal.aborted || !ctx.loopReady) {
        chat = o.signal.aborted ? stopLoop(o, chat, "user") : stopLoop(o, chat, "error", t.loop.skillMissing);
        break;
      }
      await singleTurn(o, turn, ctx);
      chat = turn.chat;
    } catch (e) {
      chat = stopLoop(o, chat, "error", e instanceof Error ? e.message : String(e));
      break;
    }
  }
  await saveLoop(o, chat);
  return chat;
}

/** Fa ripartire un loop: Riprendi dell'utente o ripresa all'avvio. Raggiunto il limite, concede altri giri. */
export function resumeLoop(o: Omit<SendOptions, "text">): Promise<Chat> {
  const loop = o.chat.loop!;
  if (loop.status === "done") return Promise.resolve(o.chat);
  const limit = loopAllowed(o) && loop.status === "paused" && loop.turns >= loop.limit
    ? loop.turns + (o.config.maxLoopTurns ?? DEFAULT_LOOP_TURNS) : loop.limit;
  const chat: Chat = { ...o.chat, loop: { ...loop, limit, revisions: loop.status === "paused" ? 0 : loop.revisions, status: "running", reason: undefined, error: undefined } };
  o.onUpdate(chat);
  return driveLoop({ ...o, chat, text: "" }, chat, true);
}

/** Messaggi recenti (solo testo): al coordinatore il filo della conversazione, senza strumenti né file. */
function recentText(messages: ChatMessage[], count = 4): ChatMessage[] {
  return messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim() && !m.multi)
    .slice(-count)
    .map((m) => ({ id: m.id, role: m.role, content: m.content.slice(0, 4000), createdAt: m.createdAt }));
}

function addUsage(total: TokenUsage, u?: TokenUsage) {
  if (!u) return;
  total.input += u.input;
  total.output += u.output;
  if (u.cached !== undefined) total.cached = (total.cached ?? 0) + u.cached;
  if (u.estimated) total.estimated = true;
}

/** Attività corrente di un agente: l'ultimo strumento chiamato. */
function lastActivity(messages: ChatMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const call = messages[i].toolCalls?.at(-1);
    if (call?.name) return activityOf(call.name, call.arguments);
  }
  return undefined;
}

/** Riferisce il lavoro di un agente al massimo 4 volte al secondo: con più agenti, ogni pezzo di testo sarebbe troppo. */
function tracker(onTrace: OnTrace) {
  let at = 0;
  return (messages: ChatMessage[]) => {
    if (Date.now() - at < 250) return;
    at = Date.now();
    onTrace(lastActivity(messages), agentTrace(messages));
  };
}

/** Esito di un agente: il resoconto, oppure l'errore (l'interruzione diventa AbortError). */
function outcome(messages: ChatMessage[], signal: AbortSignal): string {
  const last = messages[messages.length - 1];
  if (last?.error) {
    if (signal.aborted) throw new DOMException("Interrotto", "AbortError");
    throw new Error(last.error);
  }
  return last?.content.trim() ?? "";
}

export interface MultiSendOptions extends SendOptions {
  /** Mostra i sotto-task proposti e attende la scelta dell'utente (true = Accetta). */
  propose(run: MultiRun): Promise<boolean>;
}

/**
 * Modalità "Più agenti": il coordinatore decide se dividere; con l'assenso dell'utente gli agenti
 * lavorano in parallelo su aree separate e il revisore unisce, verifica e risponde.
 * Se non conviene dividere o l'utente rifiuta, il turno prosegue come un invio normale.
 */
export async function sendMultiMessage(o: MultiSendOptions): Promise<Chat> {
  const turn = startTurn(o);
  const ctx = await prepare(o, turn);
  // Messaggio dell'assistente che mostra l'operazione; il revisore risponde nei messaggi successivi.
  const holder: ChatMessage = { id: newId(), role: "assistant", content: "", model: o.model, createdAt: Date.now() };
  const usage: TokenUsage = { input: 0, output: 0 };
  let current: MultiRun | undefined;
  const setRun = (run: MultiRun) => {
    current = run;
    const used = usage.input + usage.output ? { ...usage } : undefined;
    const messages = turn.chat.messages.some((m) => m.id === holder.id)
      ? turn.chat.messages.map((m) => (m.id === holder.id ? { ...m, multi: run, usage: used } : m))
      : [...turn.chat.messages, { ...holder, multi: run, usage: used }];
    turn.set({ ...turn.chat, messages, updatedAt: Date.now() });
  };
  const brief = (content: string, withFiles = false): ChatMessage => ({
    id: newId(),
    role: "user",
    content,
    // Allegati e immagini della richiesta servono a chi lavora; al revisore bastano i resoconti.
    attachments: withFiles ? turn.user.attachments : undefined,
    images: withFiles ? turn.user.images : undefined,
    createdAt: Date.now(),
  });
  const changed = new Map<string, string[]>();
  // Gli agenti sono senza domande, comandi, MCP e Go Live: possono toccare solo la propria area.
  const isolated = { mcpServers: [], allowCommands: false, askUser: undefined, inspectPage: undefined, memory: undefined };

  await runMulti({
    async analyze(signal, correction, onTrace) {
      const history = [...recentText(turn.chat.messages.slice(0, -1)), brief(o.text, true)];
      if (correction) history.push({ id: newId(), role: "user", content: correction, createdAt: Date.now() });
      const messages = await runTurn({
        ...ctx.request,
        system: ctx.system({ coordinator: true, canAsk: false, canInspect: false, canRunCommands: false }),
        history,
        toolbox: ctx.toolbox({ ...isolated, mode: "plan" }),
        sources: [],
        signal,
        maxSteps: ANALYSIS_STEPS,
        onUpdate: tracker(onTrace),
      });
      addUsage(usage, messages[messages.length - 1]?.usage);
      return outcome(messages, signal);
    },
    propose: o.propose,
    async runTask(task, signal, onTrace) {
      const sources = searchDocs(ctx.docs, task.instructions);
      const files: string[] = [];
      changed.set(task.id, files);
      const messages = await runTurn({
        ...ctx.request,
        system: ctx.system({
          agent: { title: task.title, area: task.area, contracts: current?.contracts },
          canRunCommands: false,
          canInspect: false,
          canAsk: false,
        }),
        history: [brief(taskBrief(task, o.text), true)],
        toolbox: ctx.toolbox({
          ...isolated,
          writeScope: task.area,
          confirm: (req) => o.confirm({ ...req, agent: task.title }),
          onWrite: (path) => void (files.includes(path) || files.push(path)),
        }),
        sources,
        signal,
        onUpdate: tracker(onTrace),
      });
      // L'ultimo aggiornamento può essere saltato: i passaggi devono restare completi.
      onTrace(undefined, agentTrace(messages));
      addUsage(usage, messages[messages.length - 1]?.usage);
      return outcome(messages, signal) || "—";
    },
    async review(run, signal, onActivity) {
      let activity: string | undefined;
      // Anche il lavoro degli agenti è da verificare: loro non possono eseguire comandi.
      const toolbox = ctx.toolbox({ askUser: undefined, knownFiles: undefined });
      for (const path of [...changed.values()].flat()) toolbox.unverified.wrote(path);
      const messages = await runTurn({
        ...ctx.request,
        // Lo schema vale per la risposta finale, che qui scrive il revisore.
        responseFormat: ctx.responseFormat,
        system: ctx.system({ reviewer: true, canAsk: false }),
        history: [brief(reviewBrief(run, o.text, (t) => changed.get(t.id) ?? []))],
        toolbox,
        verify: ctx.verifier(toolbox),
        sources: [],
        signal,
        onUpdate(messages) {
          // I passaggi del revisore si vedono nella chat dopo la vista degli agenti, come un turno normale.
          const at = turn.chat.messages.findIndex((m) => m.id === holder.id);
          turn.set({ ...turn.chat, messages: [...turn.chat.messages.slice(0, at + 1), ...messages.slice(1)], updatedAt: Date.now() });
          const next = lastActivity(messages);
          if (next && next !== activity) onActivity((activity = next));
        },
      });
      outcome(messages, signal);
    },
    async single() {
      await singleTurn(o, turn, ctx);
    },
    onUpdate: setRun,
  }, o.signal);
  return turn.chat;
}
