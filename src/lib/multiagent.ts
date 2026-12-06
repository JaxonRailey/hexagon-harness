import { t } from "../i18n";
import type { AgentTrace, ChatMessage, MultiRun, SubTask } from "../types";
import { hasParent, overlaps } from "./areas";
import { newId } from "./storage";
import { readableArgs } from "./text";

/** Sotto-task massimi proposti dal coordinatore. */
export const MAX_TASKS = 6;
/** Agenti che lavorano contemporaneamente. */
export const MAX_PARALLEL = 4;
/** Passaggi con strumenti concessi al coordinatore per capire come dividere. */
export const ANALYSIS_STEPS = 5;

export const COORDINATOR_PROMPT =
  "## Coordinatore\n" +
  "Sei il coordinatore di una squadra di agenti. Non svolgi la richiesta: decidi se conviene dividerla in parti da svolgere in parallelo.\n" +
  "- Dividi **solo** se ci sono almeno 2 parti davvero indipendenti e abbastanza grandi da valerne la pena. " +
  "Per richieste piccole, domande, spiegazioni o lavori molto intrecciati non dividere.\n" +
  "- Se dalla sola richiesta è evidente che non conviene dividere, rispondi subito senza usare strumenti.\n" +
  "- Altrimenti esplora il minimo indispensabile (list_files, search_files, read_file) per capire quali file toccare.\n" +
  `- Al massimo ${MAX_TASKS} parti. Ogni parte ha un'area: i file e le cartelle (percorsi relativi) che potrà modificare, compresi i file nuovi. ` +
  "Le aree di parti diverse **non devono avere file né cartelle in comune**. Una parte che deve solo leggere ha l'area vuota.\n" +
  "- In \"contracts\" scrivi ciò che le parti devono rispettare per combaciare: nomi, firme di funzioni, formati, file che si richiamano.\n" +
  "- In \"context\" di ogni parte scrivi ciò che hai già scoperto e le serve, così l'agente non deve riesplorare.\n" +
  "- Le istruzioni di ogni parte devono essere chiare e autonome: l'agente non vede la conversazione.\n\n" +
  "Rispondi **solo** con un blocco JSON, senza altro testo:\n" +
  "```json\n" +
  '{"parallel": true, "contracts": "…", "tasks": [{"title": "Titolo breve", "instructions": "Cosa fare", "area": ["src/a.ts", "docs/"], "context": "…"}]}\n' +
  "```\n" +
  'Se non conviene dividere: `{"parallel": false}`.';

export const CORRECTION_PROMPT =
  'La risposta non era un JSON valido. Rispondi solo con il blocco JSON richiesto: {"parallel": false} oppure {"parallel": true, "contracts": "…", "tasks": [...]}.';

export interface PlanTask {
  title: string;
  instructions: string;
  area: string[];
  context?: string;
}

