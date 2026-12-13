import { describe, expect, it } from "vitest";
import type { ChatLoop, LoopTask } from "../types";
import { notesContext, recordNote, recordObservation } from "./loopNotes";
import { extendPlan } from "./loopPlan";

const task = (title: string): LoopTask => ({ title, criteria: ["Verifica"] });
const loop: ChatLoop = { skill: "demo", goal: "Prova", plan: [task("Uno"), task("Due")], turns: 2, limit: 3, status: "running" };
const note = { task: 1, decision: "Usare SQLite", reason: "Dati locali", attempt: "File JSON", result: "Scritture concorrenti", failed: true,
  issue: "Manca indice", files: ["db.ts", "db.ts"], next: "Aggiungere indice" };

describe("memoria operativa", () => {
  it("unisce e deduplica le note, aggiorna il prossimo passo e conserva la soluzione", () => {
    const initial = recordNote(loop, note);
    const again = recordNote(initial, note);
    const final = recordNote(again, { task: 1, resolved: note.issue, solution: "Migrazione", next: "Test" });
    expect(initial).toEqual(again);
    expect(initial.plan![0].notes!.issues).toEqual([{ problem: note.issue }]);
    expect(final.plan![0].notes).toEqual({
      files: ["db.ts"], decisions: [{ choice: note.decision, reason: note.reason }],
      attempts: [{ approach: note.attempt, result: note.result, failed: true }],
      issues: [{ problem: note.issue, solution: "Migrazione" }], next: "Test",
    });
    expect(loop.plan![0].notes).toBeUndefined();
  });

  it("impedisce di falsificare gli esiti e scarta interamente una modifica incoerente", () => {
    for (const patch of [{ checks: [] }, { review: { outcome: "verified" } }, { reason: "" },
      { task: 2 }, { next: "s".repeat(321) }, { failed: 1 }, { resolved: "inventato", solution: "ok" }]) {
      expect(() => recordNote(loop, { ...note, ...patch })).toThrow();
    }
    expect(() => recordNote({ ...loop, status: "paused" }, note)).toThrow();
    expect(loop.plan![0].notes).toBeUndefined();
  });

  it("mantiene un riepilogo limitato con priorità a prossimo passo e problemi aperti", () => {
    let updated = recordNote(loop, note);
    for (let i = 0; i < 30; i++) updated = recordNote(updated, { task: 1, decision: "scelta " + i, reason: "a".repeat(300) });
    const result = notesContext(updated.plan!, 600);
    expect(result.length).toBeLessThanOrEqual(600);
    expect(result).toContain(note.next);
    expect(result).toContain(note.issue);
    expect(updated.plan![0].notes!.decisions).toHaveLength(10);
    expect(notesContext(updated.plan!, 10)).toBe("");
  });

  it("dà precedenza alle dipendenze evitando di riproporre il prossimo passo dei compiti conclusi", () => {
    const done = (title: string): LoopTask => ({ ...task(title), review: { outcome: "verified", detail: "ok" },
      notes: { next: "obsoleto", decisions: [{ choice: title, reason: "r".repeat(200) }] } });
    const plan = [done("dipendenza"), done("secondario"), { ...task("Adesso"), dependsOn: [1] }];
    const result = notesContext(plan, 600);
    expect(result).toContain("dipendenza");
    expect(result).not.toContain("secondario");
    expect(result).not.toContain("obsoleto");
  });

  it("accetta solo dipendenze precedenti, anche nelle estensioni", () => {
    for (const dependsOn of [[1], [2], [0], [1, 1], ["1"]]) {
      expect(() => extendPlan([{ ...task("Nuovo"), dependsOn }])).toThrow();
    }
    expect(extendPlan([{ ...task("Terzo"), dependsOn: [1, 2] }], loop.plan)[2].dependsOn).toEqual([1, 2]);
    expect(() => extendPlan([{ ...task("Terzo"), dependsOn: [1, 1] }], loop.plan)).toThrow();
  });

  it("registra soltanto l'esito dei controlli, senza testo del comando o output", () => {
    const observed = recordObservation(loop, { call: { id: "c", name: "run_command", arguments: '{"command":"npm test -- segreto"}' },
      output: "segreto", commandStatus: "failed", error: false, tokens: 10 });
    expect(observed.plan![0].notes!.checks).toEqual([{ round: 2, status: "failed" }]);
    expect(JSON.stringify(observed)).not.toContain("segreto");
  });
});
