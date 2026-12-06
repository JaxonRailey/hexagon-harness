import { describe, expect, it, vi } from "vitest";

const disk = new Map<string, string>();
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    read: async (_r: string, p: string) => disk.get(p) ?? null,
    write: async (_r: string, p: string, t: string) => void disk.set(p, t),
    list: async () => [{ path: "src", isDir: true }, { path: "src/a.ts", isDir: false, size: 0 }, { path: "vuota", isDir: true }],
  }),
}));

const { mcp, toolFunctionNames } = await import("./mcp");
const { catalog, cleanOutput, clip, compactJson, ResultStore, slimSchema } = await import("./saving");
const { formatResult } = await import("./commands");
const { Toolbox } = await import("./tools");


describe("output", () => {
  it("toglie colori, avanzamenti e ripetizioni, mai gli errori", () => {
    expect(cleanOutput("\x1b[31mERRORE\x1b[0m riga 3")).toBe("ERRORE riga 3");
    expect(cleanOutput("10%\r50%\r100%\r\nfatto")).toBe("100%\nfatto");
    expect(cleanOutput("a\na\na\na\nb\nb")).toBe("a\n[riga ripetuta 4 volte]\nb\nb");
  });

  it("un output lungo tiene inizio e fine, anche se il comando è riuscito", () => {
    expect(clip("a".repeat(50) + "FINE", 20)).toMatch(/^aaaaa\n\[… 34 caratteri omessi.*\]\na+FINE$/);
    const output = Array.from({ length: 4000 }, (_, i) => `riga ${i}`).join("\n");
    const ok = formatResult({ output, code: 0, timedOut: false, aborted: false }, 1);
    const ko = formatResult({ output, code: 1, timedOut: false, aborted: false }, 1);
    expect(ok.length).toBe(ko.length);
    expect(ok).toContain("riga 0\n");
    for (const t of [ok, ko]) expect(t).toContain("riga 3999");
  });

  it("gli elenchi ricorsivi non ripetono le cartelle già visibili", async () => {
    const tb = new Toolbox({ workspace: "C:/p", skills: [], mcpServers: [], knowledge: [], confirm: async () => true });
    expect((await tb.run("list_files", '{"recursive":true}')).output).toBe("src/a.ts (0 B)\nvuota/");
  });
});

describe("schemi e JSON", () => {
  it("toglie solo ciò che non cambia il significato", () => {
    const schema = {
      $schema: "x", title: "T", type: "object", required: ["title"], additionalProperties: false,
      properties: { title: { title: "Titolo", type: "string", enum: ["a"], default: { title: "resta" } } },
    };
    expect(slimSchema(schema)).toEqual({
      type: "object", required: ["title"], additionalProperties: false,
      properties: { title: { type: "string", enum: ["a"], default: { title: "resta" } } },
    });
  });

  it("compatta il JSON senza alterare i numeri grandi", () => {
    expect(compactJson('{\n  "a": [1, 2]\n}')).toBe('{"a":[1,2]}');
    const id = '{\n  "id": 12345678901234567890\n}';
    expect(compactJson(id)).toBe(id);
    expect(compactJson('{\n  "n": 1e400\n}')).toContain("1e400");
    expect(compactJson("testo\n normale")).toBe("testo\n normale");
  });
});

