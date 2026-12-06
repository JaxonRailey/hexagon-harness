import { describe, expect, it, vi } from "vitest";
import { TelegramError, type SendOptions, type TgUpdate } from "./api";
import { runTelegram, TELEGRAM_EXIT, type TelegramClient, type TelegramDeps } from "./cli";
import { beat, loadWaiting, parseAnswer, saveAnswer, splitMessage } from "./outbox";

// Il backend simulato (fuori dall'app) tiene i file della cartella dati in localStorage.
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
  key: (i: number) => [...memory.keys()][i] ?? null,
  get length() {
    return memory.size;
  },
});

const config = (telegram: unknown = { token: "123:segreto", chatId: 42 }, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ providers: [], mcpServers: {}, telegram, ...extra });

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) } };
}

interface Sent {
  chatId: number;
  text: string;
  opts?: SendOptions;
}

/** Telegram finto: `updates(data)` decide cosa restituisce getUpdates, dato il callback_data del pulsante Approva. */
function fake(updates: (approve: string, call: number) => TgUpdate[] = () => [], cfg = config()) {
  let clock = 1_000_000;
  const sent: Sent[] = [];
  const edits: string[] = [];
  const answered: string[] = [];
  const offsets: (number | undefined)[] = [];
  let approve = "";
  const client: TelegramClient = {
    async sendMessage(chatId, text, opts) {
      sent.push({ chatId, text, opts });
      if (opts?.buttons) approve = opts.buttons[0][0].callback_data;
      return { message_id: sent.length, chat: { id: chatId, type: "private" }, text };
    },
    async editMessage(_chat, _id, text) {
      edits.push(text);
      return true;
    },
    async getUpdates(offset, timeout) {
      offsets.push(offset);
      const list = updates(approve, offsets.length);
      if (!list.length) clock += timeout * 1000;
      return list;
    },
    async answerCallback(id) {
      answered.push(id);
      return true;
    },
  };
  const deps: TelegramDeps = {
    readConfig: async () => cfg,
    readState: async () => ({ offset: 7 }),
    client: () => client,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
  };
  return { deps, client, sent, edits, answered, offsets };
}

const press = (data: string, chat = 42, update = 9): TgUpdate => ({
  update_id: update,
  callback_query: { id: `cb${update}`, from: { id: chat, first_name: "x" }, data, message: { message_id: 1, chat: { id: chat, type: "private" } } },
});
const reject = (approve: string) => approve.replace(/:y$/, ":n");

describe("hexagon telegram", () => {
  it("invia il messaggio alla chat abbinata ed esce con 0", async () => {
    const f = fake();
    const x = io();
    expect(await runTelegram({ prompt: "Build completata\n", ask: false, timeout: 600 }, x.io, f.deps)).toBe(TELEGRAM_EXIT.ok);
    expect(f.sent).toEqual([{ chatId: 42, text: "Build completata", opts: undefined }]);
    expect(x.out).toEqual([]);
  });

  it("divide i testi oltre il limite di Telegram", async () => {
    const f = fake();
    const long = Array.from({ length: 300 }, (_, i) => `riga ${i} ${"x".repeat(20)}`).join("\n");
    expect(await runTelegram({ prompt: long, ask: false, timeout: 600 }, io().io, f.deps)).toBe(0);
    expect(f.sent.length).toBe(Math.ceil(long.length / 4096));
    expect(f.sent.every((m) => m.text.length <= 4096)).toBe(true);
    expect(f.sent.map((m) => m.text).join("\n")).toBe(long);
  });

  it("--ask: Approva → 0 e «approvato»; offset mai fatto avanzare, messaggio aggiornato", async () => {
    const other: TgUpdate = { update_id: 8, message: { message_id: 5, chat: { id: 42, type: "private" }, text: "messaggio per l'app" } };
    const f = fake((approve, call) => (call === 1 ? [other] : [other, press(approve)]));
    const x = io();
    expect(await runTelegram({ prompt: "Pubblico?", ask: true, timeout: 600 }, x.io, f.deps)).toBe(TELEGRAM_EXIT.ok);
    expect(x.out).toEqual(["approvato\n"]);
    expect(f.sent[0].opts?.buttons?.[0].map((b) => b.text)).toEqual(["Approva", "Rifiuta"]);
    expect(f.offsets.every((o) => o === 7)).toBe(true);
    expect(f.answered).toEqual(["cb9"]);
    expect(f.edits).toEqual(["Pubblico?\n\n✅ Approvato"]);
  });

  it("--ask: Rifiuta → 5", async () => {
    const f = fake((approve) => [press(reject(approve))]);
    const x = io();
    expect(await runTelegram({ prompt: "Pubblico?", ask: true, timeout: 600 }, x.io, f.deps)).toBe(TELEGRAM_EXIT.rejected);
    expect(x.out).toEqual(["rifiutato\n"]);
  });

  it("ignora pulsanti di altre chat e di altre richieste; senza risposta → 6 e richiesta scaduta", async () => {
    const f = fake((approve) => [press(approve, 99), press("x:0000000000000000:y", 42, 10)]);
    const x = io();
    expect(await runTelegram({ prompt: "Pubblico?", ask: true, timeout: 30 }, x.io, f.deps)).toBe(TELEGRAM_EXIT.timeout);
    expect(x.err.join("")).toContain("entro 30 s");
    expect(f.answered).toEqual([]);
    expect(f.edits.at(-1)).toContain("scaduta");
  });

  it("con l'app in ascolto non legge Telegram: la risposta arriva dal file scritto dall'app", async () => {
    const f = fake(() => {
      throw new Error("getUpdates non va chiamato con l'app in ascolto");
    });
    let id = "";
    f.deps.sleep = async () => {
      await beat(f.deps.now());
      if (id) await saveAnswer(id, "y");
    };
    await beat(f.deps.now());
    const send = f.client.sendMessage.bind(f.client);
    f.client.sendMessage = async (chat, text, opts) => {
      const m = await send(chat, text, opts);
      id = parseAnswer(opts?.buttons?.[0][0].callback_data)!.id;
      return m;
    };
    const x = io();
    expect(await runTelegram({ prompt: "Pubblico?", ask: true, timeout: 600 }, x.io, f.deps)).toBe(0);
    expect(x.out).toEqual(["approvato\n"]);
    // Finita l'attesa i file della richiesta spariscono: un tocco tardivo non vale più.
    expect(await loadWaiting(id)).toBeNull();
    await beat(0);
  });

  it("errori: Telegram spento, non collegato, non abbinato, errore dell'API", async () => {
    const cases: [string, string][] = [
      [config(undefined, { features: { telegram: false } }), "spento"],
      [config({ token: "" }), "non è collegato"],
      [config({ token: "123:segreto" }), "non è abbinato"],
    ];
    for (const [cfg, msg] of cases) {
      const x = io();
      expect(await runTelegram({ prompt: "x", ask: false, timeout: 600 }, x.io, fake(undefined, cfg).deps)).toBe(TELEGRAM_EXIT.error);
      expect(x.err.join("")).toContain(msg);
    }
    const f = fake();
    f.client.sendMessage = async () => {
      throw new TelegramError("Telegram: Bad Request: chat not found", 400);
    };
    const x = io();
    expect(await runTelegram({ prompt: "x", ask: false, timeout: 600 }, x.io, f.deps)).toBe(TELEGRAM_EXIT.error);
    expect(x.err.join("")).toBe("hexagon: Telegram: Bad Request: chat not found\n");
  });
});

