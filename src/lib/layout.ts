/** Larghezza dell'elenco delle chat: quella iniziale sta in styles.css (`--sidebar-width`). */
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 440;

export function clampSidebar(width: number): number {
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
}

/** Ordine salvato applicato a `all`: le voci sconosciute si ignorano, quelle nuove vanno in fondo. */
export function ordered<T extends string>(saved: readonly string[] | undefined, all: readonly T[]): T[] {
  const known = [...new Set(saved ?? [])].filter((id): id is T => all.includes(id as T));
  return [...known, ...all.filter((id) => !known.includes(id))];
}

/** Sposta `item` al posto di `target`. */
export function moveTo<T>(list: readonly T[], item: T, target: T): T[] {
  const next = list.filter((x) => x !== item);
  next.splice(list.indexOf(target), 0, item);
  return next;
}
