import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../types";

// Provider finto con un contesto piccolo: rifiuta le richieste troppo lunghe come llama.cpp.
let limit = Infinity;
let sizes: number[] = [];
let calls = 0;
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    fetch: async (_url: string, init: { body: string }) => {
      calls++;
      const size = Math.ceil(init.body.length / 4);
      sizes.push(size);
      if (size > limit) {
        const body = JSON.stringify({ error: { code: 400, message: `request (${size} tokens) exceeds the available context size (${limit} tokens), try increasing it`, type: "exceed_context_size_error" } });
        return new Response(body, { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "Fatto." } }] }), { headers: { "content-type": "application/json" } });
    },
  }),
}));

const { runTurn } = await import("./agent");
const { contextOverflow } = await import("./llm");

const big = (i: number) => `risultato ${i} ` + "x".repeat(8000);
function history(n: number): ChatMessage[] {
  const out: ChatMessage[] = [{ id: "u", role: "user", content: "fai", createdAt: 0 }];
  for (let i = 0; i < n; i++) {
    out.push({ id: `a${i}`, role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", arguments: `{"path":"f${i}"}` }], createdAt: 0 });
    out.push({ id: `t${i}`, role: "tool", toolCallId: `c${i}`, toolName: "read_file", content: big(i), createdAt: 0 });
  }
  return out;
}
const forgot: string[] = [];
const turn = (n: number, contextWindow?: number) =>
  runTurn({
    provider: { id: "p", name: "p", baseUrl: "http://x", apiKey: "" }, model: "m", system: "S", history: history(n), sources: [], contextWindow,
    toolbox: { specs: () => [], forget: (p: string) => forgot.push(p) } as never, signal: new AbortController().signal, onUpdate() {},
  });

beforeEach(() => {
  limit = Infinity;
  sizes = [];
  calls = 0;
  forgot.length = 0;
});

describe("contesto superato", () => {
  it("riconosce i messaggi dei provider", () => {
    expect(contextOverflow("request (2074 tokens) exceeds the available context size (2048 tokens), try increasing it")?.ratio).toBeCloseTo(2048 / 2074);
    expect(contextOverflow("This model's maximum context length is 8192 tokens. However, your messages resulted in 9,000 tokens.")?.ratio).toBeCloseTo(8192 / 9000);
    expect(contextOverflow("prompt is too long: 210000 tokens > 200000 maximum")?.ratio).toBeCloseTo(200000 / 210000);
    expect(contextOverflow('{"error":{"code":"context_length_exceeded"}}')).toEqual({});
    for (const other of ["Invalid temperature", "Errore 400: unknown parameter top_k", "Rate limit reached for requests", ""]) expect(contextOverflow(other)).toBeNull();
  });

  it("accorcia i risultati vecchi e riprova, invece di fermarsi", async () => {
    limit = 9000;
    const out = await turn(8);
    const reply = out.at(-1)!;
    expect(reply.error).toBeUndefined();
    expect(reply.content).toBe("Fatto.");
    expect(reply.trimmed).toBeGreaterThan(0);
    expect(sizes.at(-1)).toBeLessThanOrEqual(limit);
    expect(calls).toBeLessThanOrEqual(4);
    // I file accorciati vanno riletti prima di riscriverli.
    expect(forgot).toContain("f0");
    // La chat salvata resta completa.
    expect(out.filter((m) => m.role === "tool").every((m, i) => m.content === big(i))).toBe(true);
  });

  it("se non si può accorciare abbastanza si ferma e dice cosa fare", async () => {
    limit = 100;
    const reply = (await turn(8)).at(-1)!;
    expect(reply.error).toContain("aumenta il contesto");
    expect(reply.error).not.toContain("Temperatura");
    expect(calls).toBeLessThanOrEqual(4);
  });

  it("senza errori non tocca nulla", async () => {
    const reply = (await turn(8)).at(-1)!;
    expect(reply.trimmed).toBeUndefined();
    expect(calls).toBe(1);
    expect(forgot).toEqual([]);
  });
});