describe("outbox", () => {
  it("riconosce solo i pulsanti di hexagon telegram", () => {
    expect(parseAnswer("x:abc123:y")).toEqual({ id: "abc123", answer: "y" });
    expect(parseAnswer("x:abc123:n")).toEqual({ id: "abc123", answer: "n" });
    for (const bad of ["p:abc:y", "x:abc:si", "x:../a:y", "x::y", undefined]) expect(parseAnswer(bad)).toBeNull();
  });

  it("divide a fine riga quando può", () => {
    expect(splitMessage("abc")).toEqual(["abc"]);
    expect(splitMessage("")).toEqual([""]);
    expect(splitMessage("aaaa\nbbbb\ncc", 9)).toEqual(["aaaa\nbbbb", "cc"]);
    expect(splitMessage("x".repeat(10), 4)).toEqual(["xxxx", "xxxx", "xx"]);
  });
});

describe("bot dell'app", () => {
  it("riceve la risposta per hexagon telegram, la scrive nel file e aggiorna il messaggio", async () => {
    const { TelegramBot } = await import("./bot");
    const { loadAnswer, saveWaiting } = await import("./outbox");
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    // Fuori dall'app il backend usa window.fetch: lo si sostituisce, così non parte nulla verso Telegram.
    const fetch = async (url: string, init: RequestInit) => {
      calls.push({ method: url.split("/").pop()!, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true, result: true }), { headers: { "Content-Type": "application/json" } });
    };
    vi.stubGlobal("window", { fetch });
    const snapshot = { config: { providers: [], mcpServers: {}, telegram: { token: "123:segreto", chatId: 42 } } };
    const bot = new TelegramBot("123:segreto", { get: () => snapshot } as unknown as ConstructorParameters<typeof TelegramBot>[1]);
    await saveWaiting({ id: "abc1", text: "Pubblico?", chatId: 42, messageId: 1 });

    // Un'altra chat non può rispondere.
    await bot.handle(press("x:abc1:y", 99));
    expect(await loadAnswer("abc1")).toBeNull();

    await bot.handle(press("x:abc1:n"));
    expect(await loadAnswer("abc1")).toBe("n");
    expect(calls.find((c) => c.method === "editMessageText")?.body.text).toBe("Pubblico?\n\n❌ Rifiutato");

    // Un secondo tocco, a richiesta chiusa, non cambia più nulla.
    calls.length = 0;
    await bot.handle(press("x:abc1:y"));
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
    vi.stubGlobal("window", undefined);
  });
});
