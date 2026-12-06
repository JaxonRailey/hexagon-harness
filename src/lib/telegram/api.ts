import { pick } from "../../i18n";
import { backend } from "../backend";

let base: Promise<string> | undefined;

/**
 * Indirizzo dell'API. Per le prove con il server finto (`npm run mock-telegram`): `VITE_TELEGRAM_API` con
 * `npm run dev`, `HEXAGON_TELEGRAM_API` con le build di debug dell'app (comando `telegram_api_base`).
 */
function apiBase(): Promise<string> {
  return (base ??= (async () => {
    if (import.meta.env.DEV && import.meta.env.VITE_TELEGRAM_API) return import.meta.env.VITE_TELEGRAM_API as string;
    if ((await backend()).desktop) {
      const { invoke } = await import("@tauri-apps/api/core");
      const url = await invoke<string | null>("telegram_api_base").catch(() => null);
      if (url) return url;
    }
    return "https://api.telegram.org";
  })());
}

export interface TgUser {
  id: number;
  first_name: string;
  username?: string;
}

export interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
}

export interface TgCallback {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

export type TgButton = { text: string; callback_data: string };

export interface SendOptions {
  /** Testo in HTML di Telegram (b, i, code, pre); senza, testo semplice. */
  html?: boolean;
  buttons?: TgButton[][];
}

/** Errore dell'API: il messaggio non contiene mai il token. */
export class TelegramError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

/** Toglie il token da qualunque testo (URL negli errori di rete). */
export function hideToken(text: string, token: string): string {
  return token ? text.split(token).join("***") : text;
}

/** Client minimo dell'API dei bot, sopra `backend().fetch` (nell'app desktop non ha limiti CORS). */
export class TelegramApi {
  constructor(private readonly token: string) {}

  async call<T>(method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await (await backend()).fetch(`${await apiBase()}/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      const text = e instanceof Error ? e.message : String(e);
      throw new TelegramError(pick(`Telegram non raggiungibile: ${hideToken(text, this.token)}`, `Telegram unreachable: ${hideToken(text, this.token)}`));
    }
    const data = (await res.json().catch(() => null)) as { ok: boolean; result?: T; description?: string } | null;
    if (!data?.ok) {
      if (res.status === 401 || res.status === 404) throw new TelegramError(pick("Token del bot non valido.", "Invalid bot token."), res.status);
      throw new TelegramError(`Telegram: ${hideToken(data?.description ?? pick(`errore ${res.status}`, `error ${res.status}`), this.token)}`, res.status);
    }
    return data.result as T;
  }

  getMe() {
    return this.call<TgUser>("getMe");
  }

  getUpdates(offset: number | undefined, timeout: number, signal?: AbortSignal) {
    return this.call<TgUpdate[]>("getUpdates", { offset, timeout, allowed_updates: ["message", "callback_query"] }, signal);
  }

  sendMessage(chatId: number, text: string, opts: SendOptions = {}) {
    return this.call<TgMessage>("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: opts.html ? "HTML" : undefined,
      reply_markup: opts.buttons ? { inline_keyboard: opts.buttons } : undefined,
      link_preview_options: { is_disabled: true },
    });
  }

  /** Cambia testo e pulsanti di un messaggio (senza `buttons` i pulsanti spariscono). */
  editMessage(chatId: number, messageId: number, text: string, opts: SendOptions = {}) {
    return this.call<unknown>("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: opts.html ? "HTML" : undefined,
      reply_markup: { inline_keyboard: opts.buttons ?? [] },
      link_preview_options: { is_disabled: true },
    });
  }

  answerCallback(id: string, text?: string) {
    return this.call<unknown>("answerCallbackQuery", { callback_query_id: id, text });
  }

  typing(chatId: number) {
    return this.call<unknown>("sendChatAction", { chat_id: chatId, action: "typing" });
  }

  setCommands(commands: { command: string; description: string }[]) {
    return this.call<unknown>("setMyCommands", { commands });
  }
}
