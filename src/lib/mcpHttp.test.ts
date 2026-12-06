// @vitest-environment node
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
// @ts-expect-error script Node senza tipi
import { mockMcpHttp } from "../../scripts/mock-mcp-http.mjs";

const sent = vi.hoisted(() => [] as (RequestInit | undefined)[]);

vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    fetch: (url: string, init?: RequestInit) => {
      sent.push(init);
      return fetch(url, init);
    },
    onMcpEvent: async () => () => {},
  }),
}));

const { mcp } = await import("./mcp");

const mock = mockMcpHttp();
let base = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(mock.server.address() as { port: number }).port}`;
});

afterEach(async () => {
  await mcp.stopAll();
  mcp.setConfig({});
});

afterAll(() => {
  mock.server.closeAllConnections();
  mock.server.close();
});

const state = (name: string) => mcp.snapshot().find((s) => s.name === name)!;

describe("server MCP via HTTP", () => {
  for (const path of ["/mcp", "/sse"]) {
    it(`avvia il server e chiama gli strumenti (${path})`, async () => {
      mcp.setConfig({ prova: { url: base + path } });
      await mcp.start("prova");
      expect(state("prova")).toMatchObject({ status: "ready", tools: [{ name: "somma" }] });
      expect(await mcp.call("prova", "somma", { a: 2, b: 3 })).toEqual({ text: "5", isError: false });
    });
  }

  it("manda gli header della configurazione", async () => {
    mcp.setConfig({ prova: { url: `${base}/auth`, headers: { Authorization: "Bearer test" } } });
    await mcp.start("prova");
    expect(state("prova").status).toBe("ready");
  });

  it("chiede di non inviare Origin, che i server locali rifiutano", async () => {
    sent.length = 0;
    mcp.setConfig({ prova: { url: `${base}/mcp` } });
    await mcp.start("prova");
    expect(sent.length).toBeGreaterThan(0);
    for (const init of sent) expect(init?.headers).toMatchObject({ Origin: "" });
  });

  it("spiega l'accesso rifiutato", async () => {
    mcp.setConfig({ prova: { url: `${base}/auth` } });
    await expect(mcp.start("prova")).rejects.toThrow("401");
    expect(state("prova").status).toBe("error");
  });

  it("con il server spento non mostra l'indirizzo nell'errore", async () => {
    mcp.setConfig({ prova: { url: "http://127.0.0.1:1/mcp?token=segreto" } });
    await expect(mcp.start("prova")).rejects.toThrow("non raggiungibile");
    expect(state("prova").error).not.toContain("segreto");
  });

  it("se il server dimentica la sessione si ricollega e riprova", async () => {
    mcp.setConfig({ prova: { url: `${base}/mcp` } });
    await mcp.start("prova");
    mock.sessions.clear();
    expect(await mcp.call("prova", "somma", { a: 1, b: 1 })).toEqual({ text: "2", isError: false });
    expect(state("prova").status).toBe("ready");
  });

  it("fermarlo mentre parte non è un errore", async () => {
    mcp.setConfig({ prova: { url: `${base}/sse` } });
    let stopping: Promise<void> | undefined;
    const off = mcp.subscribe(() => {
      if (!stopping && state("prova").status === "starting") stopping = mcp.stop("prova");
    });
    await mcp.start("prova");
    await stopping;
    off();
    expect(stopping).toBeDefined();
    expect(state("prova")).toMatchObject({ status: "stopped", error: undefined });
  });

  it("chiude la sessione quando si ferma il server", async () => {
    mcp.setConfig({ prova: { url: `${base}/mcp` } });
    await mcp.start("prova");
    const open = [...mock.sessions][mock.sessions.size - 1];
    await mcp.stop("prova");
    await vi.waitFor(() => expect(mock.deleted).toContain(open));
    expect(state("prova").status).toBe("stopped");
  });
});
