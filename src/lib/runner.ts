import type { Chat } from "../types";
import { loopAllowed, startTurn, type SendOptions } from "./runner/turn";
import { prepare } from "./runner/context";
import { singleTurn } from "./runner/single";
import { budgetSession, saveLoop } from "./runner/session";
import { driveLoop } from "./runner/loop";

export { chatAssistantId, chatMode, effective, MAX_SPACE_CHARS, titleFrom, type SendOptions } from "./runner/turn";
export { LOOP_RETRY_DELAYS, resumeLoop } from "./runner/loop";
export { sendMultiMessage, type MultiSendOptions } from "./runner/multi";

/** Aggiunge il messaggio dell'utente, prepara il contesto ed esegue il turno; se un loop è attivo, lo porta avanti. */
export async function sendMessage(o: SendOptions): Promise<Chat> {
  if (loopAllowed(o) && o.skills.some(s => s.loop)) return budgetSession(o, false, sendSingle);
  return sendSingle(o);
}

async function sendSingle(o: SendOptions): Promise<Chat> {
  const turn = startTurn(o);
  await singleTurn(o, turn, await prepare(o, turn, true));
  if (turn.chat.loop?.reason === "stalled" && turn.chat.loop !== o.chat.loop) await saveLoop(o, turn.chat);
  return driveLoop(o, turn.chat);
}
