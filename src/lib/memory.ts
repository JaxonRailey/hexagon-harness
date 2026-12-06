import { t } from "../i18n";
import type { Chat, ConfirmRequest, MemoryChange, MemoryScope } from "../types";
import { backend } from "./backend";

/**
 * Memoria in Markdown: un ricordo per riga ("- testo"). Globale nella cartella dati (accanto a config.json),
 * del progetto nella cartella di lavoro. Le altre righe del file (titoli, note a mano) restano com'erano.
 */
export const MEMORY_FILE = "MEMORY.md";
export const MAX_MEMORY_TEXT = 300;
/** Caratteri massimi di ricordi per sezione nel system prompt. */
export const MAX_MEMORY_PROMPT = 6000;

const ITEM = /^[-*]\s+(.*\S)\s*$/;

export class MemoryError extends Error {}

/** Ricordi del file, nell'ordine in cui compaiono. */
export function memoryItems(content: string | null): string[] {
  if (!content) return [];
  return content.split(/\r?\n/).map((l) => ITEM.exec(l)?.[1]).filter((x): x is string => !!x);
}

/** Una riga, senza spazi in più, entro il limite. */
export function cleanMemoryText(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim().replace(/^[-*]\s+/, "");
  if (!clean) throw new MemoryError(t.memory.errEmpty);
  if (clean.length > MAX_MEMORY_TEXT) throw new MemoryError(t.memory.errLong(MAX_MEMORY_TEXT));
  return clean;
}

/** Riga del ricordo indicato: testo esatto, oppure uguale ignorando maiuscole se è uno solo. */
function findItem(lines: string[], text: string): number {
  const wanted = text.replace(/\s+/g, " ").trim().replace(/^[-*]\s+/, "");
  const item = (l: string) => ITEM.exec(l)?.[1];
  const exact = lines.flatMap((l, i) => (item(l) === wanted ? [i] : []));
  const loose = exact.length ? exact : lines.flatMap((l, i) => (item(l)?.toLowerCase() === wanted.toLowerCase() ? [i] : []));
  if (!loose.length) throw new MemoryError(t.memory.errNotFound(wanted));
  if (loose.length > 1) throw new MemoryError(t.memory.errAmbiguous(wanted));
  return loose[0];
}

function lineBreak(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

export function addMemory(content: string | null, text: string): string {
  const clean = cleanMemoryText(text);
  if (!content?.trim()) return `${t.memory.fileTitle}\n\n- ${clean}\n`;
  const nl = lineBreak(content);
  const lines = content.replace(/(\r?\n)+$/, "").split(/\r?\n/);
  if (lines.some((l) => ITEM.exec(l)?.[1]?.toLowerCase() === clean.toLowerCase())) throw new MemoryError(t.memory.errDuplicate);
  // Il nuovo ricordo va dopo l'ultimo dell'elenco (o in fondo, se non ce ne sono).
  let at = -1;
  lines.forEach((l, i) => ITEM.test(l) && (at = i));
  if (at < 0) lines.push("", `- ${clean}`);
  else lines.splice(at + 1, 0, `- ${clean}`);
  return lines.join(nl) + nl;
}

export function replaceMemory(content: string | null, previous: string, text: string): string {
  const clean = cleanMemoryText(text);
  const lines = (content ?? "").split(/\r?\n/);
  const at = findItem(lines, previous);
  lines[at] = `- ${clean}`;
  return lines.join(lineBreak(content ?? ""));
}

export function removeMemory(content: string | null, text: string): string {
  const lines = (content ?? "").split(/\r?\n/);
  lines.splice(findItem(lines, text), 1);
  return lines.join(lineBreak(content ?? ""));
}

/** Testo esatto del ricordo indicato (per mostrarlo e per annullare). */
export function resolveItem(content: string | null, text: string): string {
  const lines = (content ?? "").split(/\r?\n/);
  return ITEM.exec(lines[findItem(lines, text)])![1];
}

/** Ricordi per il system prompt: i più recenti (in fondo al file) entro il limite. */
export function promptItems(items: string[], max = MAX_MEMORY_PROMPT): { items: string[]; truncated: boolean } {
  const out: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    used += items[i].length + 3;
    if (used > max) return { items: out.reverse(), truncated: true };
    out.push(items[i]);
  }
  return { items: out.reverse(), truncated: false };
}

// ---------------------------------------------------------------- file

/**
 * Contenuto del file (null solo se non esiste). `root` assente = memoria globale nella cartella dati.
 * Un file che c'è ma non si legge è un errore: trattarlo come vuoto farebbe sovrascrivere i ricordi.
 */
export async function readMemory(root: string | null): Promise<string | null> {
  const b = await backend();
  try {
    return await b.read(root, MEMORY_FILE);
  } catch (e) {
    const text = await otherEncoding(() => b.readBytes(root, MEMORY_FILE));
    if (text !== undefined) return text;
    throw new MemoryError(t.memory.errRead(e instanceof Error ? e.message : String(e)));
  }
}

/** Oltre questa dimensione un MEMORY.md non si prova a decodificare: non è una memoria scritta a mano. */
const MAX_LEGACY_BYTES = 1024 * 1024;

