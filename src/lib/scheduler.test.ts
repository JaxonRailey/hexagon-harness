import { describe, expect, it } from "vitest";
import type { ScheduledTask } from "../types";
import { initialRun, isDue, nextRunAfter, occurrence, taskConfirm } from "./scheduler";

const at = (y: number, mo: number, d: number, h = 9, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const task = (t: Partial<ScheduledTask>): ScheduledTask => ({
  id: "t", name: "Prova", prompt: "Ciao", startAt: at(2026, 10, 16), repeat: "days", every: 1,
  mcpServers: [], skills: [], enabled: true, chatId: "c", createdAt: 0, updatedAt: 0, ...t,
});

describe("attività pianificate", () => {
  it("prima della data di inizio la prossima esecuzione è l'inizio", () => {
    expect(nextRunAfter(task({}), at(2026, 10, 15))).toBe(at(2026, 10, 16));
  });

  it("le ripetizioni giornaliere restano alla stessa ora", () => {
    const t = task({ every: 2 });
    expect(nextRunAfter(t, at(2026, 10, 16, 9, 0))).toBe(at(2026, 10, 18));
    expect(nextRunAfter(t, at(2026, 10, 19, 12))).toBe(at(2026, 10, 20));
    // Il cambio dall'ora legale (25 ottobre 2026) non sposta l'orario delle 9:00.
    expect(new Date(nextRunAfter(t, at(2026, 10, 25, 10))!).getHours()).toBe(9);
  });

  it("minuti, ore e settimane", () => {
    expect(nextRunAfter(task({ repeat: "minutes", every: 15 }), at(2026, 10, 16, 9, 20))).toBe(at(2026, 10, 16, 9, 30));
    expect(nextRunAfter(task({ repeat: "hours", every: 6 }), at(2026, 10, 16, 15))).toBe(at(2026, 10, 16, 21));
    expect(nextRunAfter(task({ repeat: "weeks" }), at(2026, 10, 20))).toBe(at(2026, 10, 23));
    expect(occurrence(task({ repeat: "weeks", every: 2 }), 1)).toBe(at(2026, 10, 30));
  });

  it("dopo molte ripetizioni salta direttamente alla prossima futura", () => {
    const t = task({ repeat: "minutes", every: 1 });
    const now = at(2026, 11, 20, 9, 30) + 20_000;
    expect(nextRunAfter(t, now)).toBe(at(2026, 11, 20, 9, 31));
  });

  it("le attività singole non si ripetono", () => {
    const t = task({ repeat: "none" });
    expect(nextRunAfter(t, at(2026, 10, 17))).toBeUndefined();
    // Salvata con una data passata: parte subito.
    expect(initialRun(t, at(2026, 10, 17))).toBe(at(2026, 10, 16));
    // Ripetuta con inizio passato: la prossima data futura.
    expect(initialRun(task({}), at(2026, 10, 17, 10))).toBe(at(2026, 10, 18));
  });

  it("non esegue nulla dopo la data di fine", () => {
    const t = task({ endAt: at(2026, 10, 18, 12) });
    expect(nextRunAfter(t, at(2026, 10, 16, 10))).toBe(at(2026, 10, 17));
    expect(nextRunAfter(t, at(2026, 10, 17, 10))).toBe(at(2026, 10, 18));
    expect(nextRunAfter(t, at(2026, 10, 18, 10))).toBeUndefined();
    // Fine esattamente su un'esecuzione: quella esecuzione avviene ancora.
    expect(nextRunAfter(task({ endAt: at(2026, 10, 18) }), at(2026, 10, 17, 10))).toBe(at(2026, 10, 18));
    // Salvata dopo la data di fine: nessuna esecuzione.
    expect(initialRun(t, at(2026, 10, 19))).toBeUndefined();
    // Data di fine anticipata senza ricalcolo: l'esecuzione rimasta non parte.
    expect(isDue(task({ endAt: at(2026, 10, 16, 8), nextRunAt: at(2026, 10, 16, 9) }), at(2026, 10, 16, 10))).toBe(false);
  });

  it("decide quando un'attività va eseguita", () => {
    const now = at(2026, 10, 16, 10);
    expect(isDue(task({ nextRunAt: now - 1 }), now)).toBe(true);
    expect(isDue(task({ nextRunAt: now + 1 }), now)).toBe(false);
    expect(isDue(task({ nextRunAt: now - 1, enabled: false }), now)).toBe(false);
    expect(isDue(task({ nextRunAt: undefined }), now)).toBe(false);
  });

  it("approva da sola solo gli strumenti MCP scelti nell'attività", async () => {
    const confirm = taskConfirm(task({ mcpServers: ["meteo"] }));
    expect(await confirm({ kind: "mcp", server: "meteo", tool: "previsioni", args: {} })).toBe(true);
    expect(await confirm({ kind: "mcp", server: "altro", tool: "x", args: {} })).toBe(false);
    expect(await confirm({ kind: "write", path: "a", before: null, after: "b" })).toBe(false);
    expect(await confirm({ kind: "command", command: "rm -rf", cwd: "." })).toBe(false);
  });
});
