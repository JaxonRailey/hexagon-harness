import type { ChatMessage, FileChange, LoopWatch, StallCause, ToolCall } from "../types";
import { isCheck } from "./verify";

// Soglie conservative. Il costo da solo non basta per interrompere un lavoro.
export const IDLE_TOKENS = 64_000;
const WINDOW = 12;
const READS = new Set(["read_file", "list_files", "search_files", "load_skill", "read_skill_file", "search_knowledge", "read_result", "find_tools"]);

// Impronte locali per riconoscere ripetizioni, senza duplicare nella chat file, comandi o risultati.
function fingerprint(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function argumentsKey(call: ToolCall): string {
  try {
    const args = JSON.parse(call.arguments);
    if (call.name === "run_command" && typeof args.command === "string") return args.command.trim();
    return JSON.stringify(Object.keys(args).sort().map(key => [key, args[key]]));
  } catch { return call.arguments; }
}

function diagnostic(output: string) {
  // Tempi e orari cambiano a ogni esecuzione. Conserviamo numeri di riga,
  // codici di errore e conteggi dei test, perché distinguono esiti diversi.
  return output.replace(/\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "#")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:ms|s|sec|seconds|secondi)\b/gi, "#")
    .replace(/\s+/g, " ").trim();
}

interface Observation {
  watch: LoopWatch;
  warn?: StallCause;
  pause?: StallCause;
}

function idle(watch: LoopWatch, tokens: number, cause?: StallCause, stop = false): Observation {
  const steps = (watch.idle?.steps ?? 0) + 1;
  const total = (watch.idle?.tokens ?? 0) + tokens;
  watch.idle = { steps, tokens: total };
  if (stop && cause) return { watch, pause: cause };
  if (steps >= 5 && total >= IDLE_TOKENS && watch.warning) return { watch, pause: "tokens" };
  const warning = cause ?? (steps >= 3 && total >= IDLE_TOKENS / 2 ? "tokens" : undefined);
  if (warning && !watch.warning) {
    watch.warning = warning;
    return { watch, warn: warning };
  }
  return { watch };
}

export interface ToolObservation {
  call: ToolCall;
  output: string;
  error: boolean;
  commandStatus?: ChatMessage["commandStatus"];
  writtenPath?: string;
  tokens: number;
}

export function observeTool(previous: LoopWatch = {}, event: ToolObservation, change?: FileChange): Observation {
  const { call, error, output, commandStatus, tokens } = event;
  const name = call.name;
  const watch: LoopWatch = { ...previous, text: undefined };
  if (!error && ["loop_start", "loop_task", "loop_finish"].includes(name)) return { watch: {} };
  if (!error && (name === "loop_note" || name === "loop_recall")) return { watch };
  if (commandStatus === "denied" || (commandStatus === "failed" && /^(?:Comando interrotto dall'utente|Command interrupted by the user)\./.test(output))) {
    return { watch: { edits: watch.edits, failures: watch.failures } };
  }
  if (event.writtenPath && change && change.path === event.writtenPath) {
    const file = fingerprint(JSON.stringify([change.root, change.path]));
    const from = change.before === null ? -1 : fingerprint(change.before);
    const to = fingerprint(change.after);
    if (from === to) return idle(watch, tokens, (watch.idle?.steps ?? 0) >= 2 ? "repeat" : undefined, (watch.idle?.steps ?? 0) >= 5);
    const last = watch.edits?.find(e => e.file === file);
    const reversals = last && last.from === to && last.to === from ? last.reversals + 1 : 0;
    const other = (watch.edits ?? []).filter(e => e.file !== file);
    watch.edits = [...other, { file, from, to, reversals }].slice(-WINDOW);
    watch.reads = undefined;
    if (reversals) return idle(watch, tokens, reversals >= 2 ? "reversal" : undefined, reversals >= 4);
    return { watch: { edits: watch.edits, failures: watch.failures } };
  }

  const args = argumentsKey(call);
  const command = fingerprint(name + "\0" + args);
  if (error || commandStatus === "failed") {
    // Un esito generico (ad esempio exit 1 senza output) non basta per
    // collegare due comandi diversi. Per gli altri strumenti conta anche la richiesta.
    const shared = commandStatus === "failed" && output.includes("\n\n") &&
      !/\n\n\((?:nessun output|no output)\)\s*$/.test(output);
    const diagnosticKey = fingerprint((shared ? name : command) + "\0" + diagnostic(output));
    watch.failures = [...(watch.failures ?? []), { command, diagnostic: diagnosticKey }].slice(-WINDOW);
    const hits = watch.failures.filter(f => f.diagnostic === diagnosticKey).length;
    if (hits >= 2) return idle(watch, tokens, hits >= 3 ? "failure" : undefined, hits >= 6);
    return { watch: { ...watch, idle: undefined, warning: undefined } };
  }
  if (commandStatus === "passed") {
    const failures = watch.failures?.filter(f => f.command !== command);
    return { watch: { failures, edits: isCheck(args) ? undefined : watch.edits } };
  }
  if (READS.has(name)) {
    const key = fingerprint(command + "\0" + output);
    const repeated = watch.reads?.includes(key);
    watch.reads = [...(watch.reads ?? []), key].slice(-WINDOW);
    if (repeated) {
      const repeats = (watch.idle?.steps ?? 0) + 1;
      return idle(watch, tokens, repeats >= 2 ? "repeat" : undefined, repeats >= 5);
    }
    return { watch: { ...watch, idle: undefined, warning: undefined } };
  }
  // Un polling volontario (comandi, MCP) o un rifiuto non prova uno stallo.
  return { watch: { failures: watch.failures, edits: watch.edits } };
}

/** Giri automatici senza strumenti. Un testo lungo e nuovo può essere il lavoro richiesto. */
export function observeReply(previous: LoopWatch = {}, content: string, tokens: number): Observation {
  const text = content.trim().replace(/\s+/g, " ");
  const key = fingerprint(text);
  const recent = [...(previous.text ?? []), key].slice(-9);
  const watch = { ...previous, text: recent };
  // Riconosce anche sequenze come A-B-A-B-A-B. Le risposte originali
  // restano solo nella cronologia, senza duplicarle nello stato del loop.
  for (const size of [1, 2, 3]) {
    if (recent.length < size * 2) continue;
    const block = recent.slice(-size);
    const matches = (n: number) => block.every((v, i) => recent.at(-n * size + i) === v);
    if (!matches(2)) continue;
    if (matches(3)) return { watch, pause: size === 1 ? "reply" : "repeat" };
    return idle(watch, tokens, size === 1 ? "reply" : "repeat");
  }
  if (text.length > 300) return { watch: { ...watch, idle: undefined, warning: undefined } };
  return idle(watch, tokens);
}
