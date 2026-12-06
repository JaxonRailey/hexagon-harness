import { describe, expect, it, vi } from "vitest";
import { mcp, setServerEnabled } from "./mcp";

describe("switch dei server MCP", () => {
  const servers = {
    locale: { command: "npx", args: ["-y", "pacchetto"] },
    remoto: { url: "http://127.0.0.1:9210/mcp", disabled: true },
  };

  it("cambia solo «disabled» del server indicato", () => {
    expect(setServerEnabled(servers, "locale", false)).toEqual({ ...servers, locale: { command: "npx", args: ["-y", "pacchetto"], disabled: true } });
    // Acceso: il campo sparisce, così config.json resta pulito.
    expect(setServerEnabled(servers, "remoto", true).remoto).toEqual({ url: "http://127.0.0.1:9210/mcp" });
    expect(setServerEnabled(servers, "manca", true)).toBe(servers);
  });

  it("un server spento si ferma, uno appena acceso parte", () => {
    const start = vi.spyOn(mcp, "start").mockResolvedValue();
    const stop = vi.spyOn(mcp, "stop").mockResolvedValue();
    mcp.setConfig(servers);
    expect(start).not.toHaveBeenCalled();

    const off = setServerEnabled(servers, "locale", false);
    mcp.setConfig(off);
    expect(stop).toHaveBeenCalledWith("locale");
    expect(mcp.snapshot().find((s) => s.name === "locale")?.disabled).toBe(true);

    mcp.setConfig(setServerEnabled(off, "remoto", true));
    expect(start).toHaveBeenCalledWith("remoto");
    expect(start).not.toHaveBeenCalledWith("locale");
    vi.restoreAllMocks();
    mcp.setConfig({});
  });
});
