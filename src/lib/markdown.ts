import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { Marked } from "marked";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import dos from "highlight.js/lib/languages/dos";
import nginx from "highlight.js/lib/languages/nginx";
import powershell from "highlight.js/lib/languages/powershell";
import { markedHighlight } from "marked-highlight";
import markedKatex from "marked-katex-extension";
import "katex/dist/katex.min.css";

// Oltre al set comune di highlight.js: i linguaggi più frequenti su Windows e nei deploy.
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("dos", dos);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("powershell", powershell);

/** Linguaggi tra cui scegliere quando il blocco non ne indica uno valido. */
const AUTO_LANGUAGES = [
  "bash", "c", "cpp", "csharp", "css", "go", "java", "javascript", "json", "kotlin", "php", "powershell",
  "python", "ruby", "rust", "scss", "sql", "swift", "typescript", "xml", "yaml",
];
/** Sotto questa affidabilità è probabilmente testo normale (output, elenchi): meglio non colorarlo. */
const AUTO_MIN_RELEVANCE = 5;
/** Il riconoscimento prova ogni linguaggio a ogni parola in arrivo: oltre questa lunghezza si salta. */
const AUTO_MAX_LENGTH = 20_000;

/** Codice → HTML colorato. Senza un linguaggio valido prova a riconoscerlo. */
export function highlightCode(code: string, lang: string): string {
  if (hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang }).value;
  if (code.length <= AUTO_MAX_LENGTH) {
    const auto = hljs.highlightAuto(code, AUTO_LANGUAGES);
    if (auto.relevance >= AUTO_MIN_RELEVANCE) return auto.value;
  }
  return escapeHtml(code);
}

/** JSON prodotto dal modello o dagli strumenti → HTML colorato; null se il testo non è JSON valido. */
export function jsonHtml(text: string): string | null {
  let pretty: string;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
  return DOMPurify.sanitize(highlightCode(pretty, "json"));
}

/** Blocco di codice con linguaggio; se manca la chiusura arriva fino in fondo (output ancora in arrivo). */
const FENCE = /^```(\w+)[ \t]*\n([\s\S]*?)(^```[ \t]*$|$(?![\s\S]))/gm;

/** Output in Markdown con blocchi di codice (es. strumenti MCP) → HTML colorato; null se non ne contiene. */
export function fencedHtml(text: string): string | null {
  let html = "";
  let at = 0;
  for (const m of text.matchAll(FENCE)) {
    html += highlightCode(text.slice(at, m.index), "markdown");
    html += escapeHtml(`\`\`\`${m[1]}\n`) + highlightCode(m[2], m[1]) + escapeHtml(m[3]);
    at = m.index + m[0].length;
  }
  return at ? DOMPurify.sanitize(html + highlightCode(text.slice(at), "markdown")) : null;
}

const marked = new Marked(
  markedHighlight({
    emptyLangClass: "hljs",
    langPrefix: "hljs language-",
    highlight(code, lang) {
      // I diagrammi Mermaid restano testo: li disegna il componente dopo lo streaming.
      if (lang === "mermaid") return escapeHtml(code);
      return highlightCode(code, lang);
    },
  }),
  markedKatex({ throwOnError: false, nonStandard: true }),
  { gfm: true, breaks: true },
);

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Molti modelli scrivono le formule come \( … \) e \[ … \]: le converte in $ … $ e $$ … $$,
 * senza toccare i blocchi e le porzioni di codice.
 */
export function normalizeMath(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => `$${m.trim()}$`);
    })
    .join("");
}

/**
 * Il modello scrive testo, non interfaccia: niente moduli e aree cliccabili (porterebbero la finestra su un altro sito),
 * pulsanti finti o fogli di stile (cambierebbero l'app). Gli stili in linea restano (servono a KaTeX): i riquadri
 * a tutto schermo li trattiene `contain` su `.markdown` (styles.css).
 */
const FORBID_TAGS = ["style", "form", "button", "textarea", "select", "option", "map", "area", "dialog"];

/** Markdown → HTML sicuro (il testo arriva dal modello, quindi va sempre ripulito). */
export function renderMarkdown(text: string): string {
  const html = marked.parse(normalizeMath(text), { async: false });
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true, svg: true }, FORBID_TAGS, FORBID_ATTR: ["action", "formaction"] });
}

let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
let diagramCounter = 0;

/** Disegna i blocchi ```mermaid presenti nel contenitore (caricando Mermaid solo se serve). */
export async function renderDiagrams(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];
  if (!blocks.length) return;
  mermaidReady ??= import("mermaid").then((m) => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    // Etichette come testo SVG (non HTML in foreignObject), così sopravvivono a DOMPurify.
    m.default.initialize({
      startOnLoad: false,
      theme: dark ? "dark" : "neutral",
      securityLevel: "strict",
      fontFamily: "Inter Variable, sans-serif",
      htmlLabels: false,
      flowchart: { htmlLabels: false },
    });
    return m.default;
  });
  const mermaid = await mermaidReady;
  for (const code of blocks) {
    const pre = code.parentElement!;
    try {
      const { svg } = await mermaid.render(`diagram-${++diagramCounter}`, code.textContent ?? "");
      const figure = document.createElement("div");
      figure.className = "diagram";
      figure.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true } });
      (pre.closest(".code-wrap") ?? pre).replaceWith(figure);
    } catch {
      // Diagramma non valido: resta visibile il codice.
    }
  }
}
