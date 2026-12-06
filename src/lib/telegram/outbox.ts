import { t } from "../../i18n";
import { backend } from "../backend";
import type { TgButton } from "./api";

/**
 * Richieste di conferma di `hexagon telegram --ask`, condivise fra la riga di comando e l'app.
 *
 * Il messaggio lo manda sempre la riga di comando. Le risposte ai pulsanti invece arrivano solo con
 * getUpdates, che Telegram concede a un lettore alla volta: se l'app è aperta con il bot collegato
 * (battito recente in `bot.json`) la risposta la riceve l'app e la scrive in `<id>.res.json`;
 * altrimenti la riga di comando legge da sola, senza confermare gli aggiornamenti degli altri.
 * Tutto passa da file nella cartella dati: nessuna porta di rete in ascolto.
 */
export const OUTBOX = "telegram-cli";
const HEARTBEAT = `${OUTBOX}/bot.json`;
/** Ogni quanto il bot dell'app segnala di essere in ascolto. */
export const HEARTBEAT_EVERY = 5_000;
/** Battito più vecchio di così: l'app è chiusa o il bot è spento. */
const ALIVE_WITHIN = 15_000;
/** Limite di Telegram per il testo di un messaggio. */
export const MAX_MESSAGE = 4096;

/** Richiesta in attesa di risposta: testo e messaggio con i pulsanti, per aggiornarlo dopo. */
export interface Waiting {
  id: string;
  text: string;
  chatId: number;
  messageId: number;
}

export type Answer = "y" | "n";

const waitFile = (id: string) => `${OUTBOX}/${id}.wait.json`;
const resultFile = (id: string) => `${OUTBOX}/${id}.res.json`;

/** Id della richiesta: lettere e cifre, così resta valido nel nome dei file e nei dati dei pulsanti. */
export function newRequestId(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function askButtons(id: string): TgButton[][] {
  return [[{ text: t.telegram.approve, callback_data: `x:${id}:y` }, { text: t.telegram.reject, callback_data: `x:${id}:n` }]];
}

/** "x:<id>:y" → { id, answer }; null per gli altri pulsanti. */
export function parseAnswer(data: string | undefined): { id: string; answer: Answer } | null {
  const m = /^x:([0-9a-f]{1,32}):([yn])$/.exec(data ?? "");
  return m ? { id: m[1], answer: m[2] as Answer } : null;
}

/** Testo del messaggio dopo la risposta (i pulsanti spariscono). */
export function outcomeText(text: string, outcome: Answer | "timeout"): string {
  const line = outcome === "y" ? t.telegram.cliApproved : outcome === "n" ? t.telegram.cliRejected : t.telegram.cliTimeout;
  return `${text}\n\n${line}`.slice(0, MAX_MESSAGE);
}

/** Divide un testo lungo in messaggi da al massimo `max` caratteri, possibilmente a fine riga. */
export function splitMessage(text: string, max = MAX_MESSAGE): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = rest.lastIndexOf("\n", max);
    const at = cut > max / 2 ? cut : max;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, "");
  }
  if (rest || !parts.length) parts.push(rest);
  return parts;
}

async function readJson<T>(path: string): Promise<T | null> {
  const text = await (await backend()).read(null, path).catch(() => null);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Il bot dell'app segnala di essere in ascolto. */
export async function beat(now = Date.now()): Promise<void> {
  await (await backend()).write(null, HEARTBEAT, JSON.stringify({ at: now }));
}

/** L'app è aperta con il bot in ascolto? */
export async function botAlive(now = Date.now()): Promise<boolean> {
  const hb = await readJson<{ at?: number }>(HEARTBEAT);
  return typeof hb?.at === "number" && Math.abs(now - hb.at) < ALIVE_WITHIN;
}

export async function saveWaiting(w: Waiting): Promise<void> {
  await (await backend()).write(null, waitFile(w.id), JSON.stringify(w));
}

export function loadWaiting(id: string): Promise<Waiting | null> {
  return readJson<Waiting>(waitFile(id));
}

/** Scritto dall'app quando riceve la risposta. */
export async function saveAnswer(id: string, answer: Answer): Promise<void> {
  const b = await backend();
  await b.write(null, resultFile(id), JSON.stringify({ answer }));
  await b.remove(null, waitFile(id)).catch(() => {});
}

export async function loadAnswer(id: string): Promise<Answer | null> {
  const r = await readJson<{ answer?: string }>(resultFile(id));
  return r?.answer === "y" || r?.answer === "n" ? r.answer : null;
}

/** Toglie i file della richiesta: dopo, un tocco sui pulsanti non vale più. */
export async function clearRequest(id: string): Promise<void> {
  const b = await backend();
  await Promise.all([waitFile(id), resultFile(id)].map((p) => b.remove(null, p).catch(() => {})));
}
