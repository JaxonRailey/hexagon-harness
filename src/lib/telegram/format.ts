import { t } from "../../i18n";
import type { ConfirmRequest } from "../../types";
import { isDestructive } from "../danger";
import { memoryQuestion } from "../memory";

/** Limite di Telegram per un messaggio (4096), con margine per i tag HTML. */
export const MAX_MESSAGE = 4000;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Testo normale (non codice): grassetto, corsivo, codice in linea e titoli nell'HTML di Telegram. */
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/^\s{0,3}#{1,6}\s+(.+)$/gm, "<b>$1</b>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label: string, url: string) => `<a href="${url.replace(/"/g, "&quot;")}">${label}</a>`);
}

/**
 * Markdown della risposta → blocchi di HTML di Telegram, ognuno entro `max` caratteri.
 * I blocchi di codice diventano `<pre>`; uno troppo lungo si divide in più `<pre>`.
 */
export function toTelegram(markdown: string, max = MAX_MESSAGE): string[] {
  const pieces: string[] = [];
  const parts = markdown.split(/^```[^\n]*\n?/m);
  parts.forEach((part, i) => {
    if (!part.trim()) return;
    if (i % 2 === 1) {
      for (const chunk of split(part.replace(/\n$/, ""), max - 11)) pieces.push(`<pre>${escapeHtml(chunk)}</pre>`);
    } else {
      // Si divide il testo grezzo e poi si converte: i tag non restano mai aperti fra due messaggi.
      for (const chunk of split(part.trim(), Math.floor(max / 1.3))) pieces.push(inline(chunk));
    }
  });
  // Pezzi piccoli consecutivi si uniscono in un solo messaggio.
  const out: string[] = [];
  for (const p of pieces) {
    const last = out.length - 1;
    if (last >= 0 && out[last].length + p.length + 2 <= max) out[last] += "\n\n" + p;
    else out.push(p);
  }
  return out;
}

/** Divide un testo in parti di al massimo `max` caratteri, preferendo gli a capo e gli spazi. */
export function split(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^[\n ]/, "");
  }
  if (rest) out.push(rest);
  return out;
}

/** Messaggio di una richiesta di approvazione (HTML). */
export function approvalMessage(req: ConfirmRequest, chatTitle: string): string {
  const who = req.agent ? ` (${escapeHtml(req.agent)})` : "";
  const head = `<b>${escapeHtml(t.telegram.approvalTitle)}</b>${who}\n<i>${escapeHtml(chatTitle)}</i>\n\n`;
  const warning = req.kind === "command" && isDestructive(req.command) ? `⚠️ ${escapeHtml(t.confirm.destructive)}\n\n` : "";
  if (req.kind === "command") return head + `${warning}${escapeHtml(t.telegram.approvalCommand)}\n<pre>${escapeHtml(cut(req.command, 3000))}</pre>`;
  if (req.kind === "write") {
    const what = req.before === null ? t.telegram.approvalNewFile : t.telegram.approvalEdit;
    return head + `${escapeHtml(what)} <code>${escapeHtml(req.path)}</code>\n<pre>${escapeHtml(cut(req.after, 2500))}</pre>`;
  }
  if (req.kind === "memory") {
    const before = req.previous ? `<s>${escapeHtml(req.previous)}</s>\n` : "";
    return head + `${escapeHtml(memoryQuestion(req))}\n\n${before}<i>${escapeHtml(req.text)}</i>`;
  }
  return head + escapeHtml(t.notify.mcp(req.server, req.tool)) + `\n<pre>${escapeHtml(cut(JSON.stringify(req.args, null, 2), 2500))}</pre>`;
}

function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "\n…" : text;
}
