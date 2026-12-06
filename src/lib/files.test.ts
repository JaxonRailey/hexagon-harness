import { beforeEach, describe, expect, it, vi } from "vitest";

// Cartella di lavoro finta in memoria.
const disk = new Map<string, string>();
let hits: { path: string; line: number; text: string }[] = [];
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    read: async (_root: string, path: string) => disk.get(path) ?? null,
    write: async (_root: string, path: string, text: string) => void disk.set(path, text),
    search: async (_root: string, _q: string, limit: number) => hits.slice(0, limit),
  }),
}));

// Modello finto: un elenco di passaggi, uno per richiesta.
type Step = { content?: string; call?: { name: string; args: object } };
let steps: Step[] = [];
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat() {
    const s = steps.shift() ?? { content: "Fine." };
    yield s.call ? { toolCalls: [{ index: 0, id: `c${steps.length}`, name: s.call.name, arguments: JSON.stringify(s.call.args) }] } : { content: s.content };
  },
}));

const { runTurn } = await import("./agent");
const { StallDetector } = await import("./stall");
const { applyEdit, readRange, Toolbox } = await import("./tools");

const asked: string[] = [];
const ctx = {
  workspace: "C:/p", skills: [], mcpServers: [], knowledge: [],
  confirm: async (r: { kind: string }) => {
    asked.push(r.kind);
    return true;
  },
};
const run = (tb: InstanceType<typeof Toolbox>, name: string, args: object) => tb.run(name, JSON.stringify(args));

beforeEach(() => {
  disk.clear();
  hits = [];
  steps = [];
  asked.length = 0;
});

describe("riscrittura dei file", () => {
  it("rifiuta un file esistente non letto, senza disturbare l'utente", async () => {
    disk.set("a.ts", "originale");
    const res = await run(new Toolbox(ctx), "write_file", { path: "a.ts", content: "x" });
    expect(res.error).toBe(true);
    expect(res.output).toContain("read_file");
    expect(disk.get("a.ts")).toBe("originale");
    expect(asked).toEqual([]);
  });

  it("dopo la lettura si può riscrivere, anche con il percorso scritto in un altro modo", async () => {
    disk.set("src/a.ts", "originale");
    disk.set("./src/a.ts", "originale");
    const tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "./src/a.ts" });
    expect((await run(tb, "write_file", { path: "src/a.ts", content: "x" })).error).toBe(false);
    // Già scritto in questo turno: il contenuto si conosce.
    expect((await run(tb, "write_file", { path: "src/a.ts", content: "y" })).error).toBe(false);
  });

  it("file nuovi, vuoti e allegati al messaggio non chiedono la lettura", async () => {
    disk.set("vuoto.txt", "");
    disk.set("allegato.txt", "testo");
    const tb = new Toolbox({ ...ctx, knownFiles: [{ path: "allegato.txt", content: "testo" }] });
    for (const path of ["nuovo.txt", "vuoto.txt", "allegato.txt"]) expect((await run(tb, "write_file", { path, content: "x" })).error).toBe(false);
  });

  it("si accorge se il file è cambiato dopo la lettura", async () => {
    disk.set("a.ts", "uno");
    const tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "a.ts" });
    disk.set("a.ts", "modificato a mano");
    expect((await run(tb, "write_file", { path: "a.ts", content: "x" })).output).toContain("è cambiato");
  });

  it("una lettura parziale o un edit_file non bastano per riscrivere tutto", async () => {
    disk.set("a.ts", "uno\ndue\ntre");
    const tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "a.ts", max_lines: 1 });
    expect((await run(tb, "edit_file", { path: "a.ts", old_text: "uno", new_text: "1" })).error).toBe(false);
    expect((await run(tb, "write_file", { path: "a.ts", content: "x" })).error).toBe(true);
  });
});

