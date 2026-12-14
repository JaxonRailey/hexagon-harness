import { t } from "../../i18n";
import { loopPausing } from "../budgetMeter";
import type { AppConfig, Assistant, Chat, ChatSummary, ConfirmRequest, MultiRun, Skill, Space } from "../../types";
import { autoApproved, liveApproval, withApproval } from "../approval";
import { AUTO_COMPACT_AT, compactBoundary, compactChat, contextFill, DEFAULT_CONTEXT_WINDOW } from "../context";
import { mcp } from "../mcp";
import { modelLabel, modelUnavailable, normalizeRef, resolveModel, type ModelOption } from "../providers";
import { chatAssistantId, chatMode, sendMessage, sendMultiMessage, type SendOptions } from "../runner";
import { parseSchema, schemaActive } from "../schema";
import * as store from "../storage";
import type { AskQuestion } from "../tools";
import { errorText } from "../ui";
import { TelegramApi, TelegramError, type TgButton, type TgCallback, type TgMessage, type TgUpdate } from "./api";
import { approvalMessage, escapeHtml, toTelegram } from "./format";
import { describeChange, turnMemoryChanges, undoMemoryTurn } from "../memory";
import { beat, HEARTBEAT_EVERY, loadWaiting, outcomeText, parseAnswer, saveAnswer } from "./outbox";

/** Validità del codice di abbinamento. */
export const PAIR_TTL = 10 * 60_000;
/** Attesa massima di getUpdates (long polling), in secondi. */
const POLL_TIMEOUT = 50;

export type BotStatus =
  | { state: "off" }
  | { state: "starting" }
  | { state: "error"; message: string }
  | { state: "pairing"; bot: string; code: string; link: string; expiresAt: number; notice?: string }
  | { state: "paired"; bot: string; user: string };

/** Valori aggiornati dell'app, letti a ogni messaggio. */
export interface BotSnapshot {
  config: AppConfig;
  models: ModelOption[];
  skills: Skill[];
  assistants: Assistant[];
  spaces: Space[];
  chats: ChatSummary[];
  running: Set<string>;
}

export interface BotDeps {
  get(): BotSnapshot;
  saveConfig(c: AppConfig): Promise<void>;
  /** Conferma dell'app; `handle` riceve la funzione con cui rispondere da Telegram. */
  confirm(req: ConfirmRequest, opts: { signal: AbortSignal; handle(answer: (ok: boolean) => void): void }): Promise<boolean>;
  setRunning(id: string, controller: AbortController | null): void;
  stop(id: string): void;
  updateChat(chat: Chat): void;
  reloadChats(): Promise<void>;
  onStatus(status: BotStatus): void;
  /** Avviso all'utente davanti al PC (es. scollegato dal telefono). */
  onNotice(text: string): void;
}

const COMMANDS = ["new", "chat", "stop", "status", "model", "plan", "build", "unpair", "help"] as const;
type Command = (typeof COMMANDS)[number];

/** Codice di abbinamento: 10 caratteri senza ambiguità (niente 0/O, 1/I). */
export function pairingCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

