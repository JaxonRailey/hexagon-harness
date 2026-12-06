import { backend } from "./backend";
import { parseSkill } from "./skills";

export interface SlashCommand {
  name: string;
  description: string;
  /** Comandi personalizzati: modello di prompt con $ARGUMENTS. */
  template?: string;
  builtin?: boolean;
}

/** Parola in corso di scrittura sotto il cursore, se è una menzione (@) o un comando (/ a inizio messaggio). */
export function activeToken(text: string, caret: number): { kind: "@" | "/"; query: string; start: number } | null {
  let start = caret;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  const token = text.slice(start, caret);
  if (token.startsWith("@")) return { kind: "@", query: token.slice(1), start };
  if (token.startsWith("/") && text.slice(0, start).trim() === "") return { kind: "/", query: token.slice(1), start };
  return null;
}

/** Sostituisce la parola in corso con il valore scelto e restituisce testo e nuova posizione del cursore. */
export function insertToken(text: string, caret: number, start: number, value: string): { text: string; caret: number } {
  const next = text.slice(0, start) + value + " " + text.slice(caret).replace(/^\S*/, "").replace(/^ /, "");
  return { text: next, caret: start + value.length + 1 };
}

/** Percorsi menzionati con @percorso, senza duplicati. */
export function parseMentions(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) found.add(m[1].replace(/[.,;:!?)]+$/, ""));
  return [...found];
}

/** "/nome argomenti" → { name, args }; null se il messaggio non è un comando. */
export function parseSlash(text: string): { name: string; args: string } | null {
  const m = text.trim().match(/^\/([\w.-]+)(?:\s+([\s\S]*))?$/);
  return m ? { name: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

/**
 * Argomento dei comandi on/off (/autoapprove, /memory, /multiagent): «on» o «off», vuoto = inverte lo stato attuale.
 * null se l'argomento non è valido.
 */
export function parseSwitch(args: string, current: boolean): boolean | null {
  const a = args.trim().toLowerCase();
  if (!a) return !current;
  if (a === "on") return true;
  if (a === "off") return false;
  return null;
}

/** Applica gli argomenti al modello: $ARGUMENTS viene sostituito; se manca, gli argomenti vanno in coda. */
export function applyTemplate(template: string, args: string): string {
  if (template.includes("$ARGUMENTS")) return template.replaceAll("$ARGUMENTS", args).trim();
  return args ? `${template.trim()}\n\n${args}` : template.trim();
}

/** Filtro per i suggerimenti: tutte le lettere della ricerca, nell'ordine. Le corrispondenze più compatte vengono prima. */
export function fuzzyFilter<T>(items: T[], query: string, text: (item: T) => string, limit = 50): T[] {
  const q = query.toLowerCase();
  if (!q) return items.slice(0, limit);
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const s = text(item).toLowerCase();
    const direct = s.indexOf(q);
    if (direct !== -1) {
      scored.push({ item, score: direct + (s.length - q.length) / 100 });
      continue;
    }
    let pos = -1;
    let first = -1;
    let ok = true;
    for (const ch of q) {
      pos = s.indexOf(ch, pos + 1);
      if (pos === -1) {
        ok = false;
        break;
      }
      if (first === -1) first = pos;
    }
    if (ok) scored.push({ item, score: 1000 + (pos - first) });
  }
  return scored.sort((a, b) => a.score - b.score).slice(0, limit).map((s) => s.item);
}

async function readCommands(root: string | null, dir: string): Promise<SlashCommand[]> {
  const b = await backend();
  const files = (await b.list(root, dir).catch(() => [])).filter((f) => !f.isDir && f.name.toLowerCase().endsWith(".md"));
  const out: SlashCommand[] = [];
  for (const f of files) {
    const text = await b.read(root, f.path).catch(() => null);
    if (text === null) continue;
    const name = f.name.replace(/\.md$/i, "").toLowerCase();
    const parsed = parseSkill(text, name);
    out.push({ name, description: parsed.description, template: parsed.body });
  }
  return out;
}

/**
 * Comandi personalizzati: `commands/*.md` nella cartella dati (validi ovunque) e
 * `.harness/commands/*.md` nella cartella di lavoro (prevalgono a parità di nome).
 */
export async function loadCustomCommands(workspace?: string): Promise<SlashCommand[]> {
  const global = await readCommands(null, "commands");
  const local = workspace ? await readCommands(workspace, ".harness/commands") : [];
  const byName = new Map<string, SlashCommand>();
  for (const c of [...global, ...local]) byName.set(c.name, c);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
