import { describe, expect, it } from "vitest";
import { applyFoldedEdit, foldOf, foldRegions, foldedText, refold, toFull, type FoldState } from "./fold";

const json = JSON.stringify({ uno: { command: "npx", args: ["a", "}{["] }, due: { url: "http://x" } }, null, 2);

function folded(...paths: string[]): FoldState {
  return { value: json, folds: foldRegions(json).filter((r) => paths.includes(r.path)).map(foldOf) };
}

/** Sostituisce `find` nel testo accorciato; `caret` è il cursore dopo la modifica, contato dall'inizio di `put`. */
function edit(state: FoldState, find: string, put: string, caret = put.length) {
  const text = foldedText(state);
  const at = text.indexOf(find);
  return applyFoldedEdit(state, text.slice(0, at) + put + text.slice(at + find.length), at + caret);
}

describe("nodi JSON richiudibili", () => {
  it("trova i nodi su più righe, ignorando le parentesi nelle stringhe", () => {
    expect(foldRegions(json).map((r) => r.path)).toEqual(["", '/"uno"', '/"uno"/"args"', '/"due"']);
    expect(foldRegions('{ "a": [] }')).toEqual([]);
    expect(foldRegions('{\n "a": "\\"{",\n "b": {\n')).toEqual([]);
    expect(foldRegions('{\n "a": {\n }\n').map((r) => r.path)).toEqual(['/"a"']);
  });

  it("accorcia il testo, anche con nodi annidati", () => {
    expect(foldedText(folded('/"uno"'))).toContain('"uno": {…},\n  "due": {\n');
    expect(foldedText(folded(""))).toBe("{…}");
    expect(foldedText(folded('/"uno"', '/"uno"/"args"'))).toBe(foldedText(folded('/"uno"')));
    const text = foldedText(folded('/"uno"'));
    expect(toFull(folded('/"uno"'), text.length)).toBe(json.length);
  });

  it("una modifica fuori dal nodo chiuso lascia intatto il contenuto nascosto", () => {
    const after = edit(folded('/"uno"'), "http://x", "http://y");
    expect(after.value).toBe(json.replace("http://x", "http://y"));
    expect(after.folds).toEqual(folded('/"uno"').folds);

    const before = edit(folded('/"due"'), '"uno"', '"primo"');
    expect(before.value).toBe(json.replace('"uno"', '"primo"'));
    expect(foldedText(before)).toContain('"due": {…}');
  });

  it("cancellare solo «…» riapre il nodo senza perdere nulla", () => {
    const after = edit(folded('/"uno"'), "…", "");
    expect(after.value).toBe(json);
    expect(after.folds).toEqual([]);
  });

  it("scrivere accanto a «…» o togliere una parentesi riapre il nodo e applica la modifica", () => {
    const typed = edit(folded('/"uno"'), "{…", "{ …", 2);
    expect(typed.value).toBe(json.replace('"uno": {', '"uno": { '));
    expect(typed.folds).toEqual([]);
    const bracket = edit(folded('/"uno"'), "…}", "…");
    expect(bracket.value).toBe(json.replace(/\n {2}\},/, "\n  ,"));
    expect(bracket.folds).toEqual([]);
  });

  it("cancellando tutto il nodo chiuso si toglie anche il contenuto", () => {
    const after = edit(folded('/"uno"'), '\n  "uno": {…},', "");
    expect(JSON.parse(after.value)).toEqual({ due: { url: "http://x" } });
    expect(after.folds).toEqual([]);
  });

  it("richiude gli stessi nodi quando il testo viene riscritto da fuori", () => {
    const next = json.replace('"command": "npx",', '"command": "npx",\n    "disabled": true,');
    const state = refold(folded('/"due"', '/"uno"/"args"'), next);
    expect(foldedText(state)).toContain('"args": […]');
    expect(foldedText(state)).toContain('"due": {…}');
    expect(state.value).toBe(next);
  });
});
