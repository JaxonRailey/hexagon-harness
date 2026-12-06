import { pick } from "../i18n";
import type { AppConfig, Assistant, Chat, ConfirmRequest, ScheduledTask, Skill } from "../types";
import { backend } from "./backend";
import { resolveModel, type ModelOption } from "./providers";
import { sendMessage } from "./runner";
import { loadChat, newId, saveChat } from "./storage";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Data della n-esima ripetizione. Giorni e settimane seguono il calendario (l'ora legale non sposta l'orario). */
export function occurrence(task: Pick<ScheduledTask, "startAt" | "repeat" | "every">, n: number): number {
  const every = Math.max(1, Math.round(task.every || 1));
  if (task.repeat === "minutes") return task.startAt + n * every * MINUTE;
  if (task.repeat === "hours") return task.startAt + n * every * HOUR;
  const d = new Date(task.startAt);
  d.setDate(d.getDate() + n * every * (task.repeat === "weeks" ? 7 : 1));
  return d.getTime();
}

type Schedule = Pick<ScheduledTask, "startAt" | "repeat" | "every" | "endAt">;

/** Le esecuzioni dopo la data di fine non avvengono. */
function beforeEnd(task: Schedule, at: number | undefined): number | undefined {
  return at !== undefined && task.endAt !== undefined && at > task.endAt ? undefined : at;
}

/** Prossima esecuzione dopo `now`; undefined se non ce ne sono più (attività singola già eseguita o data di fine passata). */
export function nextRunAfter(task: Schedule, now: number): number | undefined {
  if (task.startAt > now) return beforeEnd(task, task.startAt);
  if (task.repeat === "none") return undefined;
  const approx = task.repeat === "minutes" ? MINUTE : task.repeat === "hours" ? HOUR : task.repeat === "weeks" ? 7 * 24 * HOUR : 24 * HOUR;
  let n = Math.max(1, Math.floor((now - task.startAt) / (approx * Math.max(1, task.every))));
  while (occurrence(task, n) <= now) n++;
  while (n > 1 && occurrence(task, n - 1) > now) n--;
  return beforeEnd(task, occurrence(task, n));
}

/** Prima esecuzione al salvataggio: una data passata vale "subito" solo per le attività singole. */
export function initialRun(task: Schedule, now: number): number | undefined {
  if (task.startAt > now || task.repeat === "none") return beforeEnd(task, task.startAt);
  return nextRunAfter(task, now);
}

export function isDue(task: ScheduledTask, now: number): boolean {
  return task.enabled && task.nextRunAt !== undefined && task.nextRunAt <= now && beforeEnd(task, task.nextRunAt) !== undefined;
}

export function newTask(): ScheduledTask {
  const now = Date.now();
  const start = new Date(now + HOUR);
  start.setMinutes(0, 0, 0);
  return {
    id: newId(),
    name: "",
    prompt: "",
    startAt: start.getTime(),
    repeat: "days",
    every: 1,
    mcpServers: [],
    skills: [],
    enabled: true,
    chatId: newId(),
    createdAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------- salvataggio

export async function listTasks(): Promise<ScheduledTask[]> {
  const b = await backend();
  const files = (await b.list(null, "tasks").catch(() => [])).filter((f) => !f.isDir && f.name.endsWith(".json"));
  const out: ScheduledTask[] = [];
  for (const f of files) {
    const text = await b.read(null, f.path).catch(() => null);
    if (!text) continue;
    try {
      const task = JSON.parse(text) as ScheduledTask;
      if (task?.id) out.push(task);
    } catch {
      // file rovinato: ignorato
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "it"));
}

export async function saveTask(task: ScheduledTask): Promise<void> {
  await (await backend()).write(null, `tasks/${task.id}.json`, JSON.stringify(task, null, 2));
}

export async function deleteTask(id: string): Promise<void> {
  await (await backend()).remove(null, `tasks/${id}.json`);
}

// ---------------------------------------------------------------- esecuzione

export interface RunDeps {
  config: AppConfig;
  skills: Skill[];
  mcpNames: string[];
  models: ModelOption[];
  signal: AbortSignal;
  onUpdate(chat: Chat): void;
}

/**
 * Le attività girano senza nessuno davanti: niente scritture né comandi (modalità Plan) e
 * gli strumenti MCP sono approvati solo per i server scelti nell'attività.
 */
export function taskConfirm(task: ScheduledTask) {
  return async (req: ConfirmRequest) => req.kind === "mcp" && task.mcpServers.includes(req.server);
}

/** Esegue l'attività e aggiunge prompt e risposta alla sua conversazione. */
export async function runTask(task: ScheduledTask, deps: RunDeps): Promise<Chat> {
  const now = Date.now();
  const existing = await loadChat(task.chatId).catch(() => null);
  const chat: Chat = {
    ...(existing ?? { id: task.chatId, messages: [], createdAt: now, updatedAt: now }),
    title: task.name,
    taskId: task.id,
    mode: "plan",
    knowledgeId: task.knowledgeId ?? "",
    model: task.model,
  };
  // Assistente "virtuale" con le scelte dell'attività (skill, MCP, knowledge).
  const assistant: Assistant = {
    id: task.id,
    name: task.name,
    systemPrompt: "",
    skills: task.skills,
    mcpServers: task.mcpServers,
    knowledgeId: task.knowledgeId,
    workspace: task.workspace,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
  const ref = task.model || deps.config.defaultModel || deps.models[0]?.ref || "";
  const target = resolveModel(ref, deps.config, deps.models);
  if (!target) throw new Error(pick("Nessun modello disponibile per l'attività.", "No model available for the task."));

  const final = await sendMessage({
    chat,
    text: task.prompt,
    task: { id: task.id, name: task.name },
    provider: target.provider,
    model: target.model,
    config: deps.config,
    assistant,
    skills: deps.skills,
    mcpNames: deps.mcpNames,
    confirm: taskConfirm(task),
    signal: deps.signal,
    onUpdate: deps.onUpdate,
  });
  await saveChat(final);
  return final;
}
