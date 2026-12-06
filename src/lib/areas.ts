/**
 * Aree di lavoro dei sotto-agenti: file e cartelle relativi alla cartella di lavoro.
 * Il confronto è prudente (senza maiuscole, barre unificate): meglio vedere un conflitto in più che uno in meno.
 */

export function normalizeArea(path: string): string {
  const parts = path
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".");
  return parts.join("/").toLowerCase();
}

/** `inner` è uguale a `outer` o sta dentro di essa (cartella). Un'area vuota ("") è tutta la cartella. */
function contains(outer: string, inner: string): boolean {
  return outer === "" || inner === outer || inner.startsWith(outer + "/");
}

/** Due aree si toccano: hanno un file o una cartella in comune. */
export function overlaps(a: string[], b: string[]): boolean {
  const na = a.map(normalizeArea);
  const nb = b.map(normalizeArea);
  return na.some((x) => nb.some((y) => contains(x, y) || contains(y, x)));
}

/** Percorso con "..": non si confronta (potrebbe uscire dall'area pur sembrando dentro). */
export function hasParent(path: string): boolean {
  return path.split(/[\\/]/).includes("..");
}

/** Il percorso è dentro l'area (un file elencato o dentro una cartella elencata). */
export function inArea(path: string, area: string[]): boolean {
  if (hasParent(path)) return false;
  const p = normalizeArea(path);
  return area.some((a) => contains(normalizeArea(a), p));
}
