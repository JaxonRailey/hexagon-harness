import { pick, t } from "../i18n";
import type { ChatLoop, LoopNotes, LoopTask } from "../types";
import { accepted } from "./loopPlan";
import type { ToolObservation } from "./loopStall";
import { isCheck } from "./verify";

const line = { type: "string", minLength: 1, maxLength: 320 };
export const noteFields = {
  task: { type: "integer", minimum: 1 },
  decision: line, reason: line, attempt: line, result: line, failed: { type: "boolean" },
  issue: line, resolved: line, solution: line, next: line,
  files: { type: "array", minItems: 1, maxItems: 8, items: line },
};

function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 320) {
    throw new Error(pick("Ogni appunto richiede da 1 a 320 caratteri.", "Each note needs 1 to 320 characters."));
  }
  return value.trim().replace(/\s+/g, " ");
}

function recent(items: string[] = [], extra: string[]) {
  return [...new Set([...extra, ...items])].slice(0, 16);
}

function update(loop: ChatLoop, index: number, notes: LoopNotes): ChatLoop {
  return { ...loop, plan: loop.plan!.map((task, i) => i === index ? { ...task, notes } : task) };
}

/** Un aggiornamento è indivisibile. Lo strumento non può alterare verifiche, piano o esiti osservati. */
export function recordNote(loop: ChatLoop, args: Record<string, unknown>): ChatLoop {
  const index = loop.plan?.findIndex(task => !accepted(task)) ?? -1;
  if (loop.status !== "running" || index < 0 || args.task !== index + 1) {
    throw new Error(pick("Indica il numero del compito corrente del loop attivo.", "Specify the current task number of the active loop."));
  }
  const keys = Object.keys(args);
  if (keys.length < 2 || keys.some(k => !Object.hasOwn(noteFields, k))) {
    throw new Error(pick("Appunto vuoto o campo sconosciuto.", "Empty note or unknown field."));
  }
  const notes = { ...loop.plan![index].notes };
  if ("decision" in args || "reason" in args) {
    const choice = text(args.decision);
    notes.decisions = [{ choice, reason: text(args.reason) }, ...(notes.decisions ?? []).filter(d => d.choice !== choice)].slice(0, 10);
  }
  if ("attempt" in args || "result" in args || "failed" in args) {
    if (typeof args.failed !== "boolean") throw new Error(pick("Specifica failed per il tentativo.", "Specify failed for the attempt."));
    const item = { approach: text(args.attempt), result: text(args.result), failed: args.failed };
    notes.attempts = [item, ...(notes.attempts ?? []).filter(a =>
      a.approach !== item.approach || a.result !== item.result || a.failed !== item.failed)].slice(0, 12);
  }
  if ("resolved" in args || "solution" in args) {
    const problem = text(args.resolved);
    const solution = text(args.solution);
    if (!notes.issues?.some(i => i.problem === problem && !i.solution)) {
      throw new Error(pick("Problema aperto non trovato. Usa il testo esatto.", "Open issue not found. Use its exact text."));
    }
    notes.issues = notes.issues.map(i => i.problem === problem ? { problem, solution } : i);
  }
  if ("issue" in args) {
    const problem = text(args.issue);
    const others = (notes.issues ?? []).filter(i => i.problem !== problem);
    const open = others.filter(i => !i.solution);
    if (open.length >= 10) throw new Error(pick("Ci sono già 10 problemi aperti per questo compito.", "This task already has 10 open issues."));
    notes.issues = [{ problem }, ...open, ...others.filter(i => i.solution)].slice(0, 16);
  }
  if ("files" in args) {
    if (!Array.isArray(args.files) || !args.files.length || args.files.length > 8) {
      throw new Error(pick("Indica da 1 a 8 file.", "Specify 1 to 8 files."));
    }
    notes.files = recent(notes.files, args.files.map(text));
  }
  if ("next" in args) notes.next = text(args.next);
  return update(loop, index, notes);
}

/** Nessuna copia di comandi, contenuti di file, output o credenziali negli appunti automatici. */
export function recordObservation(loop: ChatLoop, event: ToolObservation): ChatLoop {
  const index = loop.plan?.findIndex(task => !accepted(task)) ?? -1;
  if (index < 0 || loop.status !== "running") return loop;
  const notes = { ...loop.plan![index].notes };
  if (event.writtenPath) notes.written = recent(notes.written, [event.writtenPath]);
  else if (event.commandStatus) {
    let command: unknown;
    try { command = JSON.parse(event.call.arguments)?.command; } catch { return loop; }
    if (typeof command !== "string" || !isCheck(command)) return loop;
    notes.checks = [{ round: loop.turns, status: event.commandStatus }, ...(notes.checks ?? [])].slice(0, 12);
  } else return loop;
  return update(loop, index, notes);
}

/** Vista limitata per la ripresa. Le note complete restano consultabili con loop_recall. */
export function notesContext(plan: LoopTask[], maxChars = 4800) {
  const current = plan.findIndex(task => !accepted(task));
  if (current < 0) return "";
  const order = new Set([current, ...(plan[current].dependsOn ?? []).map(n => n - 1),
    ...Array.from({ length: current }, (_, i) => current - i - 1)]);
  const records: string[] = [];
  let room = maxChars - t.prompt.notesData.length - 2;
  function add(task: number, data: object) {
    const line = JSON.stringify({ task: task + 1, ...data });
    if (line.length + 1 <= room) {
      records.push(line);
      room -= line.length + 1;
    }
  }
  for (const i of order) {
    const n = plan[i]?.notes;
    if (!n) continue;
    if (i === current && n.next) add(i, { next: n.next });
    if (n.checks?.length) add(i, { checks: n.checks.slice(0, 3) });
    for (const issue of n.issues?.filter(item => !item.solution) ?? []) add(i, { issue: issue.problem });
    for (const attempt of n.attempts?.filter(a => a.failed).slice(0, 3) ?? []) add(i, { attempt });
    for (const decision of n.decisions?.slice(0, 3) ?? []) add(i, { decision });
    for (const path of recent(n.files, n.written ?? []).slice(0, 6)) add(i, { file: path });
    for (const attempt of n.attempts?.filter(a => !a.failed).slice(0, 2) ?? []) add(i, { attempt });
  }
  return records.length ? t.prompt.notesData + "[" + records.join(",") + "]" : "";
}
