import { useLayoutEffect, useRef, useState, type ClipboardEvent } from "react";
import { t } from "../i18n";
import { applyFoldedEdit, FOLDED, foldOf, foldRegions, foldedText, refold, toFull, toShown, type FoldRegion, type FoldState } from "../lib/fold";
import { highlightCode } from "../lib/markdown";

/**
 * Editor di codice con i colori: una textarea non può colorare il suo testo, quindi lo rende trasparente
 * e dietro mostra la copia evidenziata. Niente a capo automatico: la barra di scorrimento non sposta i caratteri.
 * Con `foldable` ogni nodo JSON su più righe ha accanto un caret per chiuderlo (vedi `lib/fold.ts`).
 */
export function CodeEditor({ value, onChange, onBlur, lang, rows, className = "", invalid, placeholder, foldable }: {
  value: string;
  onChange(value: string): void;
  onBlur?(): void;
  lang: string;
  rows?: number;
  className?: string;
  invalid?: boolean;
  placeholder?: string;
  foldable?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const code = useRef<HTMLElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const caret = useRef<number | null>(null);
  // Stati precedenti per testo mostrato: l'annulla del sistema restituisce «…», non il contenuto nascosto.
  const past = useRef(new Map<string, FoldState>());
  const [stored, setStored] = useState<FoldState>({ value, folds: [] });
  const state = stored.value === value ? stored : refold(stored, value);
  if (state !== stored) {
    past.current.clear(); // testo riscritto da fuori: gli stati precedenti non valgono più
    setStored(state);
  }
  const shown = foldedText(state);

  // La copia (e i caret) seguono lo scorrimento della textarea.
  const sync = () => {
    const area = input.current;
    if (!area) return;
    if (code.current) code.current.style.transform = `translate(${-area.scrollLeft}px, ${-area.scrollTop}px)`;
    if (gutter.current) gutter.current.style.transform = `translateY(${-area.scrollTop}px)`;
  };
  useLayoutEffect(() => {
    if (caret.current !== null) input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
    sync();
  }, [shown]);

  const change = (text: string, at: number) => {
    // Annullando anche la cancellazione dell'ultimo nodo chiuso torna «…»: prima si guarda tra gli stati precedenti.
    let next: FoldState | undefined = text.includes(FOLDED) ? past.current.get(text) : undefined;
    if (state.folds.length) past.current.set(shown, state);
    if (!next && !state.folds.length) next = { value: text, folds: [] };
    if (!next) {
      const edit = applyFoldedEdit(state, text, at);
      next = { value: edit.value, folds: edit.folds };
      // Se il testo mostrato non è quello appena scritto (nodo riaperto), il cursore va rimesso a posto.
      if (foldedText(next) !== text) caret.current = toShown(next, edit.caret);
    }
    setStored(next);
    if (next.value !== value) onChange(next.value);
  };

  /** Copiando un nodo chiuso si copia il suo contenuto, non «…». */
  const copy = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart: from, selectionEnd: to } = e.currentTarget;
    if (!state.folds.length || from === to) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", state.value.slice(toFull(state, from), toFull(state, to)));
    if (e.type === "cut") document.execCommand("delete");
  };

  // Un caret per riga: del nodo chiuso se c'è, altrimenti del più esterno che si apre lì.
  const carets = new Map<number, { region: FoldRegion; closed: boolean }>();
  if (foldable) {
    for (const region of foldRegions(value)) {
      const at = toShown(state, region.open);
      if (at === null) continue;
      const line = shown.slice(0, at).split("\n").length - 1;
      const closed = state.folds.some((f) => f.start === region.open + 1);
      if (!carets.has(line) || (closed && !carets.get(line)!.closed)) carets.set(line, { region, closed });
    }
  }

  const toggle = (region: FoldRegion, closed: boolean) => {
    past.current.clear();
    const folds = closed ? state.folds.filter((f) => f.start !== region.open + 1) : [...state.folds, foldOf(region)];
    // Il cursore resta sulla parentesi del nodo.
    caret.current = toShown({ value, folds }, region.open)! + 1;
    setStored({ value, folds });
  };

  return (
    <div className={"code-overlay" + (foldable ? " code-foldable" : "")}>
      <pre aria-hidden="true"><code ref={code} dangerouslySetInnerHTML={{ __html: highlightCode(shown, lang) + "\n" }} /></pre>
      <textarea ref={input} className={`mono code-editor ${className}`} rows={rows} wrap="off" spellCheck={false} aria-invalid={invalid}
        placeholder={placeholder} value={shown} onScroll={sync} onBlur={onBlur} onCopy={copy} onCut={copy}
        onChange={(e) => change(e.target.value, e.target.selectionEnd)} />
      {foldable && (
        <div className="code-gutter">
          <div ref={gutter}>
            {[...carets].map(([line, { region, closed }]) => {
              const label = closed ? t.editor.unfold(line + 1) : t.editor.fold(line + 1);
              return (
                <button key={line} type="button" className="code-caret" style={{ top: `calc(8px + ${line * 1.5}em)` }}
                  title={label} aria-label={label} aria-expanded={!closed}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => toggle(region, closed)}>
                  {closed ? "▸" : "▾"}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
