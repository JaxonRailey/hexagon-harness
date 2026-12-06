import { t } from "../../i18n";
import { features, validateConfig, type TelegramState } from "../storage";
import type { HeadlessIo } from "../headless";
import { TelegramError, type SendOptions, type TgMessage, type TgUpdate } from "./api";
import { askButtons, botAlive, clearRequest, loadAnswer, newRequestId, outcomeText, parseAnswer, saveWaiting, splitMessage, type Answer, type Waiting } from "./outbox";

/** `hexagon telegram`: messaggio o richiesta di conferma alla chat abbinata (vedi `outbox.ts`). */

export interface TelegramJob {
  /** Testo del messaggio. */
  prompt: string;
  ask: boolean;
  /** Secondi di attesa della risposta. */
  timeout: number;
}

export const TELEGRAM_EXIT = { ok: 0, error: 1, rejected: 5, timeout: 6 } as const;

/** Le chiamate all'API usate qui (finte nei test). */
export interface TelegramClient {
  sendMessage(chatId: number, text: string, opts?: SendOptions): Promise<TgMessage>;
  editMessage(chatId: number, messageId: number, text: string, opts?: SendOptions): Promise<unknown>;
  getUpdates(offset: number | undefined, timeout: number): Promise<TgUpdate[]>;
  answerCallback(id: string, text?: string): Promise<unknown>;
}

export interface TelegramDeps {
  readConfig(): Promise<string | null>;
  readState(): Promise<TelegramState>;
  client(token: string): TelegramClient;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Attesa massima di una lettura di getUpdates mentre si aspetta la risposta. */
const POLL_SECONDS = 10;

export async function runTelegram(job: TelegramJob, io: HeadlessIo, deps: TelegramDeps): Promise<number> {
  const text = await deps.readConfig();
  let config;
  try {
    config = validateConfig(JSON.parse(text ?? "{}")).config;
  } catch (e) {
    io.err(`${t.cli.badConfig(String(e))}\n`);
    return TELEGRAM_EXIT.error;
  }
  if (!features(config).telegram) {
    io.err(`${t.cli.telegramDisabled}\n`);
    return TELEGRAM_EXIT.error;
  }
  const token = config.telegram?.token?.trim();
  const chatId = config.telegram?.chatId;
  if (!token) {
    io.err(`${t.cli.telegramOff}\n`);
    return TELEGRAM_EXIT.error;
  }
  if (!chatId) {
    io.err(`${t.cli.telegramUnpaired}\n`);
    return TELEGRAM_EXIT.error;
  }
  const api = deps.client(token);
  const parts = splitMessage(job.prompt.trimEnd());
  let id = "";
  try {
    if (!job.ask) {
      for (const part of parts) await api.sendMessage(chatId, part);
      return TELEGRAM_EXIT.ok;
    }
    id = newRequestId();
    for (const part of parts.slice(0, -1)) await api.sendMessage(chatId, part);
    const last = parts.at(-1)!;
    const sent = await api.sendMessage(chatId, last, { buttons: askButtons(id) });
    const waiting: Waiting = { id, text: last, chatId, messageId: sent.message_id };
    await saveWaiting(waiting);
    const answer = await waitAnswer(api, waiting, deps.now() + job.timeout * 1000, deps);
    if (!answer) {
      await api.editMessage(chatId, waiting.messageId, outcomeText(last, "timeout")).catch(() => {});
      io.err(`${t.cli.telegramTimeout(job.timeout)}\n`);
      return TELEGRAM_EXIT.timeout;
    }
    io.out(`${answer === "y" ? t.cli.telegramApproved : t.cli.telegramRejected}\n`);
    return answer === "y" ? TELEGRAM_EXIT.ok : TELEGRAM_EXIT.rejected;
  } catch (e) {
    // TelegramError non contiene mai il token.
    io.err(`${t.cli.telegramError(e instanceof Error ? e.message : String(e))}\n`);
    return TELEGRAM_EXIT.error;
  } finally {
    if (id) await clearRequest(id);
  }
}

/**
 * Aspetta il tocco su Approva o Rifiuta. Con l'app in ascolto la risposta arriva nel file scritto dall'app;
 * altrimenti si legge getUpdates senza far avanzare l'offset, così i messaggi per l'app restano dove sono.
 */
async function waitAnswer(api: TelegramClient, w: Waiting, deadline: number, deps: TelegramDeps): Promise<Answer | null> {
  while (deps.now() < deadline) {
    const fromApp = await loadAnswer(w.id);
    if (fromApp) return fromApp;
    if (await botAlive(deps.now())) {
      await deps.sleep(500);
      continue;
    }
    const seconds = Math.max(1, Math.min(POLL_SECONDS, Math.ceil((deadline - deps.now()) / 1000)));
    let updates: TgUpdate[];
    try {
      updates = await api.getUpdates((await deps.readState()).offset, seconds);
    } catch (e) {
      // 409: l'app ha appena ripreso ad ascoltare; la risposta arriverà dal suo file.
      if (e instanceof TelegramError && e.code === 409) {
        await deps.sleep(1000);
        continue;
      }
      throw e;
    }
    for (const u of updates) {
      const q = u.callback_query;
      const hit = parseAnswer(q?.data);
      if (!q || hit?.id !== w.id || q.message?.chat.id !== w.chatId) continue;
      await api.answerCallback(q.id).catch(() => {});
      await api.editMessage(w.chatId, w.messageId, outcomeText(w.text, hit.answer)).catch(() => {});
      return hit.answer;
    }
    // Aggiornamenti d'altro (messaggi per l'app): restano lì, quindi getUpdates risponderebbe subito.
    if (updates.length) await deps.sleep(1000);
  }
  return null;
}
