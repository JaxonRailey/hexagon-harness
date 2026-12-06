import type { Chat, FileChange, Snapshot } from "../types";
import { backend } from "./backend";

export interface UndoStep {
  root: string;
  path: string;
  /** Contenuto da ripristinare; null = il file non esisteva e va eliminato. */
  restore: string | null;
  /** Il file è stato cambiato dopo la modifica dell'AI (da te o da un comando). */
  conflict: boolean;
}

const key = (c: Pick<FileChange, "root" | "path">) => `${c.root}\u0000${c.path}`;

/**
 * Per ogni file toccato nel turno: si torna al contenuto precedente alla prima modifica.
 * C'è conflitto se il file attuale non coincide con il risultato dell'ultima modifica.
 */
export function planUndo(changes: FileChange[], current: Map<string, string | null>): UndoStep[] {
  const byFile = new Map<string, { first: FileChange; last: FileChange }>();
  for (const c of [...changes].sort((a, b) => a.at - b.at)) {
    const entry = byFile.get(key(c));
    if (entry) entry.last = c;
    else byFile.set(key(c), { first: c, last: c });
  }
  return [...byFile.entries()].map(([k, { first, last }]) => ({
    root: first.root,
    path: first.path,
    restore: first.before,
    conflict: (current.get(k) ?? null) !== last.after,
  }));
}

export function turnChanges(chat: Chat, turnId: string): FileChange[] {
  return (chat.changes ?? []).filter((c) => c.turnId === turnId);
}

/** Istantanea utilizzabile del turno (presa prima del suo primo comando). */
export function turnSnapshot(chat: Chat, turnId: string): Snapshot | undefined {
  return chat.snapshots?.find((s) => s.turnId === turnId && s.complete);
}

/** Quante cose si possono annullare nel turno: file scritti più, se c'è, l'istantanea dei comandi. */
export function undoableCount(chat: Chat, turnId: string): number {
  return turnChanges(chat, turnId).length + (turnSnapshot(chat, turnId) ? 1 : 0);
}

/** Il turno e quelli successivi, in ordine (id dei messaggi dell'utente). */
export function turnsFrom(chat: Chat, turnId: string): string[] {
  const turns = chat.messages.filter((m) => m.role === "user").map((m) => m.id);
  const i = turns.indexOf(turnId);
  return i < 0 ? [turnId] : turns.slice(i);
}

export interface UndoMessages {
  /** Conferma quando dei file sono stati cambiati dopo le modifiche dell'AI. */
  conflict(paths: string[]): string;
  /** Conferma del ripristino da istantanea: file ripristinati, eliminati e turni successivi coinvolti. */
  snapshot(restored: number, deleted: number, later: number): string;
}

/**
 * Annulla un turno. Con un'istantanea la cartella torna com'era prima del primo comando (anche gli effetti
 * dei comandi) e poi si annullano le scritture fatte prima di quel comando. Il ripristino riguarda la cartella
 * intera, quindi annulla anche i turni successivi. Restituisce la chat aggiornata, o null se l'utente rinuncia.
 */
export async function undoTurn(chat: Chat, turnId: string, ask: (message: string) => Promise<boolean>, messages: UndoMessages): Promise<Chat | null> {
  const b = await backend();
  const snap = turnSnapshot(chat, turnId);
  if (!snap) return undoWrites(chat, turnId, turnChanges(chat, turnId), ask, messages);

  const later = turnsFrom(chat, turnId).slice(1).filter((id) => undoableCount(chat, id) > 0).length;
  const plan = await b.snapshotRestore(snap.root, chat.id, snap.id, true);
  if (!(await ask(messages.snapshot(plan.restored.length, plan.deleted.length, later)))) return null;
  await b.snapshotRestore(snap.root, chat.id, snap.id, false);
  // Le scritture fatte prima del comando sono già nell'istantanea: si torna al contenuto ancora precedente.
  const before = turnChanges(chat, turnId).filter((c) => c.at < snap.at);
  const current = new Map<string, string | null>();
  for (const c of before) if (!current.has(key(c))) current.set(key(c), c.after);
  for (const s of planUndo(before, current)) {
    if (s.restore === null) await b.remove(s.root, s.path);
    else await b.write(s.root, s.path, s.restore);
  }
  const gone = new Set(turnsFrom(chat, turnId));
  for (const s of chat.snapshots ?? []) if (gone.has(s.turnId)) await b.snapshotDelete(chat.id, s.id).catch(() => {});
  return {
    ...chat,
    changes: (chat.changes ?? []).filter((c) => !gone.has(c.turnId)),
    snapshots: (chat.snapshots ?? []).filter((s) => !gone.has(s.turnId)),
    updatedAt: Date.now(),
  };
}

async function undoWrites(chat: Chat, turnId: string, changes: FileChange[], ask: (message: string) => Promise<boolean>, messages: UndoMessages): Promise<Chat | null> {
  const b = await backend();
  const current = new Map<string, string | null>();
  for (const c of changes) {
    if (!current.has(key(c))) current.set(key(c), await b.read(c.root, c.path).catch(() => null));
  }
  const steps = planUndo(changes, current);
  const conflicts = steps.filter((s) => s.conflict).map((s) => s.path);
  if (conflicts.length && !(await ask(messages.conflict(conflicts)))) return null;
  for (const s of steps) {
    if (s.restore === null) await b.remove(s.root, s.path);
    else await b.write(s.root, s.path, s.restore);
  }
  return { ...chat, changes: (chat.changes ?? []).filter((c) => c.turnId !== turnId), updatedAt: Date.now() };
}
