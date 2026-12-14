import type { Chat } from "../types";
import { backend } from "./backend";
import { turnMemoryChanges } from "./memory";
import { turnChanges, turnsFrom, turnSnapshot } from "./undo";

/**
 * Modifica di un messaggio e Rigenera: la conversazione riparte dal messaggio dell'utente `turnId`,
 * che viene tolto insieme a tutto ciò che segue, e poi si invia di nuovo.
 */

/** Effetti ancora attivi dei turni che verranno tolti: file scritti, comandi annullabili, ricordi non annullati. */
export function rewindEffects(chat: Chat, turnId: string): { files: number; commands: boolean; memory: number } {
  const files = new Set<string>();
  let commands = false;
  let memory = 0;
  for (const id of turnsFrom(chat, turnId)) {
    for (const c of turnChanges(chat, id)) files.add(`${c.root}\u0000${c.path}`);
    if (turnSnapshot(chat, id)) commands = true;
    memory += turnMemoryChanges(chat, id).filter((c) => !c.undone).length;
  }
  return { files: files.size, commands, memory };
}

/** Quanti turni dell'utente vengono dopo `turnId` (tolti anche loro). */
export function laterTurns(chat: Chat, turnId: string): number {
  return Math.max(0, turnsFrom(chat, turnId).length - 1);
}

/**
 * La chat senza il turno `turnId` e i successivi: messaggi, modifiche registrate e istantanee.
 * Il riassunto della conversazione compattata resta solo se copre messaggi ancora presenti.
 */
export function truncateAt(chat: Chat, turnId: string): Chat {
  const at = chat.messages.findIndex((m) => m.id === turnId);
  if (at < 0) return chat;
  const gone = new Set(turnsFrom(chat, turnId));
  const messages = chat.messages.slice(0, at);
  const keepSummary = !!chat.summary && messages.some((m) => m.id === chat.summary!.upToId);
  return {
    ...chat,
    messages,
    loop: chat.loop?.startId && gone.has(chat.loop.startId) ? undefined : chat.loop,
    changes: chat.changes?.filter((c) => !gone.has(c.turnId)),
    memoryChanges: chat.memoryChanges?.filter((c) => !gone.has(c.turnId)),
    snapshots: chat.snapshots?.filter((s) => !gone.has(s.turnId)),
    summary: keepSummary ? chat.summary : undefined,
    updatedAt: Date.now(),
  };
}

/** Elimina dal disco le istantanee dei turni tolti (non servono più per annullare). */
export async function dropSnapshots(before: Chat, after: Chat): Promise<void> {
  const kept = new Set([...(after.snapshots ?? []), ...(after.loop?.checkpoints ?? [])].map((s) => s.id));
  const b = await backend();
  for (const s of [...(before.snapshots ?? []), ...(before.loop?.checkpoints ?? [])]) {
    if (!kept.has(s.id)) await b.snapshotDelete(before.id, s.id).catch(() => {});
  }
}