/** Una sequenza UTF-8 di più byte, cercata in una riga letta byte per byte (latin1). */
const UTF8_MULTIBYTE = /[\xC2-\xDF][\x80-\xBF]|[\xE0-\xEF][\x80-\xBF]{2}|[\xF0-\xF4][\x80-\xBF]{3}/;

function strictUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Righe in UTF-8 e righe in ANSI (per esempio aggiunte con `Add-Content`): ognuna si decodifica nella sua codifica.
 * undefined se una riga le mescola: non si può sapere quale testo fosse, e riscriverla lo rovinerebbe.
 */
function decodeLines(bytes: Uint8Array): string | undefined {
  const lines: string[] = [];
  // Il BOM UTF-8 non fa parte del contenuto, come nella lettura normale.
  let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (start <= bytes.length) {
    const found = bytes.indexOf(10, start);
    const end = found < 0 ? bytes.length : found;
    const line = bytes.subarray(start, end);
    let text = strictUtf8(line);
    if (text === undefined) {
      if (UTF8_MULTIBYTE.test(Array.from(line, (b) => String.fromCharCode(b)).join(""))) return undefined;
      text = new TextDecoder("windows-1252").decode(line);
    }
    lines.push(text);
    start = end + 1;
  }
  return lines.join("\n");
}

/**
 * Testo di un MEMORY.md salvato da un editor in un'altra codifica: UTF-16 (Blocco note, «Unicode») o ANSI
 * (Windows-1252), anche solo in alcune righe. Alla prima modifica Hexagon lo riscrive in UTF-8.
 * undefined se non è questo il problema o se il testo non si può ricostruire con certezza.
 */
export async function otherEncoding(read: () => Promise<Uint8Array>): Promise<string | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await read();
  } catch {
    return undefined;
  }
  if (bytes.length > MAX_LEGACY_BYTES) return undefined;
  const decode = (label: string) => new TextDecoder(label).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode("utf-16le").replace(/^\uFEFF/, "");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode("utf-16be").replace(/^\uFEFF/, "");
  // UTF-8 valido: la lettura è fallita per un altro motivo (dimensione, permessi). Con byte nulli è un file binario.
  if (strictUtf8(bytes) !== undefined || bytes.includes(0)) return undefined;
  return decodeLines(bytes);
}

/** Ricordi per il system prompt: una memoria illeggibile vale come vuota, così il turno parte comunque; `onError` dice perché. */
export async function loadMemoryItems(root: string | null, onError?: (reason: string) => void): Promise<string[]> {
  try {
    return memoryItems(await readMemory(root));
  } catch (e) {
    onError?.(e instanceof Error ? e.message : String(e));
    return [];
  }
}

export async function writeMemory(root: string | null, content: string | null): Promise<void> {
  const b = await backend();
  if (content === null) await b.remove(root, MEMORY_FILE).catch(() => {});
  else await b.write(root, MEMORY_FILE, content);
}

export function rootOf(scope: MemoryScope, root?: string): string | null {
  return scope === "global" ? null : root ?? null;
}

// ---------------------------------------------------------------- annullamento

/** Modifiche alla memoria fatte in un turno (ancora da annullare o no). */
export function turnMemoryChanges(chat: Chat, turnId: string): MemoryChange[] {
  return (chat.memoryChanges ?? []).filter((c) => c.turnId === turnId);
}

/**
 * Riporta i file della memoria com'erano prima del turno. Se un file è cambiato dopo (a mano o in un altro turno)
 * chiede prima di sovrascriverlo. Restituisce la chat con le modifiche segnate come annullate, o null se annullato.
 */
export async function undoMemoryTurn(chat: Chat, turnId: string, ask: (message: string) => Promise<boolean>): Promise<Chat | null> {
  const changes = turnMemoryChanges(chat, turnId).filter((c) => !c.undone);
  if (!changes.length) return null;
  const files = new Map<string, MemoryChange[]>();
  for (const c of changes) {
    const key = `${c.scope}|${c.root ?? ""}`;
    files.set(key, [...(files.get(key) ?? []), c]);
  }
  for (const list of files.values()) {
    const first = list[0];
    const last = list[list.length - 1];
    const root = rootOf(first.scope, first.root);
    const current = await readMemory(root);
    if (current !== last.after && !(await ask(t.memory.undoConflict))) return null;
    await writeMemory(root, first.before);
  }
  return {
    ...chat,
    memoryChanges: (chat.memoryChanges ?? []).map((c) => (c.turnId === turnId ? { ...c, undone: true } : c)),
  };
}

type MemoryRequest = Extract<ConfirmRequest, { kind: "memory" }>;

/** Domanda di una richiesta di conferma sulla memoria. */
export function memoryQuestion(req: MemoryRequest): string {
  const where = req.scope === "global" ? t.memory.scopeGlobal : t.memory.scopeProject;
  if (req.action === "add") return t.memory.confirmAdd(where);
  if (req.action === "update") return t.memory.confirmUpdate(where);
  return t.memory.confirmRemove(where);
}

/** Righe da mostrare per una modifica (box a fine risposta e Telegram). */
export function describeChange(c: MemoryChange): string {
  const where = c.scope === "global" ? t.memory.scopeGlobal : t.memory.scopeProject;
  if (c.action === "add") return t.memory.added(where, c.text);
  if (c.action === "update") return t.memory.updated(where, c.previous ?? "", c.text);
  return t.memory.removed(where, c.text);
}