describe("risultati MCP lunghi", () => {
  it("il resto si può leggere, per testo o per posizione", () => {
    const store = new ResultStore();
    const text = "a".repeat(9000) + "AGO nel pagliaio" + "b".repeat(9000);
    expect(store.keep("corto", 100)).toBe("corto");
    const first = store.keep(text, 8000);
    const id = Number(first.match(/con id (\d+)/)![1]);
    // Un id di un altro turno non trova nulla, invece di leggere il risultato sbagliato.
    const later = new ResultStore();
    later.keep("z".repeat(9000), 8000);
    expect(() => later.read(id, "", 0, 100)).toThrow("non più disponibile");
    expect(store.read(id, "ago nel", 0, 8000)).toContain("AGO nel pagliaio");
    let all = first.slice(0, 8000);
    for (let at = 8000; at < text.length; at += 8000) all += store.read(id, "", at, 8000).replace(/\n\n\[… fino.*$/, "");
    expect(all).toBe(text);
    expect(store.read(id, "manca", 0, 100)).toBe("Nessun risultato.");
    expect(() => store.read(9, "", 0, 100)).toThrow("non più disponibile");
  });
});

describe("strumenti MCP a richiesta", () => {
  const server = (n: number) => ({
    name: "s", status: "ready", stderr: [],
    tools: Array.from({ length: n }, (_, i) => ({
      name: `t${i}`, description: `Strumento ${i}. ` + "d".repeat(300),
      inputSchema: { type: "object", properties: { x: { type: "string", description: "p".repeat(200) } } },
    })),
  });
  const box = (n: number, confirm: () => Promise<boolean>) => {
    vi.spyOn(mcp, "ready").mockReturnValue([server(n)] as never);
    return new Toolbox({ skills: [], mcpServers: ["s"], knowledge: [], confirm });
  };

  it.each([["pochi", 0], ["molti, a richiesta", 60]])("nomi in conflitto (%s): ognuno chiama il suo strumento", async (_, extra) => {
    const fake = (name: string, tools: string[]) => ({ ...server(0), name, tools: [...tools.map((t) => ({ name: t, inputSchema: { type: "object" } })), ...server(extra).tools] });
    vi.spyOn(mcp, "ready").mockReturnValue([fake("a", ["b__c", "read.file", "read_file", "read_file"]), fake("a__b", ["c"])] as never);
    const call = vi.spyOn(mcp, "call").mockClear().mockResolvedValue({ text: "fatto", isError: false });
    const asked: unknown[] = [];
    const tb = new Toolbox({ skills: [], mcpServers: ["a", "a__b"], knowledge: [], confirm: async (r) => (asked.push(r), true) });
    const wanted = [["a", "b__c"], ["a", "read.file"], ["a", "read_file"], ["a__b", "c"]];
    const names = toolFunctionNames(wanted.map(([s, t]) => ({ server: s, tool: t })));
    for (const [i, [s, t]] of wanted.entries()) {
      const res = extra ? await tb.run("call_tool", JSON.stringify({ name: names[i] })) : await tb.run(names[i], "{}");
      expect(res.output).toBe("fatto");
      expect(call).toHaveBeenLastCalledWith(s, t, {});
      expect(asked.at(-1)).toMatchObject({ server: s, tool: t });
    }
    expect(tb.names().includes("call_tool")).toBe(!!extra);
    // Lo strumento ripetuto compare una volta sola.
    if (!extra) expect(tb.names()).toEqual([...names, "read_result"]);
  });

  it("pochi strumenti: si mandano come prima", () => {
    expect(box(3, async () => true).names()).toEqual(["mcp__s__t0", "mcp__s__t1", "mcp__s__t2", "read_result"]);
  });

  it("molti: solo il catalogo, e la chiamata chiede sempre conferma", async () => {
    const asked: unknown[] = [];
    const confirm = vi.fn(async (r?: unknown) => (asked.push(r), asked.length > 1));
    const tb = box(60, confirm);
    expect(tb.names()).toEqual(["find_tools", "call_tool", "read_result"]);
    expect(JSON.stringify(tb.specs()).length).toBeLessThan(8_000);
    expect((await tb.run("find_tools", '{"names":["mcp__s__t7"]}')).output).toContain('"parameters"');
    expect((await tb.run("find_tools", '{"names":["inventato"]}')).error).toBe(true);

    const call = vi.spyOn(mcp, "call").mockResolvedValue({ text: "fatto", isError: false });
    const args = JSON.stringify({ name: "mcp__s__t7", args: { x: "1" } });
    expect((await tb.run("call_tool", args)).output).toContain("rifiutato");
    expect(call).not.toHaveBeenCalled();
    expect((await tb.run("call_tool", args)).output).toBe("fatto");
    expect(asked[0]).toEqual({ kind: "mcp", server: "s", tool: "t7", args: { x: "1" } });
    expect(call).toHaveBeenCalledWith("s", "t7", { x: "1" });
    expect((await tb.run("call_tool", '{"name":"read_file","args":{}}')).error).toBe(true);
    vi.restoreAllMocks();
  });

  it("il catalogo è breve", () => {
    expect(catalog([{ type: "function", function: { name: "n", description: "[MCP s] " + "d".repeat(300), parameters: {} } }])).toBe(`n: ${"d".repeat(70)}`);
  });
});
