import type { ApprovalMode, Chat, ConfirmRequest } from "../types";
import { isDestructive } from "./danger";

/**
 * Modalità di approvazione aggiornata subito, anche a turno in corso: il turno usa una copia della chat,
 * quindi la scelta fatta durante l'esecuzione (es. "Approva sempre" nella finestra) si legge da qui.
 * La condividono la chat dell'app e il bot Telegram.
 */
export const liveApproval = new Map<string, ApprovalMode>();

/** true se "Approva sempre" vale per la richiesta: mai per la memoria e per i comandi distruttivi. */
export function autoApproved(chatId: string, req: ConfirmRequest): boolean {
  if (liveApproval.get(chatId) !== "auto" || req.kind === "memory" || (req.kind === "write" && req.memory)) return false;
  return req.kind !== "command" || !isDestructive(req.command);
}

export function withApproval(c: Chat): Chat {
  const mode = liveApproval.get(c.id);
  return mode ? { ...c, approval: mode === "auto" ? "auto" : undefined } : c;
}