describe("MEMORY.md con «Chiedi prima»", () => {
  const flags = async (memoryConfirm: boolean | undefined, name: string, path: string) => {
    disk.clear();
    const seen: unknown[] = [];
    const tb = new Toolbox({ ...ctx, memoryConfirm, confirm: async (r) => (seen.push(r.kind === "write" && r.memory === true), false) });
    disk.set(path, "- uno");
    await run(tb, "read_file", { path });
    await run(tb, name, name === "write_file" ? { path, content: "x" } : { path, old_text: "uno", new_text: "due" });
    // Rifiutata: il file resta com'era.
    expect(disk.get(path)).toBe("- uno");
    return seen;
  };

  it.each(["MEMORY.md", ".\\memory.md", "sub/../MEMORY.md", "MEMORY.md.", " docs/Memory.md "])("segnala %s", async (path) => {
    expect(await flags(true, "write_file", path)).toEqual([true]);
    expect(await flags(true, "edit_file", path)).toEqual([true]);
  });

  it("non segnala gli altri file, né a opzione spenta", async () => {
    for (const path of ["MEMORY.md.bak", "MEMORY.md/../a.ts", "memoria.md"]) expect(await flags(true, "write_file", path)).toEqual([false]);
    expect(await flags(undefined, "write_file", "MEMORY.md")).toEqual([false]);
  });
});

describe("file letti a pezzi", () => {
  const long = Array.from({ length: 1000 }, (_, i) => `riga ${i + 1} ${"x".repeat(50)}`).join("\n");
  const tryWrite = async (tb: InstanceType<typeof Toolbox>) => (await run(tb, "write_file", { path: "a.ts", content: "x" })).error;

  it("letto tutto a pezzi si può riscrivere, anche oltre il limite di una lettura", async () => {
    disk.set("a.ts", long);
    const tb = new Toolbox(ctx);
    for (let from = 1; ; ) {
      expect(await tryWrite(tb)).toBe(true);
      const next = (await run(tb, "read_file", { path: "a.ts", start_line: from })).output.match(/usa start_line (\d+)\]$/);
      if (!next) break;
      from = Number(next[1]);
    }
    expect(await tryWrite(tb)).toBe(false);
  });

  it("pezzi di versioni diverse o dimenticati non bastano", async () => {
    disk.set("a.ts", "uno\ndue");
    let tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "a.ts", max_lines: 1 });
    disk.set("a.ts", "UNO\ndue");
    await run(tb, "read_file", { path: "a.ts", start_line: 2 });
    expect(await tryWrite(tb)).toBe(true);
    tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "a.ts", max_lines: 1 });
    tb.forget("a.ts");
    await run(tb, "read_file", { path: "a.ts", start_line: 2 });
    expect(await tryWrite(tb)).toBe(true);
  });

  it("una riga troncata non conta come letta", async () => {
    disk.set("a.ts", "x".repeat(40_000));
    const tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "a.ts" });
    expect(await tryWrite(tb)).toBe(true);
  });
});

describe("a capo di Windows", () => {
  it("edit_file trova il testo e conserva i CRLF", () => {
    expect(applyEdit("a\r\nb\r\nc", "a\nb", "x\ny")).toBe("x\r\ny\r\nc");
    // A capo misti: non si tocca nulla oltre al testo indicato.
    expect(applyEdit("a\r\nb\nc", "b\nc", "z")).toBe("a\r\nz");
  });

  it("write_file conserva i CRLF del file", async () => {
    disk.set("a.txt", "a\r\nb\r\n");
    const tb = new Toolbox(ctx);
    await run(tb, "read_file", { path: "a.txt" });
    await run(tb, "write_file", { path: "a.txt", content: "a\nc\n" });
    expect(disk.get("a.txt")).toBe("a\r\nc\r\n");
  });

  it("con più corrispondenze dice a quali righe", () => {
    expect(() => applyEdit("x\ny\nx", "x", "z")).toThrow("righe 1, 3");
  });
});

