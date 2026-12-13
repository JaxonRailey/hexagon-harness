import { t, pick } from "../i18n";
import type { Chat, ChatMessage, ChatSummaryBlock, ProviderConfig } from "../types";
import { budgetStream, type BudgetMeter } from "./budgetMeter";

export const DEFAULT_CONTEXT_WINDOW = 128_000;
/** Oltre questa soglia la conversazione viene compattata prima del prossimo invio. */
export const AUTO_COMPACT_AT = 0.85;
/** Messaggi più recenti lasciati interi dopo la compattazione. */
const KEEP_RECENT = 6;

/** Quanto è piena la finestra di contesto (0-1), dall'ultima risposta con dati sui token. */
export function contextFill(chat: Chat, window: number): { used: number; ratio: number } | null {
  const last = [...chat.messages].reverse().find((m) => m.role === "assistant" && m.usage?.context);
  if (!last?.usage?.context || window <= 0) return null;
  // Dopo una compattazione il dato è vecchio: si saprà alla prossima risposta.
  if (chat.summary && chat.summary.at > last.createdAt) return null;
  return { used: last.usage.context, ratio: last.usage.context / window };
}

/**
 * Indice dell'ultimo messaggio da riassumere: si taglia prima di un messaggio dell'utente,
 * così nessuna chiamata a strumento resta separata dal suo risultato. -1 se non c'è abbastanza da riassumere.
 */
export function compactBoundary(messages: ChatMessage[], keep = KEEP_RECENT): number {
  for (let i = messages.length - keep; i > 0; i--) {
    if (messages[i]?.role === "user") return i - 1;
  }
  return -1;
}

/** Inizio e fine di un testo lungo: in un output contano entrambi. */
function ends(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max / 2)}\n[…]\n${text.slice(-max / 2)}` : text;
}

function transcript(messages: ChatMessage[]): string {
  return messages
    .map((m) => {
      const images = m.images?.length ? ` [immagini: ${m.images.map((i) => i.name).join(", ")}]` : "";
      if (m.role === "user") return pick(`UTENTE: ${m.content}${m.attachments?.length ? ` [file allegati: ${m.attachments.map((a) => a.path).join(", ")}]` : ""}${images}`, `USER: ${m.content}${m.attachments?.length ? ` [attached files: ${m.attachments.map((a) => a.path).join(", ")}]` : ""}${images}`);
      if (m.role === "tool") return pick(`RISULTATO ${m.toolName ?? "strumento"}: ${ends(m.content, 1500)}`, `RESULT ${m.toolName ?? "tool"}: ${ends(m.content, 1500)}`);
      const calls = m.toolCalls?.map((c) => `${c.name}(${c.arguments.slice(0, 300)})`).join(", ");
      return `ASSISTENTE: ${m.content}${calls ? `\n[strumenti: ${calls}]` : ""}`;
    })
    .join("\n\n");
}

const SUMMARY_PROMPT = t.prompt.summary;

/** Riassume i messaggi più vecchi; quelli recenti restano interi. */
export async function compactChat(chat: Chat, provider: ProviderConfig, model: string, signal?: AbortSignal, meter?: BudgetMeter): Promise<Chat> {
  const boundary = compactBoundary(chat.messages);
  if (boundary < 0) throw new Error(t.chat.compactTooShort);
  const start = chat.summary ? chat.messages.findIndex((m) => m.id === chat.summary!.upToId) + 1 : 0;
  if (boundary < start) throw new Error(t.prompt.noNewMessages);

  const previous = chat.summary ? t.prompt.summaryPrevious(chat.summary.text) : "";
  let text = "";
  for await (const delta of budgetStream(
    provider,
    {
      model,
      messages: [
        { role: "system", content: SUMMARY_PROMPT },
        { role: "user", content: previous + transcript(chat.messages.slice(start, boundary + 1)) },
      ],
    },
    signal,
    meter,
  )) {
    if (delta.content) text += delta.content;
  }
  if (!text.trim()) throw new Error(t.prompt.noSummary);
  const summary: ChatSummaryBlock = { text: text.trim(), upToId: chat.messages[boundary].id, at: Date.now() };
  return { ...chat, summary, updatedAt: Date.now() };
}