/** "/model@MioBot gpt" → { name: "model", args: "gpt" }; null se non è un comando. */
export function parseCommand(text: string): { name: string; args: string } | null {
  const m = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return m ? { name: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

/**
 * Bot Telegram dell'utente: long polling da Hexagon, nessun server.
 * Accetta comandi solo dalla chat abbinata (`config.telegram.chatId`).
 */
export class TelegramBot {
  private readonly api: TelegramApi;
  private abort = new AbortController();
  private botName = "";
  private code = "";
  private codeExpires = 0;
  private codeTimer: ReturnType<typeof setTimeout> | undefined;
  private state: store.TelegramState = {};
  /** Risposte attese dai pulsanti: id → funzione che riceve il valore scelto. */
  private pending = new Map<string, (value: string) => void>();
  /** Domanda di ask_user in attesa di una risposta scritta. */
  private pendingText: ((text: string) => void) | null = null;
  /** Modelli mostrati dall'ultimo /model (i pulsanti portano l'indice). */
  private modelChoices: string[] = [];
  private status: BotStatus = { state: "off" };
  /** Chat nuova non ancora salvata (nessun messaggio): modello e modalità scelti restano qui. */
  private draft: Chat | null = null;
  private runs = new Set<Promise<void>>();
  private notice = "";
  private seq = 0;
  /** Battito per `hexagon telegram --ask`: con l'app in ascolto, le risposte le riceve il bot. */
  private beatTimer: ReturnType<typeof setInterval> | undefined;

  constructor(token: string, private readonly deps: BotDeps) {
    this.api = new TelegramApi(token);
  }

  get running(): boolean {
    return !this.abort.signal.aborted;
  }

  async start(): Promise<void> {
    this.emit({ state: "starting" });
    this.state = await store.loadTelegramState();
    const pulse = () => void beat().catch(() => {});
    pulse();
    this.beatTimer = setInterval(pulse, HEARTBEAT_EVERY);
    let delay = 2000;
    while (this.running) {
      try {
        if (!this.botName) {
          const me = await this.api.getMe();
          this.botName = me.username ?? me.first_name;
          await this.api.setCommands(COMMANDS.map((c) => ({ command: c, description: t.telegram.commands[c] }))).catch(() => {});
          this.sync();
        }
        const updates = await this.api.getUpdates(this.state.offset, POLL_TIMEOUT, this.abort.signal);
        delay = 2000;
        for (const u of updates) {
          this.state.offset = u.update_id + 1;
          await this.handle(u).catch((e) => console.warn("Telegram:", errorText(e)));
        }
        if (updates.length) await store.saveTelegramState(this.state);
      } catch (e) {
        if (!this.running) break;
        const message = errorText(e);
        this.emit({ state: "error", message });
        // Un token sbagliato non si risolve riprovando.
        if (e instanceof TelegramError && (e.code === 401 || e.code === 404)) break;
        await sleep(delay, this.abort.signal);
        delay = Math.min(delay * 2, 60_000);
      }
    }
    clearInterval(this.beatTimer);
  }

  stop(): void {
    this.abort.abort();
    clearInterval(this.beatTimer);
    clearTimeout(this.codeTimer);
    for (const resolve of this.pending.values()) resolve("");
    this.pending.clear();
    this.emit({ state: "off" });
  }

  /** Ricalcola lo stato (da chiamare quando cambia la configurazione). */
  sync(): void {
    if (!this.running || !this.botName) return;
    const tg = this.deps.get().config.telegram;
    if (tg?.chatId) {
      clearTimeout(this.codeTimer);
      this.code = "";
      this.notice = "";
      return this.emit({ state: "paired", bot: this.botName, user: tg.user ?? String(tg.chatId) });
    }
    if (!this.code || Date.now() >= this.codeExpires) this.newCode();
    else this.emitPairing();
  }

  /** Nuovo codice di abbinamento (il precedente smette di valere). */
  newCode(): void {
    this.code = pairingCode();
    this.codeExpires = Date.now() + PAIR_TTL;
    clearTimeout(this.codeTimer);
    // Scaduto il codice se ne prepara un altro, così il QR mostrato è sempre valido.
    this.codeTimer = setTimeout(() => this.sync(), PAIR_TTL + 500);
    this.emitPairing();
  }

  /** Scollega dall'app: ferma il lavoro avviato da Telegram e avvisa il telefono. */
  async unpair(): Promise<void> {
    const config = this.deps.get().config;
    const chatId = config.telegram?.chatId;
    if (!config.telegram || !chatId) return;
    this.stopRemote();
    await this.api.sendMessage(chatId, t.telegram.unpairedFromApp).catch(() => {});
    await this.deps.saveConfig({ ...config, telegram: { ...config.telegram, chatId: undefined, user: undefined } });
    this.sync();
  }

  // ---------------------------------------------------------------- aggiornamenti

  /** Gestisce un aggiornamento di Telegram. Pubblico per i test. */
  async handle(u: TgUpdate): Promise<void> {
    if (u.callback_query) return this.onCallback(u.callback_query);
    const msg = u.message;
    if (!msg?.text || msg.chat.type !== "private") return;
    const paired = this.deps.get().config.telegram?.chatId;
    const cmd = parseCommand(msg.text);

    if (cmd?.name === "start") return this.onStart(msg, cmd.args);
    if (msg.chat.id !== paired) {
      await this.reply(msg.chat.id, paired ? t.telegram.notAuthorized : t.telegram.notPaired);
      return;
    }
    // Una domanda di ask_user in attesa: il testo scritto è la risposta.
    if (this.pendingText && !cmd) return this.pendingText(msg.text);
    if (cmd) return this.onCommand(msg.chat.id, cmd.name, cmd.args);
    // Un lavoro da Telegram alla volta (anche fra due messaggi inviati di fila).
    if (this.runs.size) return this.reply(msg.chat.id, t.telegram.busy);
    // Il lavoro continua in sottofondo: il polling deve restare libero per approvazioni, /stop e domande.
    const run = this.runRemote(msg.chat.id, msg.text).catch((e) => console.warn("Telegram:", errorText(e)));
    this.runs.add(run);
    void run.finally(() => this.runs.delete(run));
  }

  /** Attende la fine dei lavori avviati da Telegram (per i test). */
  async idle(): Promise<void> {
    while (this.runs.size) await Promise.all([...this.runs]);
  }

  private async onStart(msg: TgMessage, code: string): Promise<void> {
    const config = this.deps.get().config;
    const paired = config.telegram?.chatId;
    if (paired === msg.chat.id) return this.reply(msg.chat.id, t.telegram.help);
    if (paired) return this.reply(msg.chat.id, t.telegram.notAuthorized);
    if (!code || !this.code || code.toUpperCase() !== this.code || Date.now() >= this.codeExpires) {
      return this.reply(msg.chat.id, t.telegram.badCode);
    }
    // Il codice vale una volta sola.
    this.code = "";
    clearTimeout(this.codeTimer);
    const from = msg.from;
    const user = from?.username ? "@" + from.username : from?.first_name ?? String(msg.chat.id);
    await this.deps.saveConfig({ ...config, telegram: { ...config.telegram!, chatId: msg.chat.id, user } });
    this.sync();
    await this.reply(msg.chat.id, t.telegram.paired + "\n\n" + t.telegram.help);
  }

  private async onCommand(chatId: number, name: string, args: string): Promise<void> {
    const snap = this.deps.get();
    switch (name as Command) {
      case "help":
        return this.reply(chatId, t.telegram.help);
      case "new":
        this.state.activeChat = undefined;
        await store.saveTelegramState(this.state);
        return this.reply(chatId, t.telegram.newChat);
      case "chat": {
        const list = snap.chats.filter((c) => !c.taskId).slice(0, 8);
        if (!list.length) return this.reply(chatId, t.telegram.noChats);
        const buttons = list.map((c) => [{
          text: (c.id === this.state.activeChat ? "● " : "") + (c.title || t.chat.untitled).slice(0, 60),
          callback_data: "c:" + c.id,
        }]);
        await this.api.sendMessage(chatId, t.telegram.pickChat, { buttons });
        return;
      }
      case "stop": {
        const active = this.state.activeChat;
        if (!active || !snap.running.has(active)) return this.reply(chatId, t.telegram.nothingRunning);
        this.deps.stop(active);
        return this.reply(chatId, loopPausing(active) ? t.loop.pausing : t.telegram.stopped);
      }
      case "status":
        return this.reply(chatId, await this.statusText());
      case "model": {
        const chat = await this.activeChat();
        if (args) {
          const found = snap.models.find((m) => m.id.toLowerCase() === args.toLowerCase())
            ?? snap.models.find((m) => m.id.toLowerCase().includes(args.toLowerCase()));
          if (!found) return this.reply(chatId, t.telegram.modelNotFound(args));
          return this.setModel(chatId, chat, found.ref);
        }
        this.modelChoices = snap.models.slice(0, 30).map((m) => m.ref);
        if (!this.modelChoices.length) return this.reply(chatId, t.telegram.noModels);
        const buttons = this.modelChoices.map((ref, i) => [{ text: modelLabel(ref, snap.config).slice(0, 60), callback_data: "m:" + i }]);
        await this.api.sendMessage(chatId, t.telegram.pickModel, { buttons });
        return;
      }
      case "plan":
      case "build": {
        if (name === "plan" && !store.features(snap.config).planMode) return this.reply(chatId, t.telegram.planOff);
        const chat = await this.activeChat();
        await this.saveChatPatch(chat, { mode: name === "plan" ? "plan" : undefined });
        return this.reply(chatId, name === "plan" ? t.telegram.planOn : t.telegram.buildOn);
      }
      case "unpair":
        await this.api.sendMessage(chatId, t.telegram.unpairConfirm, {
          buttons: [[{ text: t.telegram.unpairYes, callback_data: "u:yes" }, { text: t.common.cancel, callback_data: "u:no" }]],
        });
        return;
    }
    await this.reply(chatId, t.telegram.unknownCommand(name));
  }

  private async onCallback(q: TgCallback): Promise<void> {
    const chatId = q.message?.chat.id;
    const paired = this.deps.get().config.telegram?.chatId;
    if (!chatId || chatId !== paired) {
      await this.api.answerCallback(q.id, t.telegram.notAuthorized).catch(() => {});
      return;
    }
    const data = q.data ?? "";
    const [kind, ...rest] = data.split(":");
    const value = rest.join(":");
    await this.api.answerCallback(q.id).catch(() => {});
    const messageId = q.message!.message_id;

    // Approva/Rifiuta di `hexagon telegram --ask`: la riga di comando legge la risposta dal file.
    const cli = parseAnswer(data);
    if (cli) {
      const waiting = await loadWaiting(cli.id);
      // Senza richiesta in attesa la risposta è già arrivata o è scaduta, e il messaggio lo dice già.
      if (waiting?.chatId !== chatId || waiting.messageId !== messageId) return;
      await saveAnswer(cli.id, cli.answer);
      await this.api.editMessage(chatId, messageId, outcomeText(waiting.text, cli.answer)).catch(() => {});
      return;
    }
    if (kind === "p") {
      // Risposta a una richiesta in corso: "p:<id>:<valore>".
      const [id, ...v] = value.split(":");
      const resolve = this.pending.get(id);
      if (!resolve) {
        await this.api.editMessage(chatId, messageId, t.telegram.expired).catch(() => {});
        return;
      }
      resolve(v.join(":"));
      return;
    }
    if (kind === "c") {
      const chat = await store.loadChat(value).catch(() => null);
      if (!chat) return void this.api.editMessage(chatId, messageId, t.telegram.chatMissing).catch(() => {});
      this.state.activeChat = chat.id;
      await store.saveTelegramState(this.state);
      await this.api.editMessage(chatId, messageId, t.telegram.chatPicked(chat.title || t.chat.untitled)).catch(() => {});
      return;
    }
    if (kind === "m") {
      const ref = this.modelChoices[Number(value)];
      if (!ref) return void this.api.editMessage(chatId, messageId, t.telegram.expired).catch(() => {});
      await this.api.editMessage(chatId, messageId, t.telegram.modelChanged(modelLabel(ref, this.deps.get().config))).catch(() => {});
      await this.setModel(chatId, await this.activeChat(), ref, true);
      return;
    }
    if (kind === "u") {
      if (value !== "yes") return void this.api.editMessage(chatId, messageId, t.telegram.unpairCancelled).catch(() => {});
      this.stopRemote();
      await this.api.editMessage(chatId, messageId, t.telegram.unpaired).catch(() => {});
      const config = this.deps.get().config;
      await this.deps.saveConfig({ ...config, telegram: { ...config.telegram!, chatId: undefined, user: undefined } });
      this.notice = t.telegram.unpairedFromPhone;
      this.deps.onNotice(t.telegram.unpairedFromPhone);
      this.sync();
    }
  }

  // ---------------------------------------------------------------- esecuzione

  /** Invia il testo alla chat attiva, con lo stesso percorso della chat dell'app. */
  private async runRemote(tgChat: number, text: string): Promise<void> {
    const snap = this.deps.get();
    let chat = await this.activeChat();
    if (snap.running.has(chat.id)) return this.reply(tgChat, t.telegram.busy);

    const on = store.features(snap.config);
    const space = on.spaces ? snap.spaces.find((s) => s.id === chat.spaceId) : undefined;
    const assistantId = chatAssistantId(chat, space);
    const assistant = on.assistants ? snap.assistants.find((a) => a.id === assistantId) : undefined;
    const ref = normalizeRef(chat.model || assistant?.model || space?.model || snap.config.defaultModel || snap.models[0]?.ref || "", snap.models);
    const target = resolveModel(ref, snap.config, snap.models);
    if (!target) return this.reply(tgChat, ref ? modelUnavailable(ref, snap.config) : t.chat.noModelSelected);
    const schema = on.schema && schemaActive(chat.schema) ? parseSchema(chat.schema) : null;
    if (schema && "error" in schema) return this.reply(tgChat, t.schema.invalidSend(schema.error));

    // La chat diventa quella attiva prima di partire: /stop la trova subito.
    this.state.activeChat = chat.id;
    await store.saveTelegramState(this.state);

    if (store.maintaining) return this.reply(tgChat, t.telegram.busy);
    const controller = new AbortController();
    this.deps.setRunning(chat.id, controller);
    if (!liveApproval.has(chat.id)) liveApproval.set(chat.id, chat.approval ?? "ask");
    void this.api.typing(tgChat).catch(() => {});
    const typing = setInterval(() => void this.api.typing(tgChat).catch(() => {}), 4500);
    let savedOnce = false;
    try {
      const fill = contextFill(chat, snap.models.find((m) => m.ref === ref)?.context ?? snap.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW);
      if (fill && fill.ratio >= AUTO_COMPACT_AT && compactBoundary(chat.messages) >= 0) {
        chat = await compactChat(chat, target.provider, target.model, controller.signal).catch(() => chat);
      }
      const options: SendOptions = {
        chat,
        text,
        provider: target.provider,
        model: target.model,
        config: snap.config,
        assistant,
        space,
        skills: snap.skills,
        mcpNames: mcp.names(),
        confirm: (req, signal) => this.confirm(tgChat, chat.id, req, signal ?? controller.signal),
        signal: controller.signal,
        onUpdate: (raw) => {
          const c = withApproval(raw);
          this.deps.updateChat(c);
          if (!savedOnce) {
            savedOnce = true;
            void store.saveChat(c).then(this.deps.reloadChats);
          }
        },
        askUser: (q, signal) => this.askUser(tgChat, q, signal),
        contextWindow: snap.models.find((m) => m.ref === ref)?.context,
        save: (raw) => store.saveChat(withApproval(raw)),
      };
      const final = chat.multi && on.multiAgent
        ? await sendMultiMessage({ ...options, propose: (run) => this.propose(tgChat, run, controller.signal) })
        : await sendMessage(options);
      const saved = withApproval(final);
      this.deps.updateChat(saved);
      await store.saveChat(saved);
      if (controller.signal.aborted) return;
      const reply = [...saved.messages].reverse().find((m) => m.role === "assistant");
      if ((saved.loop?.reason === "stalled" || saved.loop?.reason === "budget") && saved.loop !== chat.loop) {
        await this.reply(tgChat, saved.loop.error ?? t.loop.reason.stalled);
        return;
      }
      if (saved.loop?.review && saved.loop !== chat.loop) {
        const { outcome, detail } = saved.loop.review;
        for (const part of toTelegram(`${t.loop.verdict[outcome]}\n${detail}`)) await this.sendHtml(tgChat, part);
        if (saved.loop.status === "paused" && !reply?.content) return;
      }
      if (reply?.error) await this.reply(tgChat, t.telegram.error(reply.error));
      else if (reply?.structured) await this.sendHtml(tgChat, `<pre>${escapeHtml(reply.content)}</pre>`);
      else for (const part of toTelegram(reply?.content || t.notify.noText)) await this.sendHtml(tgChat, part);
      await this.memoryReport(tgChat, saved);
    } catch (e) {
      if (!controller.signal.aborted) await this.reply(tgChat, t.telegram.error(errorText(e)));
    } finally {
      clearInterval(typing);
      this.deps.setRunning(chat.id, null);
      void this.deps.reloadChats();
    }
  }

  /** Modifiche alla memoria del turno appena finito, con il pulsante per annullarle. */
  private async memoryReport(tgChat: number, chat: Chat): Promise<void> {
    const turnId = [...chat.messages].reverse().find((m) => m.role === "user")?.id;
    const changes = turnId ? turnMemoryChanges(chat, turnId) : [];
    if (!changes.length) return;
    const id = this.nextId();
    const text = `<b>${escapeHtml(t.memory.boxTitle)}</b>\n` + changes.map((c) => escapeHtml(describeChange(c))).join("\n");
    const sent = await this.api.sendMessage(tgChat, text, { html: true, buttons: [[{ text: t.telegram.undoMemory, callback_data: `p:${id}:u` }]] }).catch(() => null);
    if (!sent) return;
    this.pending.set(id, async (value) => {
      this.pending.delete(id);
      // Bot fermato o scollegato: tutte le attese si chiudono con "", che non è il pulsante Annulla.
      if (value !== "u") return;
      const fresh = await store.loadChat(chat.id).catch(() => null);
      // Se la memoria è cambiata dopo, da Telegram non si sovrascrive: si annulla dall'app.
      const undone = fresh ? await undoMemoryTurn(fresh, turnId!, async () => false).catch(() => null) : null;
      if (undone) {
        await store.saveChat(undone);
        this.deps.updateChat(undone);
      }
      await this.api.editMessage(tgChat, sent.message_id, `${text}\n\n<b>${escapeHtml(undone ? t.memory.undone : t.telegram.undoMemoryFailed)}</b>`, { html: true })
        .catch(() => {});
    });
  }

  /** Approvazione: pulsanti in Telegram e finestra nell'app; vale la prima risposta. */
  private async confirm(tgChat: number, chatId: string, req: ConfirmRequest, signal: AbortSignal): Promise<boolean> {
    // "Approva sempre" non salta la memoria né i comandi distruttivi.
    if (autoApproved(chatId, req)) return true;
    const title = this.deps.get().chats.find((c) => c.id === chatId)?.title || t.chat.untitled;
    const id = this.nextId();
    const text = approvalMessage(req, title);
    let answer: ((ok: boolean) => void) | undefined;
    let fromPhone = false;
    const result = this.deps.confirm(req, { signal, handle: (fn) => (answer = fn) });
    // Già approvata (es. comando di sola lettura) o turno annullato: niente da chiedere al telefono.
    if (!answer) return result;
    const sent = await this.api.sendMessage(tgChat, text, {
      html: true,
      buttons: [[{ text: t.telegram.approve, callback_data: `p:${id}:y` }, { text: t.telegram.reject, callback_data: `p:${id}:n` }]],
    }).catch(() => null);
    this.pending.set(id, (v) => {
      fromPhone = true;
      answer?.(v === "y");
    });
    try {
      const ok = await result;
      if (sent) {
        const outcome = signal.aborted ? t.telegram.cancelled
          : fromPhone ? (ok ? t.telegram.approved : t.telegram.rejected)
          : (ok ? t.telegram.approvedInApp : t.telegram.rejectedInApp);
        await this.api.editMessage(tgChat, sent.message_id, `${text}\n\n<b>${escapeHtml(outcome)}</b>`, { html: true }).catch(() => {});
      }
      return ok;
    } finally {
      this.pending.delete(id);
    }
  }

  /** Domanda di ask_user: le opzioni come pulsanti, oppure una risposta scritta. */
  private askUser(tgChat: number, q: AskQuestion, signal?: AbortSignal): Promise<string> {
    const id = this.nextId();
    return new Promise<string>((resolve, reject) => {
      let messageId: number | undefined;
      const done = (text: string) => {
        signal?.removeEventListener("abort", cancel);
        this.pending.delete(id);
        if (this.pendingText === finish) this.pendingText = null;
        if (messageId) {
          void this.api.editMessage(tgChat, messageId, `<b>${escapeHtml(q.question)}</b>\n\n→ ${escapeHtml(text)}`, { html: true }).catch(() => {});
        }
      };
      const finish = (text: string) => {
        done(text);
        resolve(text);
      };
      const cancel = () => {
        done(t.telegram.cancelled);
        reject(new DOMException("Interrotto", "AbortError"));
      };
      if (signal?.aborted) return cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      this.pending.set(id, (v) => {
        if (!v) return cancel();
        if (v === "custom") {
          void this.reply(tgChat, t.chat.askOther);
          return;
        }
        const option = q.options[Number(v)];
        if (option) finish(option);
      });
      this.pendingText = finish;
      const buttons: TgButton[][] = q.options.map((o, i) => [{ text: o.slice(0, 60), callback_data: `p:${id}:${i}` }]);
      buttons.push([{ text: t.chat.askCustom, callback_data: `p:${id}:custom` }]);
      void this.api.sendMessage(tgChat, `<b>${escapeHtml(q.question)}</b>\n\n${escapeHtml(t.telegram.askHint)}`, { html: true, buttons })
        .then((m) => (messageId = m.message_id))
        .catch(cancel);
    });
  }

  /** Proposta del coordinatore (Multi Agent): Accetta o un solo agente. */
  private propose(tgChat: number, run: MultiRun, signal: AbortSignal): Promise<boolean> {
    const id = this.nextId();
    const list = run.tasks.map((task, i) => `${i + 1}. ${escapeHtml(task.title)}`).join("\n");
    return new Promise<boolean>((resolve, reject) => {
      signal.addEventListener("abort", () => {
        this.pending.delete(id);
        reject(new DOMException("Interrotto", "AbortError"));
      }, { once: true });
      void this.api.sendMessage(tgChat, `<b>${escapeHtml(t.multi.proposalTitle)}</b>\n\n${list}`, {
        html: true,
        buttons: [[{ text: t.telegram.accept, callback_data: `p:${id}:y` }, { text: t.telegram.single, callback_data: `p:${id}:n` }]],
      }).then((m) => {
        this.pending.set(id, (v) => {
          this.pending.delete(id);
          void this.api.editMessage(tgChat, m.message_id, `<b>${escapeHtml(t.multi.proposalTitle)}</b>\n\n${list}\n\n<b>${escapeHtml(v === "y" ? t.telegram.accepted : t.telegram.singleChosen)}</b>`, { html: true }).catch(() => {});
          resolve(v === "y");
        });
      }).catch(() => resolve(false));
    });
  }

  // ---------------------------------------------------------------- utilità

  /** Chat attiva della conversazione Telegram; se non c'è (o è stata eliminata) una nuova. */
  private async activeChat(): Promise<Chat> {
    const id = this.state.activeChat;
    // Prima la chat salvata: una bozza resta valida solo finché la chat non ha messaggi.
    const existing = id ? await store.loadChat(id).catch(() => null) : null;
    if (existing) {
      this.draft = null;
      return existing;
    }
    if (id && this.draft?.id === id) return this.draft;
    const now = Date.now();
    // Stesse impostazioni iniziali delle chat create nell'app (memoria e auto approvazione predefinite).
    this.draft = { id: store.newId(), title: "", messages: [], createdAt: now, updatedAt: now, ...store.chatDefaults(this.deps.get().config) };
    this.state.activeChat = this.draft.id;
    return this.draft;
  }

  private async saveChatPatch(chat: Chat, patch: Partial<Chat>): Promise<void> {
    const next = { ...chat, ...patch };
    this.deps.updateChat(next);
    if (!next.messages.length) this.draft = next;
    else {
      await store.saveChat(next);
      await this.deps.reloadChats();
    }
  }

  private async setModel(tgChat: number, chat: Chat, ref: string, quiet = false): Promise<void> {
    await this.saveChatPatch(chat, { model: ref });
    if (!quiet) await this.reply(tgChat, t.telegram.modelChanged(modelLabel(ref, this.deps.get().config)));
  }

  private async statusText(): Promise<string> {
    const snap = this.deps.get();
    const chat = await this.activeChat();
    const on = store.features(snap.config);
    const space = on.spaces ? snap.spaces.find((s) => s.id === chat.spaceId) : undefined;
    const assistant = on.assistants ? snap.assistants.find((a) => a.id === chatAssistantId(chat, space)) : undefined;
    const ref = normalizeRef(chat.model || assistant?.model || space?.model || snap.config.defaultModel || snap.models[0]?.ref || "", snap.models);
    return t.telegram.status({
      chat: chat.messages.length ? chat.title || t.chat.untitled : t.telegram.newChatName,
      working: snap.running.has(chat.id),
      model: ref ? modelLabel(ref, snap.config) : t.chat.noModelSelected,
      mode: chatMode(chat, snap.config),
      others: [...snap.running].filter((id) => id !== chat.id).length,
    });
  }

  /** Ferma il lavoro avviato da Telegram e le richieste in attesa. */
  private stopRemote(): void {
    const active = this.state.activeChat;
    if (active && this.deps.get().running.has(active)) this.deps.stop(active);
    for (const resolve of this.pending.values()) resolve("");
    this.pending.clear();
    this.pendingText = null;
  }

  private reply(chatId: number, text: string): Promise<void> {
    return this.api.sendMessage(chatId, text).then(() => {}, () => {});
  }

  private sendHtml(chatId: number, html: string): Promise<void> {
    // Se Telegram rifiuta l'HTML (tag non validi), si ripiega sul testo semplice.
    return this.api.sendMessage(chatId, html, { html: true }).then(
      () => {},
      () => this.api.sendMessage(chatId, html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")).then(() => {}, () => {}),
    );
  }

  private nextId(): string {
    return (++this.seq).toString(36);
  }

  private emitPairing(): void {
    this.emit({
      state: "pairing",
      bot: this.botName,
      code: this.code,
      link: `https://t.me/${this.botName}?start=${this.code}`,
      expiresAt: this.codeExpires,
      notice: this.notice || undefined,
    });
  }

  private emit(status: BotStatus): void {
    this.status = status;
    this.deps.onStatus(status);
  }

  get current(): BotStatus {
    return this.status;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
