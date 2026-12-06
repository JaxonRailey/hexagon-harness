import type { KnowledgeChunk, KnowledgeDoc, Source } from "../types";
import { newId } from "./storage";

const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 200;

export const SUPPORTED_EXTENSIONS = [
  ".txt", ".md", ".markdown", ".csv", ".json", ".html", ".htm", ".xml", ".yaml", ".yml",
  ".log", ".pdf", ".docx", ".js", ".ts", ".py", ".java", ".cs", ".php", ".css", ".sql",
];

function extension(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i).toLowerCase();
}

export async function pdfText(data: ArrayBuffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const pdf = await pdfjs.getDocument({ data }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const content = await (await pdf.getPage(p)).getTextContent();
    pages.push(content.items.map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : " ") : "")).join(""));
  }
  return pages.join("\n\n");
}

export async function docxText(data: ArrayBuffer): Promise<string> {
  const mammoth = await import("mammoth/mammoth.browser.js");
  const result = await mammoth.extractRawText({ arrayBuffer: data });
  return result.value;
}

function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style").forEach((el) => el.remove());
  return doc.body.textContent ?? "";
}

/** Estrae il testo da un file caricato dall'utente. */
export async function extractText(file: File): Promise<string> {
  const ext = extension(file.name);
  if (ext === ".pdf") return pdfText(await file.arrayBuffer());
  if (ext === ".docx") return docxText(await file.arrayBuffer());
  const text = await file.text();
  if (ext === ".html" || ext === ".htm") return htmlText(text);
  return text;
}

/** Divide il testo in parti sovrapposte, preferendo i confini di paragrafo e di frase. */
export function chunkText(text: string, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): KnowledgeChunk[] {
  const clean = text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const chunks: KnowledgeChunk[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(". "), window.lastIndexOf("\n"));
      if (cut > size * 0.5) end = start + cut + 1;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push({ i: chunks.length, text: piece });
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

export async function buildDoc(file: File): Promise<KnowledgeDoc> {
  const text = await extractText(file);
  const chunks = chunkText(text);
  if (!chunks.length) throw new Error(`Nessun testo trovato in «${file.name}».`);
  return { id: newId(), name: file.name, size: file.size, addedAt: Date.now(), chunks };
}

// ---------------------------------------------------------------- ricerca BM25

const stripAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

const STOPWORDS = new Set(
  stripAccents("il lo la i gli le un uno una di a da in con su per tra fra e o ma se che chi cui non come più " +
    "del dello della dei degli delle al allo alla ai agli alle dal dallo dalla dai dagli dalle nel nello " +
    "nella nei negli nelle sul sullo sulla sui sugli sulle è sono ha hanno questo questa quello quella " +
    "the a an of to in on for and or is are was be with as by at from this that it")
    .split(" "),
);

export function tokenize(text: string): string[] {
  return stripAccents(text.toLowerCase())
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Restituisce le parti più pertinenti alla domanda, numerate come fonti. */
export function searchDocs(docs: KnowledgeDoc[], query: string, limit = 6): Source[] {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) return [];
  const items = docs.flatMap((doc) =>
    doc.chunks.map((chunk) => ({ doc, chunk, tokens: tokenize(chunk.text) })),
  );
  if (!items.length) return [];

  const avgLen = items.reduce((s, it) => s + it.tokens.length, 0) / items.length || 1;
  const df = new Map<string, number>();
  for (const it of items) {
    const unique = new Set(it.tokens);
    for (const t of terms) if (unique.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
  }

  const k1 = 1.5;
  const b = 0.75;
  const n = items.length;
  const scored = items.map((it) => {
    const tf = new Map<string, number>();
    for (const t of it.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const t of terms) {
      const f = tf.get(t) ?? 0;
      if (!f) continue;
      const d = df.get(t) ?? 0;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * it.tokens.length) / avgLen));
    }
    return { ...it, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s, i) => ({ n: i + 1, docId: s.doc.id, docName: s.doc.name, chunk: s.chunk.i, text: s.chunk.text }));
}

/** Blocco di contesto con le fonti numerate da inserire nel prompt. */
export function sourcesPrompt(sources: Source[]): string {
  if (!sources.length) return "";
  const blocks = sources.map((s) => `[${s.n}] ${s.docName} (parte ${s.chunk + 1})\n${s.text}`);
  return (
    "## Fonti dalla knowledge\n" +
    "Usa queste fonti quando sono pertinenti e citale con il loro numero tra parentesi quadre, ad esempio [1]. " +
    "Se le fonti non contengono la risposta, dillo.\n\n" +
    blocks.join("\n\n---\n\n")
  );
}