describe("lettura e ricerca", () => {
  it("un file lungo si legge tutto a pezzi", () => {
    const text = Array.from({ length: 2000 }, (_, i) => `riga ${i + 1} ${"x".repeat(40)}`).join("\n");
    let from = 1;
    const pieces: string[] = [];
    for (let i = 0; i < 20; i++) {
      const out = readRange(text, from);
      const m = out.match(/\n\n\[… righe .* usa start_line (\d+)\]$/);
      pieces.push(m ? out.slice(0, m.index) : out);
      if (!m) break;
      from = Number(m[1]);
    }
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("\n")).toBe(text);
  });

  it("intervalli, righe enormi e righe inesistenti", () => {
    expect(readRange("a\nb\nc", 2, 1)).toBe("b\n\n[… righe 2-2 di 3: per continuare usa start_line 3]");
    expect(readRange("", 1)).toBe("");
    expect(readRange("x".repeat(30_000))).toHaveLength(30_000);
    expect(readRange("x".repeat(40_000))).toContain("10000 caratteri omessi");
    expect(() => readRange("a", 5)).toThrow("1 righe");
  });

  it("la ricerca si restringe e dice quando l'elenco è incompleto", async () => {
    hits = Array.from({ length: 150 }, (_, i) => ({ path: i % 2 ? `src/f${i}.ts` : `docs/f${i}.md`, line: 1, text: "ciao" }));
    const tb = new Toolbox(ctx);
    expect((await run(tb, "search_files", { query: "ciao" })).output).toContain("elenco incompleto");
    const only = (await run(tb, "search_files", { query: "ciao", path: "./src/", extension: "*.ts" })).output;
    expect(only.match(/^src\/f\d+\.ts:1: ciao$/gm)).toHaveLength(75);
    expect(only).not.toContain("docs/");
    expect((await run(tb, "search_files", { query: "ciao", path: "sr" })).output).toBe("Nessun risultato.");
  });
});

describe("stallo", () => {
  const fail = "Codice di uscita: 1\n\nerrore";

  it("avvisa alla terza chiamata identica con lo stesso esito", () => {
    const s = new StallDetector();
    const call = () => s.check("read_file", '{"path":"a"}', "testo", false);
    expect([call(), call()]).toEqual([undefined, undefined]);
    expect(call()).toContain("3 volte la stessa chiamata");
  });

  it("una modifica in mezzo o un esito diverso non sono uno stallo", () => {
    const s = new StallDetector();
    for (let i = 0; i < 5; i++) {
      expect(s.check("read_file", "{}", "testo", false)).toBeUndefined();
      expect(s.check("edit_file", `{"n":${i}}`, "File aggiornato: a", false)).toBeUndefined();
    }
    for (let i = 0; i < 5; i++) expect(s.check("run_command", "{}", `Codice di uscita: 0\n\n${i}`, false)).toBeUndefined();
  });

  it("lo stesso comando che fallisce anche dopo le correzioni", () => {
    const s = new StallDetector();
    let note: string | undefined;
    for (let i = 0; i < 3; i++) {
      s.check("edit_file", `{"n":${i}}`, "File aggiornato: a", false);
      note = s.check("run_command", "npm test", `${fail} ${i}`, false);
    }
    expect(note).toContain("fallito 3 volte");
    // Un successo azzera il conto.
    s.check("run_command", "npm test", "Codice di uscita: 0\n\nok", false);
    expect(s.check("run_command", "npm test", fail, false)).toBeUndefined();
  });

  it("tre errori di fila", () => {
    const s = new StallDetector();
    s.check("read_file", "1", "Errore: a", true);
    s.check("run_command", "2", "Comando interrotto dopo 5 s (timeout).", false);
    expect(s.check("edit_file", "3", "Errore: c", true)).toContain("3 operazioni di fila");
  });

  it("nel turno la nota arriva al modello nel risultato, senza messaggi in più", async () => {
    disk.set("a.txt", "ciao");
    steps = [1, 2, 3].map(() => ({ call: { name: "read_file", args: { path: "a.txt" } } }));
    const messages = await runTurn({
      provider: { id: "p", name: "p", baseUrl: "http://x", apiKey: "" }, model: "m", system: "S",
      history: [{ id: "u", role: "user", content: "leggi", createdAt: 0 }],
      toolbox: new Toolbox(ctx), sources: [], signal: new AbortController().signal, onUpdate() {},
    });
    const tools = messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools.slice(0, 2)).toEqual(["ciao", "ciao"]);
    expect(tools[2]).toContain("[Nota di Hexagon:");
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
  });
});
