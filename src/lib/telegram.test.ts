import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, Chat, ConfirmRequest } from "../types";

// Telegram finto: si registrano le chiamate; la cartella dati è una mappa in memoria.
const calls: { method: string; body: Record<string, unknown> }[] = [];
const files = new Map<string, string>();
let askOnce = false;
let nextMessage = 100;
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    findAgentsMd: async () => [],
    read: async (_root: string | null, path: string) => files.get(path) ?? null,
    write: async (_root: string | null, path: string, content: string) => void files.set(path, content),
    list: async () => [],
    remove: async (_root: string | null, path: string) => void files.delete(path),
    async fetch(url: string, init?: RequestInit) {
      const method = url.split("/").pop()!;
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ method, body });
      if (url.includes("badtoken")) return new Response(JSON.stringify({ ok: false, description: "Unauthorized" }), { status: 401 });
      const result = method === "getMe" ? { id: 1, first_name: "Bot", username: "MioBot" }
        : method === "sendMessage" ? { message_id: nextMessage++, chat: { id: body.chat_id, type: "private" } }
        : true;
      return new Response(JSON.stringify({ ok: true, result }));
    },
  }),
}));
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat() {
    if (askOnce) {
      askOnce = false;
      yield { content: "Quale tema?\n- Chiaro\n- Scuro" };
      return;
    }
    yield { content: "Fatto: **tutto** ok", finishReason: "stop" };
  },
}));

const { TelegramBot, parseCommand } = await import("./telegram/bot");
const { TelegramApi, hideToken } = await import("./telegram/api");
const { split, toTelegram } = await import("./telegram/format");

const PHONE = 42;
const STRANGER = 99;
const provider = { id: "p", name: "Prova", baseUrl: "http://127.0.0.1:1/v1", apiKey: "test" };

function setup(paired = false) {
  let config: AppConfig = {
    providers: [provider], defaultModel: "p::m", mcpServers: {},
    telegram: { token: "123:abc", ...(paired ? { chatId: PHONE, user: "@io" } : {}) },
  };
  const running = new Set<string>();
  const chats: Chat[] = [];
  const confirms: { req: ConfirmRequest; answer(ok: boolean): void }[] = [];
  const statuses: string[] = [];
  const bot = new TelegramBot("123:abc", {
    get: () => ({
      config, models: [{ ref: "p::m", id: "m", providerId: "p", providerName: "Prova" }], skills: [], assistants: [], spaces: [],
      chats: chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })), running,
    }),
    saveConfig: async (c) => void (config = c),
    confirm: (req, opts) => new Promise((resolve) => {
      confirms.push({ req, answer: resolve });
      opts.handle(resolve);
    }),
    setRunning: (id, c) => void (c ? running.add(id) : running.delete(id)),
    stop: () => {},
    updateChat: (c) => {
      const i = chats.findIndex((x) => x.id === c.id);
      if (i >= 0) chats[i] = c;
      else chats.push(c);
    },
    reloadChats: async () => {},
    onStatus: (s) => statuses.push(s.state),
    onNotice: () => {},
  });
  // Come dopo getMe: nome del bot noto, stato calcolato.
  (bot as unknown as { botName: string }).botName = "MioBot";
  bot.sync();
  return { bot, get config() { return config; }, confirms, statuses, chats, running };
}

