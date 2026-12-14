import type { Chat } from "../types";
import { chatMode, loopAllowed, startTurn, type SendOptions } from "./runner/turn";
import { prepare } from "./runner/context";
import { singleTurn } from "./runner/single";
import { budgetSession, saveLoop, stopLoop } from "./runner/session";
import { beginLoop, driveLoop } from "./runner/loop";

export { chatAssistantId, chatMode, effective, MAX_SPACE_CHARS, titleFrom, type SendOptions } from "./runner/turn";
export { LOOP_RETRY_DELAYS, resumeLoop } from "./runner/loop";
export { sendMultiMessage, type MultiSendOptions } from "./runner/multi";

/** Aggiunge il messaggio dell'utente, prepara il contesto ed esegue il turno; se un loop è attivo, lo porta avanti. */
export async function sendMessage(o: SendOptions): Promise<Chat> {
  if (loopAllowed(o) && (chatMode(o.chat, o.config) === "loop" || o.skills.some(s => s.loop))) return budgetSession(o, false, sendSingle);
  return sendSingle(o);
}

async function sendSingle(o: SendOptions): Promise<Chat> {
  const turn = startTurn(o);
  const automatic = o.chat.mode === "loop" && loopAllowed(o);
  try {
    if (automatic) await beginLoop(o, turn);
    await singleTurn(o, turn, await prepare(o, turn, true));
  } catch (e) {
    if (!automatic || turn.chat.loop?.status !== "running") throw e;
    const paused = stopLoop(o, turn.chat, "error", e instanceof Error ? e.message : String(e));
    await saveLoop(o, paused);
    return paused;
  }
  if (turn.chat.loop?.reason === "stalled" && turn.chat.loop !== o.chat.loop) await saveLoop(o, turn.chat);
  return driveLoop(o, turn.chat);
}
