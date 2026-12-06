import { describe, expect, it } from "vitest";
import { clampSidebar, moveTo, ordered, SIDEBAR_MAX, SIDEBAR_MIN } from "./layout";
import { parseMcpServers, validateConfig } from "./storage";

describe("configurazione MCP", () => {
  it("accetta un testo valido o vuoto", () => {
    expect(parseMcpServers('{"prova":{"command":"npx"}}')).toMatchObject({ servers: { prova: { command: "npx" } } });
    expect(parseMcpServers("  ")).toEqual({ servers: {} });
  });

  it("accetta un server HTTP senza command", () => {
    const text = '{"neo":{"url":"http://127.0.0.1:9200/mcp","transport":"streamable-http","headers":{"Authorization":"Bearer x"}}}';
    expect(parseMcpServers(text)).toEqual({
      servers: { neo: { url: "http://127.0.0.1:9200/mcp", transport: "streamable-http", headers: { Authorization: "Bearer x" } } },
    });
    expect(parseMcpServers('{"neo":{"url":"http://x/mcp","type":"http"}}')).toMatchObject({ servers: { neo: { transport: "http" } } });
  });

  it("rifiuta i server HTTP configurati male", () => {
    expect(parseMcpServers('{"a":{"url":"ftp://x"}}')).toHaveProperty("error", expect.stringContaining("http o https"));
    expect(parseMcpServers('{"a":{"url":"http://x","command":"npx"}}')).toHaveProperty("error", expect.stringContaining("non entrambi"));
    expect(parseMcpServers('{"a":{"url":"http://x","transport":"sse"}}')).toHaveProperty("error", expect.stringContaining("SSE"));
    expect(parseMcpServers('{"a":{"url":"http://x","headers":{"k":1}}}')).toHaveProperty("error", expect.stringContaining("headers"));
  });

  it("segnala JSON rotto e server non validi", () => {
    expect(parseMcpServers('{"prova":')).toHaveProperty("error", expect.stringContaining("JSON non valido"));
    expect(parseMcpServers("[]")).toHaveProperty("error", expect.stringContaining("mcpServers"));
    expect(parseMcpServers('{"prova":{}}')).toHaveProperty("error", expect.stringContaining("prova"));
  });
});

describe("disposizione dell'interfaccia", () => {
  it("tiene la larghezza dell'elenco fra minimo e massimo", () => {
    expect(clampSidebar(10)).toBe(SIDEBAR_MIN);
    expect(clampSidebar(9999)).toBe(SIDEBAR_MAX);
    expect(clampSidebar(300.4)).toBe(300);
  });

  it("applica l'ordine salvato e tiene conto di voci nuove o sparite", () => {
    expect(ordered(undefined, ["a", "b"])).toEqual(["a", "b"]);
    expect(ordered(["c", "x", "a", "a"], ["a", "b", "c"])).toEqual(["c", "a", "b"]);
  });

  it("sposta una voce in su e in giù", () => {
    expect(moveTo(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(moveTo(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(moveTo(["a", "b", "c"], "b", "b")).toEqual(["a", "b", "c"]);
  });

  it("controlla i valori in config.json", () => {
    expect(validateConfig({ sidebarWidth: 9999 }).config.sidebarWidth).toBe(SIDEBAR_MAX);
    expect(validateConfig({ railOrder: ["skills", "memory"] }).config.railOrder).toEqual(["skills", "memory"]);
    expect(validateConfig({ sidebarWidth: "largo" }).errors).toHaveLength(1);
    expect(validateConfig({ railOrder: [1] }).errors).toHaveLength(1);
  });
});
