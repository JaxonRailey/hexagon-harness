/** Testo semplice da Markdown, per titoli e notifiche (dove non si può renderizzare). */
export function plainText(md: string): string {
  return md
    .replace(/```[^\n]*\n?/g, " ") // recinti dei blocchi di codice
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // immagini
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // link
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "") // titoli, citazioni, elenchi
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Coda dell'ultima riga non vuota, per l'anteprima di un testo che sta arrivando. */
export function lastLine(text: string): string {
  const lines = text.slice(-200).split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

/** Argomenti di uno strumento ancora incompleti: non sono JSON valido, ma a capo e accenti si leggono. */
export function readableArgs(raw: string): string {
  const escapes: Record<string, string> = { n: "\n", r: "", t: "\t" };
  return raw.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/nrt]))/g, (_, code: string | undefined, c: string) =>
    code ? String.fromCharCode(parseInt(code, 16)) : escapes[c] ?? c,
  );
}

/** Cronometro: "7 sec", "1 min", "2:45 min", "1:02:03 h". */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h) return `${h}:${pad(m)}:${pad(s)} h`;
  if (m) return s ? `${m}:${pad(s)} min` : `${m} min`;
  return `${s} sec`;
}
