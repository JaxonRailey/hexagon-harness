import { useLayoutEffect, useMemo, useRef, type MouseEvent } from "react";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { renderDiagrams, renderMarkdown } from "../lib/markdown";

/** Link (aperti nel browser di sistema, non dentro l'app) e pulsanti "Copia" dei blocchi di codice. */
function onMarkdownClick(e: MouseEvent<HTMLDivElement>) {
  const target = e.target as HTMLElement;
  const copy = target.closest<HTMLButtonElement>(".code-copy");
  if (copy) {
    const code = copy.closest(".code-wrap")?.querySelector("code")?.textContent ?? "";
    void navigator.clipboard.writeText(code).then(() => {
      copy.textContent = t.chat.copied;
      setTimeout(() => (copy.textContent = t.chat.copy), 1500);
    });
    return;
  }
  const a = target.closest("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^(https?:|mailto:)/i.test(href)) void backend().then((b) => b.openUrl(href));
}

/** Aggiunge intestazione con linguaggio e "Copia" ai blocchi di codice e rende scorrevoli le tabelle. */
function enhance(root: HTMLElement) {
  root.querySelectorAll("pre").forEach((pre) => {
    if (pre.parentElement?.classList.contains("code-wrap")) return;
    const lang = pre.querySelector("code")?.className.match(/language-(\S+)/)?.[1] ?? "";
    const wrap = document.createElement("div");
    wrap.className = "code-wrap";
    const head = document.createElement("div");
    head.className = "code-head";
    const label = document.createElement("span");
    label.textContent = lang === "plaintext" ? "" : lang;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.textContent = t.chat.copy;
    head.append(label, button);
    pre.replaceWith(wrap);
    wrap.append(head, pre);
  });
  root.querySelectorAll("table").forEach((table) => {
    if (table.parentElement?.classList.contains("table-scroll")) return;
    const wrap = document.createElement("div");
    wrap.className = "table-scroll";
    table.replaceWith(wrap);
    wrap.append(table);
  });
}

/** Testo Markdown renderizzato (sempre sanificato da renderMarkdown). `compact` toglie i margini esterni (bolle, domande). */
export function MarkdownContent({ text, streaming = false, compact = false }: { text: string; streaming?: boolean; compact?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(text), [text]);
  useLayoutEffect(() => {
    if (!ref.current) return;
    enhance(ref.current);
    // I diagrammi si disegnano a risposta completa, per non ridisegnarli a ogni parola.
    if (!streaming) void renderDiagrams(ref.current);
  }, [html, streaming]);
  return <div ref={ref} className={"markdown" + (compact ? " markdown-compact" : "")} onClick={onMarkdownClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
