/**
 * Nodi JSON richiudibili nell'editor. Una textarea non sa nascondere righe: mostra quindi un testo
 * accorciato (`{…}`), mentre il valore resta sempre quello intero. Qui si passa dall'uno all'altro.
 */

export const FOLDED = "…";

/** Un nodo su più righe: dalla parentesi aperta a quella chiusa. `path` lo ritrova in un testo riscritto. */
export interface FoldRegion {
  open: number;
  close: number;
  path: string;
}

/** Contenuto nascosto di un nodo chiuso: [start, end) nel testo intero, parentesi escluse. */
export interface Fold {
  start: number;
  end: number;
}

export interface FoldState {
  value: string;
  folds: Fold[];
}

/** Cerca le parentesi saltando le stringhe: funziona anche su JSON non ancora valido. */
export function foldRegions(text: string): FoldRegion[] {
  const regions: FoldRegion[] = [];
  const stack: { char: string; open: number; line: number; path: string; index: number; key: string }[] = [];
  let line = 0;
  let last = ""; // ultima stringa letta: se segue «:» è la chiave
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const top = stack[stack.length - 1];
    if (c === "\n") line++;
    else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      last = text.slice(i + 1, j);
      i = text[j] === "\n" ? j - 1 : j;
    } else if (c === ":" && top) top.key = last;
    else if (c === "," && top) top.index++;
    else if (c === "{" || c === "[") {
      const name = !top ? "" : top.char === "[" ? String(top.index) : top.key;
      stack.push({ char: c, open: i, line, path: top ? `${top.path}/${JSON.stringify(name)}` : "", index: 0, key: "" });
    } else if (c === "}" || c === "]") {
      if (!top || (top.char === "{") !== (c === "}")) continue;
      stack.pop();
      if (line > top.line) regions.push({ open: top.open, close: i, path: top.path });
    }
  }
  return regions.sort((a, b) => a.open - b.open);
}

export const foldOf = (r: FoldRegion): Fold => ({ start: r.open + 1, end: r.close });

/** I nodi chiusi che si vedono: quelli dentro un altro nodo chiuso restano ricordati ma nascosti. */
function outer(folds: Fold[]): Fold[] {
  const shown: Fold[] = [];
  for (const f of [...folds].sort((a, b) => a.start - b.start)) {
    if (!shown.length || f.start >= shown[shown.length - 1].end) shown.push(f);
  }
  return shown;
}

export function foldedText({ value, folds }: FoldState): string {
  let text = "";
  let at = 0;
  for (const f of outer(folds)) {
    text += value.slice(at, f.start) + FOLDED;
    at = f.end;
  }
  return text + value.slice(at);
}

/** Posizione nel testo accorciato → posizione nel testo intero. */
export function toFull({ folds }: FoldState, pos: number): number {
  let extra = 0;
  for (const f of outer(folds)) {
    if (pos <= f.start - extra) break;
    extra += f.end - f.start - FOLDED.length;
  }
  return pos + extra;
}

/** Posizione nel testo intero → posizione nel testo accorciato; null se è nascosta. */
export function toShown({ folds }: FoldState, pos: number): number | null {
  let extra = 0;
  for (const f of outer(folds)) {
    if (pos < f.start) break;
    if (pos < f.end) return null;
    extra += f.end - f.start - FOLDED.length;
  }
  return pos - extra;
}

/**
 * Riporta sul testo intero una modifica fatta al testo accorciato. `caret` è il cursore dopo la modifica.
 * Chi tocca un nodo chiuso lo riapre; il contenuto nascosto si cancella solo insieme a tutte e due le parentesi.
 */
export function applyFoldedEdit(state: FoldState, next: string, caret: number): FoldState & { caret: number } {
  const prev = foldedText(state);
  let tail = 0;
  const maxTail = Math.min(prev.length, next.length - caret);
  while (tail < maxTail && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  let head = 0;
  const maxHead = Math.min(prev.length, next.length) - tail;
  while (head < maxHead && prev[head] === next[head]) head++;
  const end = prev.length - tail;
  const inserted = next.slice(head, next.length - tail);

  const touched = new Set<Fold>();
  let rejected = false;
  for (const f of outer(state.folds)) {
    const mark = toShown(state, f.start - 1)! + 1;
    const whole = head <= mark - 1 && end >= mark + 2;
    if (whole || head > mark + 1 || end < mark) continue;
    touched.add(f);
    if (head <= mark && end > mark) rejected = true;
  }
  if (rejected) {
    const folds = state.folds.filter((f) => !touched.has(f));
    return { value: state.value, folds, caret: toFull(state, head) };
  }

  const from = toFull(state, head);
  const to = toFull(state, end);
  const delta = inserted.length - (to - from);
  const folds: Fold[] = [];
  for (const f of state.folds) {
    if (touched.has(f)) continue;
    if (f.start - 1 >= to) folds.push({ start: f.start + delta, end: f.end + delta });
    else if (f.end + 1 <= from) folds.push(f);
  }
  return { value: state.value.slice(0, from) + inserted + state.value.slice(to), folds, caret: from + inserted.length };
}

/** Il testo è stato riscritto da fuori (interruttore di un server, salvataggio): si richiudono gli stessi nodi. */
export function refold(state: FoldState, value: string): FoldState {
  if (!state.folds.length) return { value, folds: [] };
  const closed = new Set(foldRegions(state.value).filter((r) => state.folds.some((f) => f.start === r.open + 1)).map((r) => r.path));
  return { value, folds: foldRegions(value).filter((r) => closed.has(r.path)).map(foldOf) };
}
