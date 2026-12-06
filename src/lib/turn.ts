import type { Chat, ChatMessage, TokenUsage } from "../types";
import { turnMemoryChanges } from "./memory";
import { ASK_TOOL } from "./tools";
import { turnChanges } from "./undo";

/** Cosa ha fatto l'agente in un turno, per la riga di riepilogo a fine risposta. */
export interface TurnSummary {
  /** File scritti (una voce per file; `created` se prima non esisteva). */
  files: { path: string; created: boolean }[];
  /** Comandi da terminale, nell'ordine. */
  commands: { command: string; error: boolean }[];
  /** Altri strumenti (lettura, ricerca, MCP…) con quante volte sono stati usati. */
  tools: { name: string; count: number; errors: number }[];
  memory: number;
  usage?: TokenUsage;
  /** Durata del turno in ms (assente nelle chat salvate prima di questa funzione). */
  duration?: number;
}

/** Strumenti che hanno già un loro riepilogo (comandi, memoria) o non sono lavoro (domande all'utente). */
const OWN_SUMMARY = new Set(["run_command", "remember", "forget", ASK_TOOL]);

/** Messaggi del turno, cioè quelli dopo il messaggio dell'utente fino al successivo. */
export function turnMessages(chat: Chat, turnId: string): ChatMessage[] {
  const start = chat.messages.findIndex((m) => m.id === turnId);
  if (start < 0) return [];
  const end = chat.messages.findIndex((m, i) => i > start && m.role === "user");
  return chat.messages.slice(start + 1, end < 0 ? undefined : end);
}

export function turnSummary(chat: Chat, turnId: string): TurnSummary {
  const messages = turnMessages(chat, turnId);
  const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId, m]));

  const files = new Map<string, { path: string; created: boolean }>();
  for (const c of [...turnChanges(chat, turnId)].sort((a, b) => a.at - b.at)) {
    if (!files.has(c.path)) files.set(c.path, { path: c.path, created: c.before === null });
  }

  const commands: TurnSummary["commands"] = [];
  const tools = new Map<string, { name: string; count: number; errors: number }>();
  for (const m of messages) {
    for (const call of m.toolCalls ?? []) {
      const error = !!results.get(call.id)?.error;
      if (call.name === "run_command") {
        let command = "";
        try {
          command = String(JSON.parse(call.arguments).command ?? "");
        } catch {
          command = "";
        }
        commands.push({ command, error });
      } else if (!OWN_SUMMARY.has(call.name)) {
        const entry = tools.get(call.name) ?? { name: call.name, count: 0, errors: 0 };
        entry.count++;
        if (error) entry.errors++;
        tools.set(call.name, entry);
      }
    }
  }

  const replies = messages.filter((m) => m.role === "assistant");
  const last = replies[replies.length - 1];
  const user = chat.messages.find((m) => m.id === turnId);
  const ended = [...replies].reverse().find((m) => m.endedAt)?.endedAt ?? last?.multi?.endedAt;

  return {
    files: [...files.values()],
    commands,
    tools: [...tools.values()].sort((a, b) => b.count - a.count),
    memory: turnMemoryChanges(chat, turnId).filter((c) => !c.undone).length,
    usage: last?.usage,
    duration: user && ended && ended >= user.createdAt ? ended - user.createdAt : undefined,
  };
}

/** true se nel turno l'agente ha lavorato con strumenti: le risposte semplici non hanno riepilogo. */
export function hasWork(s: TurnSummary): boolean {
  return s.files.length + s.commands.length + s.tools.length + s.memory > 0;
}

/** "45 s", "2 min 5 s", "1 h 3 min". */
export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
