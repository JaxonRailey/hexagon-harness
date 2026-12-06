import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../types";

vi.mock("./backend", () => ({
  backend: async () => ({ desktop: true, readBytes: async () => new Uint8Array([1, 2, 3]) }),
}));

// Modello finto: registra le richieste; può rifiutare chi manda immagini.
const requests: { role: string; content: unknown }[][] = [];
let rejectImages = false;
vi.mock("./llm", async (orig) => {
  const real = await orig<typeof import("./llm")>();
  return {
    ...real,
    async *streamChat(_p: unknown, body: { messages: { role: string; content: unknown }[] }) {
      requests.push(body.messages);
      if (rejectImages && JSON.stringify(body.messages).includes("image_url")) throw new real.ProviderError("Errore 400", 400);
      yield { content: "Fatto." };
    },
  };
});

const { estimateRequest, fitRequest, KEEP_TOOL_RESULTS, MAX_TOOL_IMAGES, runTurn } = await import("./agent");
const { resultText } = await import("./mcp");
type Api = import("./llm").ApiMessage;

const big = "x".repeat(4000);
const call = (id: string, args = "{}"): Api => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "write_file", arguments: args } }] });
const result = (id: string): Api => ({ role: "tool", tool_call_id: id, content: big });
function history(n: number): Api[] {
  const out: Api[] = [{ role: "system", content: "S" }, { role: "user", content: big }];
  for (let i = 0; i < n; i++) out.push(call(`c${i}`, JSON.stringify({ path: `f${i}.txt`, content: big })), result(`c${i}`));
  return out;
}

beforeEach(() => {
  requests.length = 0;
  rejectImages = false;
});

describe("contesto durante il turno", () => {
  it("non tocca una richiesta che entra nel limite", () => {
    const request = history(3);
    expect(fitRequest(request, 1_000_000)).toEqual({ request, trimmed: 0, masked: new Set() });
  });

  it("accorcia dai più vecchi, lasciando interi utente e ultimi risultati", () => {
    const request = history(12);
    const before = estimateRequest(request);
    const fitted = fitRequest(request, 0);
    expect(fitted.trimmed).toBeGreaterThan(0);
    expect(estimateRequest(fitted.request)).toBeLessThan(before);
    expect(fitted.request[1]).toEqual(request[1]);
    const tools = fitted.request.filter((m) => m.role === "tool");
    expect(tools.slice(-KEEP_TOOL_RESULTS).every((m) => m.content === big)).toBe(true);
    expect(tools[0].content).toContain("accorciato per spazio");
  });

  it("si ferma appena la richiesta rientra", () => {
    const request = history(12);
    const fitted = fitRequest(request, estimateRequest(request) - 100);
    expect(fitted.trimmed).toBe(1);
  });

  it("gli argomenti restano JSON valido e tengono il percorso", () => {
    const first = fitRequest(history(12), 0).request[2] as Extract<Api, { role: "assistant" }>;
    const args = JSON.parse(first.tool_calls![0].function.arguments);
    expect(args.path).toBe("f0.txt");
    expect(args.content.length).toBeLessThan(big.length);
  });

  it("segnala in chat cosa ha accorciato, senza cambiare i messaggi", async () => {
    const messages: ChatMessage[] = [{ id: "u", role: "user", content: "ciao", createdAt: 0 }];
    for (let i = 0; i < 10; i++) {
      messages.push(
        { id: `a${i}`, role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }], createdAt: 0 },
        { id: `t${i}`, role: "tool", toolCallId: `c${i}`, toolName: "read_file", content: big, createdAt: 0 },
      );
    }
    const out = await turn(messages, { contextWindow: 1000 });
    expect(out.at(-1)?.trimmed).toBeGreaterThan(0);
    expect(out[2].content).toBe(big);
  });
});

function turn(history: ChatMessage[], extra: { contextWindow?: number } = {}) {
  return runTurn({
    provider: { id: "p", name: "p", baseUrl: "http://x", apiKey: "" }, model: "m", system: "S", history,
    toolbox: { specs: () => [] } as never, sources: [], signal: new AbortController().signal, onUpdate() {}, ...extra,
  });
}

function shots(n: number): ChatMessage[] {
  const out: ChatMessage[] = [{ id: "u", role: "user", content: "ciao", createdAt: 0 }];
  for (let i = 0; i < n; i++) {
    out.push(
      { id: `a${i}`, role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "mcp__b__shot", arguments: "{}" }], createdAt: 0 },
      { id: `t${i}`, role: "tool", toolCallId: `c${i}`, content: "[immagine image/png]", images: [{ file: `images/c/${i}.png`, name: "s", mime: "image/png" }], createdAt: 0 },
    );
  }
  return out;
}

describe("immagini degli strumenti", () => {
  it("estrae le immagini dal risultato MCP", () => {
    const res = resultText({ content: [{ type: "text", text: "ok" }, { type: "image", data: "QUJD", mimeType: "image/png" }] });
    expect(res.images).toEqual([{ mime: "image/png", data: "QUJD" }]);
    expect(res.text).toContain("ok");
  });

  it("manda al modello solo le ultime", async () => {
    await turn(shots(MAX_TOOL_IMAGES + 3));
    expect(JSON.stringify(requests[0]).match(/image_url"/g)).toHaveLength(MAX_TOOL_IMAGES * 2);
  });

  it("se il modello rifiuta le immagini prosegue senza", async () => {
    rejectImages = true;
    const out = await turn(shots(1));
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).not.toContain("image_url");
    expect(out.at(-1)).toMatchObject({ content: "Fatto." });
    expect(out.at(-1)?.error).toBeUndefined();
  });
});