export interface Plan {
  parallel: boolean;
  contracts?: string;
  tasks: PlanTask[];
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Primo oggetto JSON della risposta: in un blocco ```json oppure fra la prima "{" e l'ultima "}". */
function jsonOf(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)];
  for (const c of candidates) {
    if (!c?.trim()) continue;
    try {
      return JSON.parse(c);
    } catch {
      // si prova il candidato successivo
    }
  }
  return undefined;
}

/**
 * Legge il piano del coordinatore. null = risposta illeggibile.
 * Con meno di 2 parti valide si considera non parallelizzabile.
 */
export function parsePlan(raw: string): Plan | null {
  const json = jsonOf(raw) as { parallel?: unknown; contracts?: unknown; tasks?: unknown } | undefined;
  if (!json || typeof json !== "object") return null;
  if (json.parallel === false) return { parallel: false, tasks: [] };
  if (!Array.isArray(json.tasks)) return null;
  const tasks: PlanTask[] = json.tasks
    .map((t: { title?: unknown; instructions?: unknown; area?: unknown; context?: unknown }) => ({
      title: text(t?.title).slice(0, 80),
      instructions: text(t?.instructions),
      area: (Array.isArray(t?.area) ? t.area : typeof t?.area === "string" ? [t.area] : [])
        .map(text)
        // Niente percorsi che risalgono o assoluti: l'area deve stare nella cartella.
        .filter((a: string) => a && !hasParent(a) && !/^([a-z]:|[\\/])/i.test(a)),
      context: text(t?.context) || undefined,
    }))
    .filter((t) => t.title && t.instructions)
    .slice(0, MAX_TASKS);
  if (tasks.length < 2) return { parallel: false, tasks: [] };
  return { parallel: true, contracts: text(json.contracts) || undefined, tasks };
}

/**
 * Sotto-task da avviare ora: in attesa, entro il limite di agenti contemporanei e con un'area
 * che non tocca quella di nessun agente in corso (né di quelli scelti in questo giro).
 * Due parti con aree sovrapposte vanno quindi in sequenza, mai insieme.
 */
export function nextRunnable(tasks: SubTask[], limit = MAX_PARALLEL): SubTask[] {
  const busy = tasks.filter((t) => t.status === "running");
  const picked: SubTask[] = [];
  for (const t of tasks) {
    if (busy.length + picked.length >= limit) break;
    if (t.status !== "waiting") continue;
    if ([...busy, ...picked].some((o) => overlaps(o.area, t.area))) continue;
    picked.push(t);
  }
  return picked;
}

export function isFinal(status: MultiRun["status"]): boolean {
  return ["done", "partial", "cancelled", "error", "single"].includes(status);
}

export type OnTrace = (activity: string | undefined, trace: AgentTrace) => void;

export interface MultiDeps {
  /** Turno del coordinatore; restituisce il testo finale. `correction` = secondo tentativo. */
  analyze(signal: AbortSignal, correction: string | undefined, onTrace: OnTrace): Promise<string>;
  /** Mostra la proposta e attende la scelta dell'utente: true = Accetta. */
  propose(run: MultiRun): Promise<boolean>;
  /** Lavoro di un agente; restituisce il resoconto o lancia un errore. */
  runTask(task: SubTask, signal: AbortSignal, onTrace: OnTrace): Promise<string>;
  /** Revisione finale (unione, test, risposta). */
  review(run: MultiRun, signal: AbortSignal, onActivity: (activity: string) => void): Promise<void>;
  /** Esecuzione normale con un solo agente. */
  single(): Promise<void>;
  onUpdate(run: MultiRun): void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const aborted = (signal: AbortSignal, e?: unknown) => signal.aborted || (e instanceof DOMException && e.name === "AbortError");

/** Coordinatore → proposta → agenti in parallelo → revisore. */
export async function runMulti(deps: MultiDeps, signal: AbortSignal): Promise<MultiRun> {
  const run: MultiRun = { status: "analyzing", tasks: [], startedAt: Date.now() };
  // Ogni aggiornamento riceve una copia, così chi la conserva non vede cambiare l'oggetto.
  const publish = () => deps.onUpdate({ ...run, tasks: run.tasks.map((t) => ({ ...t })), reviewer: run.reviewer && { ...run.reviewer } });
  const finish = (status: MultiRun["status"], extra: Partial<MultiRun> = {}) => {
    Object.assign(run, { status, endedAt: Date.now(), activity: undefined, trace: undefined }, extra);
    publish();
    return run;
  };
  const coordinatorTrace: OnTrace = (activity, trace) => {
    Object.assign(run, { activity, trace });
    publish();
  };
  const cancel = () => {
    for (const t of run.tasks) {
      if (t.status === "waiting" || t.status === "running") Object.assign(t, { status: "cancelled", activity: undefined, endedAt: t.startedAt && Date.now() });
    }
    return finish("cancelled");
  };
  publish();

  // 1. Analisi: il coordinatore decide se dividere.
  let plan: Plan | null;
  try {
    plan = parsePlan(await deps.analyze(signal, undefined, coordinatorTrace));
    if (!plan && !signal.aborted) plan = parsePlan(await deps.analyze(signal, CORRECTION_PROMPT, coordinatorTrace));
  } catch (e) {
    if (aborted(signal, e)) return cancel();
    return finish("error", { error: errorText(e) });
  }
  if (signal.aborted) return cancel();
  if (!plan?.parallel) {
    finish("single", { singleReason: "notParallel" });
    await deps.single();
    return run;
  }

  // 2. Proposta all'utente.
  run.contracts = plan.contracts;
  run.tasks = plan.tasks.map((t) => ({ id: newId(), ...t, status: "waiting" }));
  Object.assign(run, { status: "proposal", activity: undefined, trace: undefined });
  publish();
  let accepted: boolean;
  try {
    accepted = await deps.propose(run);
  } catch (e) {
    if (aborted(signal, e)) return cancel();
    throw e;
  }
  if (signal.aborted) return cancel();
  if (!accepted) {
    run.tasks = [];
    finish("single", { singleReason: "declined", contracts: undefined });
    await deps.single();
    return run;
  }

  // 3. Agenti in parallelo, con le aree che non si sovrappongono mai.
  run.status = "running";
  publish();
  const active = new Map<string, Promise<unknown>>();
  const start = (task: SubTask) => {
    Object.assign(task, { status: "running", startedAt: Date.now() });
    publish();
    const job = deps
      .runTask(task, signal, (activity, trace) => {
        Object.assign(task, { activity, trace });
        publish();
      })
      .then((result) => Object.assign(task, { status: "done", result }))
      .catch((e) => Object.assign(task, aborted(signal, e) ? { status: "cancelled" } : { status: "error", error: errorText(e) }))
      .finally(() => {
        // Restano i passaggi fatti; il testo finale è già nel resoconto.
        Object.assign(task, { activity: undefined, endedAt: Date.now(), trace: task.trace && { ...task.trace, text: "" } });
        active.delete(task.id);
        publish();
      });
    active.set(task.id, job);
  };
  while (!signal.aborted) {
    for (const t of nextRunnable(run.tasks)) start(t);
    if (!active.size) break;
    await Promise.race(active.values());
  }
  // Con l'annullamento si aspetta che gli agenti si fermino, così nessuno scrive dopo la fine.
  await Promise.allSettled(active.values());
  if (signal.aborted) return cancel();

  const ok = run.tasks.filter((t) => t.status === "done").length;
  if (!ok) return finish("error", { error: t.multi.noAgentDone });

  // 4. Revisore: unisce, verifica, esegue i test e risponde.
  run.status = "reviewing";
  run.reviewer = { status: "running", startedAt: Date.now() };
  publish();
  try {
    await deps.review(run, signal, (activity) => {
      run.reviewer!.activity = activity;
      publish();
    });
    run.reviewer = { ...run.reviewer, status: signal.aborted ? "cancelled" : "done", activity: undefined, endedAt: Date.now() };
  } catch (e) {
    const stop = aborted(signal, e);
    run.reviewer = { ...run.reviewer, status: stop ? "cancelled" : "error", activity: undefined, endedAt: Date.now() };
    if (stop) return cancel();
    return finish("error", { error: errorText(e) });
  }
  if (signal.aborted) return cancel();
  return finish(ok === run.tasks.length ? "done" : "partial");
}

/** Messaggio iniziale di un sotto-agente: solo ciò che gli serve, non la conversazione. */
export function taskBrief(task: SubTask, prompt: string, contracts?: string): string {
  return [
    `## Il tuo compito: ${task.title}`,
    task.instructions,
    task.area.length ? `Area che puoi modificare: ${task.area.join(", ")}` : "Compito di sola lettura.",
    task.context ? `## Cosa sa già il coordinatore\n${task.context}` : "",
    contracts ? `## Regole comuni\n${contracts}` : "",
    `## Richiesta originale dell'utente (per contesto; svolgi solo il tuo compito)\n${prompt}`,
  ].filter(Boolean).join("\n\n");
}

