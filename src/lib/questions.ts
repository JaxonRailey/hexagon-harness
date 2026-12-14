import { pick } from "../i18n";

export interface AskQuestion {
  question: string;
  options: string[];
}

export const ASK_TOOL = "ask_user";

const marker = /^(?:[-*+•]|\*{0,2}\(?(?:[a-z]|\d{1,2})[).:]\*{0,2})\s+/i;
const custom = /^(?:altro|altra risposta|personalizzat[ao]|risposta (?:libera|personalizzata)|other|custom(?: answer| response)?|write your own)(?:\s*[:(—-].*)?[.…]*$/i;

function choices(raw: unknown[]) {
  const values = new Map<string, string>();
  for (const item of raw) {
    const value = typeof item === "string" ? item : (item as { label?: unknown })?.label;
    if (typeof value !== "string") continue;
    const label = value.trim().replace(/^\*\*(.+)\*\*$/, "$1").trim();
    if (!label || custom.test(label)) continue;
    const key = label.toLowerCase();
    if (!values.has(key)) values.set(key, label);
  }
  return [...values.values()];
}

/** Riconosce una domanda con un elenco esplicito, senza interpretare il codice o normali paragrafi. */
export function suggestedQuestion(text: string): AskQuestion | undefined {
  if (!text.includes("?") || /^[ \t]*(?:\x60{3}|~~~)/m.test(text)) return;
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return;
  const inline = lines.at(-1)!.match(/^(.+?\?[*_]*)\s+(.+)$/);
  if (inline) {
    const alternatives = inline[2].split(/\s+(?=\*{0,2}\(?(?:[a-z]|\d{1,2})[).]\*{0,2}\s+)/i);
    if (alternatives.length >= 2 && alternatives.every(o => marker.test(o))) {
      lines.splice(-1, 1, inline[1], ...alternatives);
    } else {
      const parts = inline[2].split(/\s+[|/]\s+/);
      if (parts.length >= 2 && parts.every(o => o.length <= 100)) lines.splice(-1, 1, inline[1], ...parts.map(o => "- " + o));
    }
  }
  const end = lines.at(-1)!;
  const preference = end.match(/^(?:preferisci|scegli|do you prefer|would you prefer|which do you prefer:?)\s+([^?!:]{1,240})\?$/i);
  if (preference) {
    const options = choices(preference[1].split(/,?\s+(?:o|oppure|or)\s+|,\s+/i));
    if (options.length >= 2 && options.every(option => option.length <= 80)) return { question: text.trim(), options };
  }
  const trailing = /\?[*_]*$/.test(end) && !marker.test(end);
  if (trailing) lines.pop();
  const items: string[] = [];
  while (lines.length && marker.test(lines.at(-1)!)) {
    const item = lines.pop()!.replace(marker, "").replace(/^\[ \]\s*/, "");
    if (item.length > 300 || item.includes("?") || items.length >= 12) return;
    items.unshift(item);
  }
  if (items.length < 2) return;
  if (!trailing && /^(?:opzioni|risposte|options|choices|answers):$/i.test(lines.at(-1) ?? "")) lines.pop();
  if (!trailing && !/\?[*_]*$/.test(lines.at(-1) ?? "")) return;
  if (trailing) {
    if (!/(?:quale|quali|scegli|preferisci|vuoi|which|prefer|choose|would you like)/i.test(end)) return;
    lines.push(end);
  }
  const options = choices(items);
  if (!options.length) return;
  return { question: lines.join("\n\n"), options };
}

export function parseAsk(args: Record<string, unknown>): AskQuestion {
  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (!question) throw new Error(pick("Parametro «question» mancante", "Missing parameter \"question\""));
  const raw = args.options ?? args.choices;
  const options = choices(Array.isArray(raw) ? raw : typeof raw === "string"
    ? raw.split(/\r?\n/).map(o => o.trim().replace(marker, "")) : []);
  const embedded = suggestedQuestion(question);
  return { question: embedded?.question ?? question, options: options.length ? options : embedded?.options ?? [] };
}

interface Pending extends AskQuestion {
  id: number;
  resolve(text: string): void;
}

// Le richieste restano disponibili anche navigando tra chat e impostazioni.
const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
let sequence = 0;
const notify = () => listeners.forEach(fn => fn());

export function watchQuestions(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const pendingQuestion = (chatId: string) => pending.get(chatId);

export function waitForAnswer(chatId: string, q: AskQuestion, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (pending.has(chatId)) throw new Error(pick("Domanda già in attesa.", "A question is already pending."));
    const clear = () => {
      signal?.removeEventListener("abort", cancel);
      pending.delete(chatId);
      notify();
    };
    const cancel = () => {
      clear();
      reject(new DOMException(pick("Interrotto", "Interrupted"), "AbortError"));
    };
    const request: Pending = { ...q, id: ++sequence, resolve(text) {
      if (!text.trim() || pending.get(chatId) !== request) return;
      clear();
      resolve(text.trim());
    } };
    pending.set(chatId, request);
    signal?.addEventListener("abort", cancel, { once: true });
    notify();
  });
}