const msg = (chatId: number, text: string, id = 1) => ({
  update_id: id,
  message: { message_id: id, chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Io", username: "io" }, text },
});
const press = (chatId: number, data: string) => ({
  update_id: 5,
  callback_query: { id: "q", from: { id: chatId, first_name: "Io" }, data, message: { message_id: 7, chat: { id: chatId, type: "private" } } },
});
const sent = () => calls.filter((c) => c.method === "sendMessage").map((c) => String(c.body.text));
const code = (bot: InstanceType<typeof TelegramBot>) => {
  const s = bot.current;
  if (s.state !== "pairing") throw new Error("non in abbinamento");
  return s.code;
};

beforeEach(() => {
  askOnce = false;
  calls.length = 0;
  files.clear();
});

it("Telegram permette di scegliere una risposta personalizzata senza inviare il pulsante come risposta", async () => {
  const { bot, chats } = setup(true);
  askOnce = true;
  await bot.handle(msg(PHONE, "Scegli un tema"));
  await vi.waitFor(() => expect(sent().some(s => s.includes("Quale tema?"))).toBe(true));
  const request = calls.find(c => String(c.body.text).includes("Quale tema?"))!;
  const buttons = (request.body.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard;
  expect(buttons.map(b => b[0].text)).toEqual(["Chiaro", "Scuro", "Risposta personalizzata"]);
  await bot.handle(press(PHONE, buttons[2][0].callback_data));
  await bot.handle(msg(PHONE, "Usa il tema di sistema"));
  await bot.idle();
  expect(chats[0].messages.find(m => m.toolName === "ask_user")?.content).toContain("Usa il tema di sistema");
  bot.stop();
});

describe("abbinamento", () => {
  it("collega la chat con il codice giusto e lo rende monouso", async () => {
    const s = setup();
    const c = code(s.bot);
    expect(s.bot.current).toMatchObject({ link: `https://t.me/MioBot?start=${c}` });
    await s.bot.handle(msg(PHONE, `/start ${c}`));
    expect(s.config.telegram).toMatchObject({ chatId: PHONE, user: "@io" });
    expect(s.bot.current.state).toBe("paired");
    // Lo stesso codice non vale per un altro.
    await s.bot.handle(msg(STRANGER, `/start ${c}`));
    expect(s.config.telegram?.chatId).toBe(PHONE);
    expect(sent().at(-1)).toMatch(/non sei autorizzato/i);
  });

  it("rifiuta codici sbagliati o scaduti", async () => {
    const s = setup();
    await s.bot.handle(msg(PHONE, "/start SBAGLIATO"));
    expect(s.config.telegram?.chatId).toBeUndefined();
    const c = code(s.bot);
    (s.bot as unknown as { codeExpires: number }).codeExpires = Date.now() - 1;
    await s.bot.handle(msg(PHONE, `/start ${c}`));
    expect(s.config.telegram?.chatId).toBeUndefined();
    expect(sent().at(-1)).toMatch(/non valido o scaduto/);
  });

  it("ignora i mittenti non abbinati", async () => {
    const s = setup(true);
    await s.bot.handle(msg(STRANGER, "cancella tutto"));
    expect(s.chats).toHaveLength(0);
    expect(sent()).toEqual([expect.stringMatching(/non sei autorizzato/i)]);
  });

  it("/unpair chiede conferma e poi scollega", async () => {
    const s = setup(true);
    await s.bot.handle(msg(PHONE, "/unpair"));
    expect(s.config.telegram?.chatId).toBe(PHONE);
    await s.bot.handle(press(PHONE, "u:yes"));
    expect(s.config.telegram?.chatId).toBeUndefined();
    expect(s.config.telegram?.token).toBe("123:abc");
    expect(s.bot.current.state).toBe("pairing");
    // Da qui la chat è ignorata.
    await s.bot.handle(msg(PHONE, "ciao"));
    expect(s.chats).toHaveLength(0);
  });

  it("scollega dall'app avvisando il telefono", async () => {
    const s = setup(true);
    await s.bot.unpair();
    expect(s.config.telegram?.chatId).toBeUndefined();
    expect(sent().at(-1)).toMatch(/scollegato da questo PC/);
  });
});

describe("comandi e messaggi", () => {
  it("riconosce i comandi, anche con @nomebot", () => {
    expect(parseCommand("/model@MioBot gpt-4")).toEqual({ name: "model", args: "gpt-4" });
    expect(parseCommand("ciao /new")).toBeNull();
  });

  it("un messaggio parte nella chat attiva e la risposta torna su Telegram", async () => {
    const s = setup(true);
    await s.bot.handle(msg(PHONE, "fai una cosa"));
    await s.bot.idle();
    expect(s.chats).toHaveLength(1);
    expect(s.chats[0].messages.at(-1)?.content).toBe("Fatto: **tutto** ok");
    expect(calls.find((c) => c.method === "sendMessage" && c.body.parse_mode === "HTML")?.body.text).toBe("Fatto: <b>tutto</b> ok");
    expect(s.running.size).toBe(0);
    // Il secondo messaggio continua la stessa chat, senza perdere i messaggi; /new ne apre un'altra.
    await s.bot.handle(msg(PHONE, "ancora"));
    await s.bot.idle();
    expect(s.chats).toHaveLength(1);
    expect(s.chats[0].messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["fai una cosa", "ancora"]);
    await s.bot.handle(msg(PHONE, "/new"));
    await s.bot.handle(msg(PHONE, "altro"));
    await s.bot.idle();
    expect(s.chats).toHaveLength(2);
  });

  it("/status e /stop rispondono", async () => {
    const s = setup(true);
    await s.bot.handle(msg(PHONE, "/stop"));
    expect(sent().at(-1)).toBe("Non sto lavorando.");
    await s.bot.handle(msg(PHONE, "/status"));
    expect(sent().at(-1)).toMatch(/Stato: in attesa/);
  });
});

describe("approvazioni", () => {
  const req: ConfirmRequest = { kind: "command", command: "npm test", cwd: "C:/p" };

  it("vale la prima risposta: dal telefono", async () => {
    const s = setup(true);
    const confirm = (s.bot as unknown as { confirm(t: number, c: string, r: ConfirmRequest, a: AbortSignal): Promise<boolean> }).confirm.bind(s.bot);
    const result = confirm(PHONE, "c1", req, new AbortController().signal);
    await vi.waitFor(() => expect(calls.some((c) => c.method === "sendMessage" && String(c.body.text).includes("npm test"))).toBe(true));
    const data = (calls.find((c) => c.method === "sendMessage")!.body.reply_markup as { inline_keyboard: { callback_data: string }[][] })
      .inline_keyboard[0][0].callback_data;
    await s.bot.handle(press(PHONE, data));
    await expect(result).resolves.toBe(true);
    // Una risposta successiva dall'app non cambia nulla.
    s.confirms[0].answer(false);
    expect(calls.some((c) => c.method === "editMessageText" && String(c.body.text).includes("Approvato"))).toBe(true);
  });

  it("vale la prima risposta: dall'app", async () => {
    const s = setup(true);
    const confirm = (s.bot as unknown as { confirm(t: number, c: string, r: ConfirmRequest, a: AbortSignal): Promise<boolean> }).confirm.bind(s.bot);
    const result = confirm(PHONE, "c1", req, new AbortController().signal);
    await vi.waitFor(() => expect(s.confirms).toHaveLength(1));
    s.confirms[0].answer(false);
    await expect(result).resolves.toBe(false);
    await vi.waitFor(() => expect(calls.some((c) => c.method === "editMessageText" && String(c.body.text).includes("Rifiutato dall'app"))).toBe(true));
  });
});

describe("formato e sicurezza", () => {
  it("divide i testi lunghi entro il limite", () => {
    const parts = split("parola ".repeat(2000), 4000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 4000)).toBe(true);
    const html = toTelegram("Testo <b>\n\n```js\n" + "x = 1;\n".repeat(1500) + "```");
    expect(html.every((p) => p.length <= 4000)).toBe(true);
    expect(html[0]).toContain("&lt;b&gt;");
    expect(html.slice(1).every((p) => p.startsWith("<pre>") && p.endsWith("</pre>"))).toBe(true);
  });

  it("il token non compare negli errori", async () => {
    expect(hideToken("https://api.telegram.org/bot123:abc/getMe", "123:abc")).not.toContain("123:abc");
    await expect(new TelegramApi("badtoken").getMe()).rejects.toThrow("Token del bot non valido.");
  });
});
