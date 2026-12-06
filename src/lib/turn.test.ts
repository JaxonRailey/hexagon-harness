import { describe, expect, it } from "vitest";
import type { Chat, ChatMessage } from "../types";
import { laterTurns, rewindEffects, truncateAt } from "./rewind";
import { formatDuration, hasWork, turnSummary } from "./turn";

const msg = (id: string, role: ChatMessage["role"], extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, content: "", createdAt: 1000, ...extra });

/** Due turni: il primo scrive un file, lancia un comando e salva un ricordo; il secondo è una risposta semplice. */
function sample(): Chat {
  return {
    id: "c1", title: "Prova", createdAt: 0, updatedAt: 0,
    messages: [
      msg("u1", "user", { content: "fai", createdAt: 1000 }),
      msg("a1", "assistant", { toolCalls: [
        { id: "t1", name: "write_file", arguments: "{}" },
        { id: "t2", name: "run_command", arguments: JSON.stringify({ command: "npm test" }) },
        { id: "t3", name: "read_file", arguments: "{}" },
        { id: "t4", name: "read_file", arguments: "{}" },
        { id: "t5", name: "remember", arguments: "{}" },
      ] }),
      msg("r1", "tool", { toolCallId: "t1" }),
      msg("r2", "tool", { toolCallId: "t2", error: "exit 1" }),
      msg("r3", "tool", { toolCallId: "t3" }),
      msg("r4", "tool", { toolCallId: "t4", error: "non trovato" }),
      msg("r5", "tool", { toolCallId: "t5" }),
      msg("a2", "assistant", { content: "fatto", usage: { input: 900, output: 100 }, endedAt: 46_000 }),
      msg("u2", "user", { content: "grazie", createdAt: 50_000 }),
      msg("a3", "assistant", { content: "prego", endedAt: 52_000 }),
    ],
    changes: [
      { turnId: "u1", root: "/p", path: "a.ts", before: null, after: "x", at: 1 },
      { turnId: "u1", root: "/p", path: "a.ts", before: "x", after: "y", at: 2 },
    ],
    memoryChanges: [{ turnId: "u1", scope: "global", action: "add", text: "ricordo", before: null, after: "- ricordo", at: 3 }],
    snapshots: [{ id: "s1", turnId: "u1", root: "/p", at: 2, command: "npm test", files: 3, complete: true }],
    summary: { text: "riassunto", upToId: "a1", at: 4 },
  };
}

describe("riepilogo del turno", () => {
  it("conta file, comandi, strumenti e memoria", () => {
    const s = turnSummary(sample(), "u1");
    expect(s.files).toEqual([{ path: "a.ts", created: true }]);
    expect(s.commands).toEqual([{ command: "npm test", error: true }]);
    expect(s.tools).toEqual([{ name: "read_file", count: 2, errors: 1 }, { name: "write_file", count: 1, errors: 0 }]);
    expect(s.memory).toBe(1);
    expect(s.usage).toEqual({ input: 900, output: 100 });
    expect(s.duration).toBe(45_000);
    expect(hasWork(s)).toBe(true);
  });

  it("una risposta semplice non ha riepilogo", () => {
    const s = turnSummary(sample(), "u2");
    expect(hasWork(s)).toBe(false);
    expect(s.duration).toBe(2000);
  });

  it("i ricordi annullati non contano e senza endedAt non c'è durata", () => {
    const chat = sample();
    chat.memoryChanges = chat.memoryChanges!.map((c) => ({ ...c, undone: true }));
    chat.messages = chat.messages.map((m) => ({ ...m, endedAt: undefined }));
    const s = turnSummary(chat, "u1");
    expect(s.memory).toBe(0);
    expect(s.duration).toBeUndefined();
  });

  it("formatta la durata", () => {
    expect(formatDuration(400)).toBe("1 s");
    expect(formatDuration(45_000)).toBe("45 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
    expect(formatDuration(120_000)).toBe("2 min");
    expect(formatDuration(3_780_000)).toBe("1 h 3 min");
  });
});

describe("modifica e rigenera", () => {
  it("conta gli effetti dei turni da togliere", () => {
    const chat = sample();
    expect(rewindEffects(chat, "u1")).toEqual({ files: 1, commands: true, memory: 1 });
    expect(rewindEffects(chat, "u2")).toEqual({ files: 0, commands: false, memory: 0 });
    expect(laterTurns(chat, "u1")).toBe(1);
    expect(laterTurns(chat, "u2")).toBe(0);
  });

  it("toglie il turno e i successivi con le loro modifiche", () => {
    const cut = truncateAt(sample(), "u1");
    expect(cut.messages).toEqual([]);
    expect(cut.changes).toEqual([]);
    expect(cut.memoryChanges).toEqual([]);
    expect(cut.snapshots).toEqual([]);
    expect(cut.summary).toBeUndefined();
  });

  it("dall'ultimo turno tiene tutto ciò che viene prima", () => {
    const chat = sample();
    const cut = truncateAt(chat, "u2");
    expect(cut.messages.map((m) => m.id)).toEqual(chat.messages.slice(0, 8).map((m) => m.id));
    expect(cut.changes).toHaveLength(2);
    expect(cut.snapshots).toHaveLength(1);
    expect(cut.summary?.upToId).toBe("a1");
  });
});
