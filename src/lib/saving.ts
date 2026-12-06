import { pick } from "../i18n";
import type { ToolSpec } from "./llm";

/**
 * Risultati degli strumenti puliti senza perdere informazioni: colori e avanzamenti dei terminali, spazi del JSON,
 * metadati degli schemi. Un risultato lungo resta recuperabile per intero (`ResultStore`).
 */

/** Toglie dallo schema ciò che al modello non serve ($schema, title): i vincoli restano tutti. */
export function slimSchema(schema: unknown, properties = false): unknown {
  if (Array.isArray(schema)) return schema.map((s) => slimSchema(s));
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    // Dentro «properties» le chiavi sono nomi di parametri, non parole dello schema.
    if (!properties && (key === "$schema" || (key === "title" && typeof value === "string"))) continue;
    // Valori, non schemi: restano com'erano.
    const literal = !properties && (key === "enum" || key === "const" || key === "default" || key === "examples");
    out[key] = literal ? value : slimSchema(value, !properties && (key === "properties" || key === "$defs" || key === "definitions" || key === "patternProperties"));
  }
  return out;
}

/** JSON senza spazi; il testo che non è JSON resta com'è. Anche i numeri grandi: si tocca solo se il valore non cambia. */
export function compactJson(text: string): string {
  if (!/^\s*[[{]/.test(text) || !/\n\s/.test(text)) return text;
  try {
    const json = JSON.stringify(JSON.parse(text));
    // Numeri oltre la precisione di JavaScript (es. id a 64 bit) verrebbero arrotondati.
    return /\d{16,}|\d[eE.]\d{15,}|\d[eE]\+?\d{3,}/.test(text) ? text : json;
  } catch {
    return text;
  }
}

/** Output di un terminale senza colori, avanzamenti riscritti e righe ripetute. */
export function cleanOutput(text: string): string {
  const lines = text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r+\n/g, "\n")
    .split("\n")
    .map((l) => l.slice(l.lastIndexOf("\r") + 1).trimEnd());
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let end = i + 1;
    while (end < lines.length && lines[end] === lines[i]) end++;
    const n = end - i;
    out.push(lines[i]);
    if (n > 2) out.push(...(lines[i] ? [`[riga ripetuta ${n} volte]`] : [""]));
    else if (n === 2) out.push(lines[i]);
    i = end;
  }
  return out.join("\n");
}

/** Inizio e, soprattutto, fine di un output lungo. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max / 4);
  return `${text.slice(0, head)}\n${pick(`[… ${text.length - max} caratteri omessi: se servono, ripeti filtrando l'output]`, `[… ${text.length - max} characters omitted: if needed, repeat filtering the output]`)}\n${text.slice(head - max)}`;
}

/** Risultato lungo conservato per il turno, da leggere a pezzi con read_result. */
export class ResultStore {
  private items = new Map<number, string>();
  // Parte da un numero casuale: un id citato in un turno passato non deve trovare un altro risultato.
  private next = 1000 + Math.floor(Math.random() * 1e9);

  /** Testo da mandare al modello: l'inizio, e come avere il resto. */
  keep(text: string, max: number): string {
    if (text.length <= max) return text;
    const id = this.next++;
    this.items.set(id, text);
    return pick(`${text.slice(0, max)}\n\n[… ${max} di ${text.length} caratteri. Per il resto: read_result con id ${id} e query (testo da cercare) oppure offset ${max}]`, `${text.slice(0, max)}\n\n[… ${max} of ${text.length} characters. For the rest: read_result with id ${id} and query (text to search) or offset ${max}]`);
  }

  read(id: number, query: string, offset: number, max: number): string {
    const text = this.items.get(id);
    if (text === undefined) throw new Error(pick("Risultato non più disponibile: ripeti la chiamata che l'ha prodotto.", "Result no longer available: repeat the call that produced it."));
    if (!query) {
      const end = Math.min(text.length, offset + max);
      return text.slice(offset, end) + (end < text.length ? pick(`\n\n[… fino a ${end} di ${text.length}: continua con offset ${end}]`, `\n\n[… up to ${end} of ${text.length}: continue with offset ${end}]`) : "");
    }
    const lower = text.toLowerCase();
    const q = query.toLowerCase();
    const parts: string[] = [];
    let size = 0;
    let last = -1;
    let at = lower.indexOf(q);
    for (; at !== -1 && size < max; at = lower.indexOf(q, Math.max(at + q.length, last))) {
      const from = Math.max(last, at - 300, 0);
      last = Math.min(text.length, at + 700);
      parts.push(`[${from}] ${text.slice(from, last)}`);
      size += last - from;
    }
    if (!parts.length) return pick("Nessun risultato.", "No results.");
    return parts.join("\n…\n") + (at !== -1 ? pick("\n\n[… altre corrispondenze: usa una query più precisa]", "\n\n[… more matches: use a more precise query]") : "");
  }
}

/** Oltre questa dimensione gli schemi MCP non si mandano a ogni passaggio: il modello li chiede quando servono. */
export const DEFER_OVER = 16_000;

export function shouldDefer(specs: ToolSpec[]): boolean {
  return JSON.stringify(specs).length > DEFER_OVER;
}

/** Catalogo breve degli strumenti: nome e inizio della descrizione. */
export function catalog(specs: ToolSpec[]): string {
  return specs
    .map(({ function: f }) => `${f.name}: ${f.description.replace(/^\[MCP [^\]]*\] /, "").replace(/\s+/g, " ").slice(0, 70)}`)
    .join("\n");
}
