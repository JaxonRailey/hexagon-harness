import { pick } from "../i18n";
import { docxText, pdfText } from "./knowledge";
import { formatSize } from "./ui";

/** File allegati a un messaggio (oltre alle immagini). */
export const MAX_FILES = 10;
/** Oltre questa dimensione il file non si legge (si allega solo il nome). */
const MAX_READ = 20 * 1024 * 1024;
/** Testo massimo inviato al modello per file. */
const MAX_CHARS = 100_000;

export interface PendingFile {
  name: string;
  size: number;
  /** Testo inviato al modello (estratto, troncato o una nota per i file binari). */
  content: string;
  /** false: file binario o troppo grande, il modello vede solo nome e dimensione. */
  readable: boolean;
}

function extension(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i).toLowerCase();
}

/** Euristica: testo se i primi byte sono UTF-8 valido senza caratteri nulli. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head.length < bytes.length ? head.subarray(0, lastCompleteChar(head)) : head);
    return true;
  } catch {
    return false;
  }
}

/** Taglia l'eventuale carattere UTF-8 spezzato alla fine del blocco. */
function lastCompleteChar(b: Uint8Array): number {
  let i = b.length;
  for (let k = 1; k <= 3 && i - k >= 0; k++) {
    const c = b[i - k];
    if ((c & 0xc0) === 0x80) continue; // byte di continuazione
    const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
    return need > k ? i - k : i;
  }
  return i;
}

export function truncateText(text: string): string {
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n[… file troncato: ${text.length - MAX_CHARS} caratteri omessi]` : text;
}

/** Legge un file allegato: PDF e DOCX diventano testo, i file di testo restano come sono, gli altri sono solo nominati. */
export async function readAttachment(file: File): Promise<PendingFile> {
  const name = file.name || "file";
  const binary = (note: string): PendingFile => ({ name, size: file.size, readable: false, content: pick(`[${note}: ${name}, ${formatSize(file.size)}. Il contenuto non è disponibile come testo.]`, `[${note}: ${name}, ${formatSize(file.size)}. The content is not available as text.]`) });
  if (file.size > MAX_READ) return binary(pick("File troppo grande per essere letto", "File too large to be read"));
  const ext = extension(name);
  const data = await file.arrayBuffer();
  if (ext === ".pdf") return { name, size: file.size, readable: true, content: truncateText(await pdfText(data)) };
  if (ext === ".docx") return { name, size: file.size, readable: true, content: truncateText(await docxText(data)) };
  const bytes = new Uint8Array(data);
  if (!looksLikeText(bytes)) return binary("File binario");
  return { name, size: file.size, readable: true, content: truncateText(new TextDecoder().decode(bytes)) };
}
