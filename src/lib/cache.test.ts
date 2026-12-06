import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, Source } from "../types";

// Provider finto: registra i corpi inviati e risponde con i token della cache.
let bodies: Record<string, unknown>[] = [];
let reject = false;
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    fetch: async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (reject && body.cache_control) return new Response('{"error":{"message":"no"}}', { status: 400 });
      const usage = { prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 80 } };
      return new Response(JSON.stringify({ choices: [{ message: { content: "Fine." } }], usage }), { headers: { "content-type": "application/json" } });
    },
  }),
}));

const { runTurn } = await import("./agent");
const { wantsCacheControl } = await import("./llm");

const at = (baseUrl: string) => ({ id: "p", name: "p", baseUrl, apiKey: "" });
const OR = at("https://openrouter.ai/api/v1");
const source = (text: string): Source => ({ n: 1, docId: "d", docName: "doc.md", chunk: 0, text });
const user = (id: string, content: string): ChatMessage => ({ id, role: "user", content, createdAt: 0 });
const turn = (history: ChatMessage[], sources: Source[], provider = at("http://x"), model = "m") =>
  runTurn({ provider, model, system: "S", history, sources, toolbox: { specs: () => [] } as never, signal: new AbortController().signal, onUpdate() {} });
const sent = (i: number) => bodies[i].messages as { role: string; content: string }[];

beforeEach(() => {
  bodies = [];
  reject = false;
});

describe("cache del provider", () => {
  it("le fonti vanno nell'ultimo messaggio: system prompt e cronologia restano identici", async () => {
    const first = await turn([user("u1", "uno")], [source("TESTO A")]);
    const out = await turn([...first, user("u2", "due")], [source("TESTO B")]);
    expect(sent(0)[0]).toEqual({ role: "system", content: "S" });
    expect(sent(1)[0]).toEqual(sent(0)[0]);
    expect(sent(0).at(-1)!.content).toMatch(/^uno\n\n[\s\S]*TESTO A/);
    expect(sent(1).at(-1)!.content).toMatch(/^due\n\n[\s\S]*TESTO B/);
    expect(sent(1)[1].content).toBe("uno");
    // La chat salvata non cambia.
    expect(out.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["uno", "due"]);
    await turn([user("u", "senza")], []);
    expect(sent(2).at(-1)!.content).toBe("senza");
  });

  it("cache_control solo a Claude su OpenRouter", async () => {
    expect(wantsCacheControl(OR, "anthropic/claude-sonnet-5.5")).toBe(true);
    expect(wantsCacheControl(OR, "openai/gpt-5")).toBe(false);
    expect(wantsCacheControl(at("https://api.anthropic.com/v1"), "claude-sonnet-5-5")).toBe(false);
    expect(wantsCacheControl(at("https://openrouter.ai.example.com"), "anthropic/claude")).toBe(false);
    expect(wantsCacheControl(at("non un indirizzo"), "anthropic/claude")).toBe(false);
    await turn([user("u", "x")], [], OR, "anthropic/claude-sonnet-5.5");
    expect(bodies[0].cache_control).toEqual({ type: "ephemeral" });
    await turn([user("u", "x")], [], OR, "openai/gpt-5");
    expect(bodies[1]).not.toHaveProperty("cache_control");
  });

  it("se il campo viene rifiutato si riprova senza", async () => {
    reject = true;
    const out = await turn([user("u", "x")], [], OR, "anthropic/claude-sonnet-5.5");
    expect(bodies).toHaveLength(2);
    expect(out.at(-1)).toMatchObject({ content: "Fine." });
  });

  it("riporta i token letti dalla cache", async () => {
    expect((await turn([user("u", "x")], [])).at(-1)?.usage).toMatchObject({ input: 100, cached: 80 });
  });
});
