import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "../types";

const files = new Map<string, string>();
let failBackup = false;
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    read: async (_root: string | null, path: string) => files.get(path) ?? null,
    write: async (_root: string | null, path: string, content: string) => {
      if (failBackup && path.startsWith("config.backup-")) throw new Error("disco pieno");
      files.set(path, content);
    },
    remove: async (_root: string | null, path: string) => void files.delete(path),
    list: async () => [],
    fetch: async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })),
  }),
}));

const { canAlwaysAllow } = await import("../components/ConfirmDialog");
const { loadConfig, saveConfig, configTemplate } = await import("./storage");
const { TelegramBot } = await import("./telegram/bot");

beforeEach(() => {
  files.clear();
  failBackup = false;
});

describe("consenti sempre per i comandi", () => {
  it("solo per un programma senza sintassi della shell", () => {
    for (const c of ["git status", "npm run test -- --watch=false", "cargo build"]) expect(canAlwaysAllow(c), c).toBe(true);
    const unsafe = [
      "git status & del /s /q .", "git status && x", "git log | more", "git status > a.txt", "git status; rm -rf .", "echo %PATH%",
      "git status\ndel x", "echo $(whoami)", "echo `whoami`", "git ^& del x", "cmd /c del x", "powershell -c x", "PWSH.exe -c x",
      "C:\\Windows\\System32\\cmd.exe /c x", "bash -c x", "/bin/sh -c x",
    ];
    for (const c of unsafe) expect(canAlwaysAllow(c), c).toBe(false);
  });
});

describe("config.json non valido", () => {
  const backups = () => [...files].filter(([k]) => k.startsWith("config.backup-")).map(([, v]) => v);

  it("prima di riscriverlo se ne tiene una copia identica", async () => {
    const broken = '{"providers":[{"id":"a","baseUrl":"http://x","apiKey":"K"}],}';
    files.set("config.json", broken);
    const { config } = await loadConfig();
    await saveConfig({ ...config, sidebarHidden: true });
    expect(backups()).toEqual([broken]);
    // Il file ora è valido: nessun'altra copia.
    await saveConfig(config);
    expect(backups()).toHaveLength(1);
  });

  it("anche con un solo campo sbagliato; con un file valido nessuna copia", async () => {
    files.set("config.json", JSON.stringify(configTemplate));
    await saveConfig(configTemplate);
    expect(backups()).toHaveLength(0);
    files.set("config.json", '{"contextWindow":"tanta"}');
    await saveConfig(configTemplate);
    expect(backups()).toEqual(['{"contextWindow":"tanta"}']);
  });

  it("se la copia non riesce il file non si tocca", async () => {
    files.set("config.json", "{rotto");
    failBackup = true;
    await expect(saveConfig(configTemplate)).rejects.toThrow("disco pieno");
    expect(files.get("config.json")).toBe("{rotto");
  });
});

describe("bot Telegram", () => {
  const start = async () => {
    files.set("MEMORY.md", "- nuovo\n");
    const chat = {
      id: "c", title: "t", createdAt: 1, updatedAt: 1, messages: [{ id: "u", role: "user", content: "x", createdAt: 1 }],
      memoryChanges: [{ turnId: "u", scope: "global", action: "add", text: "nuovo", before: "", after: "- nuovo\n", at: 1 }],
    } as Chat;
    files.set("chats/c.json", JSON.stringify(chat));
    files.set("chats/index.json", "[]");
    const deps = { get: () => ({ config: configTemplate, running: new Set() }), onStatus() {}, updateChat() {} };
    const bot = new TelegramBot("t", deps as unknown as ConstructorParameters<typeof TelegramBot>[1]);
    const inner = bot as unknown as { memoryReport(tg: number, c: Chat): Promise<void>; pending: Map<string, (v: string) => void> };
    await inner.memoryReport(1, chat);
    return { bot, inner };
  };

  it("fermandosi non annulla i ricordi", async () => {
    const { bot } = await start();
    bot.stop();
    await new Promise((r) => setTimeout(r, 30));
    expect(files.get("MEMORY.md")).toBe("- nuovo\n");
  });

  it("il pulsante Annulla li annulla", async () => {
    const { inner } = await start();
    for (const press of [...inner.pending.values()]) press("u");
    await vi.waitFor(() => expect(files.get("MEMORY.md")).not.toBe("- nuovo\n"));
  });
});