/** Messaggio iniziale del revisore: richiesta, regole comuni, resoconti e file modificati da ogni agente. */
export function reviewBrief(run: MultiRun, prompt: string, changed: (task: SubTask) => string[]): string {
  const label: Record<string, string> = { done: "completato", error: "errore", cancelled: "annullato", waiting: "non avviato", running: "in corso" };
  const reports = run.tasks.map((t) => {
    const files = changed(t);
    return [
      `### ${t.title} — ${label[t.status]}`,
      `Compito: ${t.instructions}`,
      `Area: ${t.area.length ? t.area.join(", ") : "sola lettura"}`,
      files.length ? `File modificati: ${files.join(", ")}` : "Nessun file modificato.",
      t.result ? `Resoconto:\n${t.result}` : "",
      t.error ? `Errore: ${t.error}` : "",
    ].filter(Boolean).join("\n");
  });
  return [
    `## Richiesta dell'utente\n${prompt}`,
    run.contracts ? `## Regole comuni date agli agenti\n${run.contracts}` : "",
    `## Lavoro degli agenti\n${reports.join("\n\n")}`,
    "Ora rivedi, unisci e verifica come indicato, poi rispondi all'utente.",
  ].filter(Boolean).join("\n\n");
}

/** Cosa ha fatto un agente finora e cosa sta producendo: testo, ragionamento o argomenti di uno strumento. */
export function agentTrace(messages: ChatMessage[]): AgentTrace {
  const steps = messages.flatMap((m) => m.toolCalls ?? []).filter((c) => c.name).map((c) => activityOf(c.name, c.arguments));
  const reply = [...messages].reverse().find((m) => m.role === "assistant");
  const text = reply?.content || reply?.reasoning || readableArgs(reply?.toolCalls?.at(-1)?.arguments ?? "");
  return { steps: steps.slice(-100), text: text.slice(-4000) };
}

/** Descrizione breve di una chiamata a strumento, per la riga "attività". */
export function activityOf(name: string, rawArgs: string): string {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(rawArgs || "{}");
  } catch {
    // argomenti ancora incompleti
  }
  // Mentre il modello scrive gli argomenti il JSON è incompleto: i campi già arrivati si prendono dal testo.
  const field = (key: string) => {
    if (typeof args[key] === "string") return args[key];
    const found = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(rawArgs);
    return found ? readableArgs(found[1]) : "";
  };
  const path = field("path");
  const a = t.multi.activity;
  if (name.startsWith("mcp__")) {
    const [server, ...tool] = name.slice(5).split("__");
    return a.mcp(server, tool.join("__"));
  }
  switch (name) {
    case "call_tool": return activityOf(field("name"), "");
    case "read_file": return a.read(path);
    case "list_files": return a.list(path);
    case "search_files": return a.search(field("query"));
    case "write_file":
    case "edit_file": return a.write(path);
    case "run_command": return a.command(field("command"));
    case "inspect_page": return a.inspect(path);
    case "load_skill": return a.skill(field("name"));
    case "read_skill_file": return a.skillFile(field("name"), path);
    case "search_knowledge": return a.knowledge(field("query"));
    case "remember": return a.remember(field("text"));
    case "forget": return a.forget(field("text"));
    default: return name;
  }
}
