/**
 * Comandi che cancellano o riscrivono dati senza rimedio facile: si confermano anche con "Approva sempre".
 * È una rete contro gli errori, non una barriera di sicurezza: uno script può fare lo stesso senza comparire qui.
 */

/** Inizio di un comando: a inizio riga, dopo un separatore o un percorso. */
const START = String.raw`(?:^|[\s;&|({/\\])`;
/** Resto della riga fino al prossimo comando. */
const ARGS = String.raw`[^;&|\n]*`;
const cmd = (names: string, rest: string, flags = "i") => new RegExp(`${START}(?:${names})(?:\\.exe)?${rest}`, flags);
// Con le maiuscole: -d e -D di git branch sono cose diverse.
const git = (rest: string) => cmd("git", String.raw`\s${ARGS}` + rest, "");
/** Un'opzione preceduta da uno spazio, con altri argomenti in mezzo. */
const opt = (names: string) => String.raw`\s(?:${ARGS}\s)?(?:${names})`;

const PATTERNS: RegExp[] = [
  // File
  cmd("rm", opt(String.raw`-\w*[rf]\w*|--recursive|--force|-rec\w*`)),
  cmd("remove-item|ri", opt(String.raw`-r\w*|-fo\w*`)),
  cmd("del|erase|rd|rmdir", String.raw`\s*${ARGS}(?:\/[sq]\b|\s-r|\s-fo)`),
  cmd("rimraf|shred|mkfs[.\\w]*|diskpart|wipefs", String.raw`(?:\s|$)`),
  cmd("format", String.raw`\s+[a-z]:`),
  cmd("dd", opt("of=")),
  cmd("find", String.raw`\s${ARGS}(?:-delete\b|-exec(?:dir)?\s+rm\b)`),
  cmd("robocopy", String.raw`\s${ARGS}\/(?:mir|purge|move?)\b`),
  cmd("chmod", String.raw`\s${ARGS}\b777\b`),
  // Git
  git(String.raw`\breset\s(?:${ARGS}\s)?--hard\b`),
  git(String.raw`\bclean\s(?:${ARGS}\s)?(?:-\w*f|--force)`),
  git(String.raw`\bcheckout\s(?:${ARGS}\s)?(?:--\s|-f\b|--force\b|\.(?:\s|$))`),
  git(String.raw`\bswitch\s(?:${ARGS}\s)?(?:-f\b|--force\b|--discard-changes\b)`),
  git(String.raw`\brestore\s(?!--staged\s(?!${ARGS}--worktree))`),
  git(String.raw`\bpush\s(?:${ARGS}\s)?(?:--force|--mirror|--delete|--prune|-\w*[fd]\b|\+\S|:\S)`),
  git(String.raw`\bbranch\s(?:${ARGS}\s)?-\w*D`),
  git(String.raw`\bstash\s(?:drop|clear)\b`),
  git(String.raw`(?:\bfilter-branch|\bfilter-repo|\breflog\sexpire|\bupdate-ref\s-d|--no-verify)\b`),
  // Database, infrastruttura, pubblicazione
  /\bdrop\s(?:table|database|schema)\b/i,
  /\btruncate\stable\b/i,
  /\bdelete\sfrom\s[\w.]+\s*(?:;|$)/i,
  /\bmigrate\sreset\b|\bdb:(?:reset|drop|wipe)\b|\bmigrate:(?:fresh|reset)\b|\bdropdb\s/i,
  /\bdocker\s(?:system|volume|image|container|builder)\sprune\b|\bdocker\svolume\srm\b/i,
  /\bdocker[ -]compose\s[^;&|\n]*\bdown\s[^;&|\n]*(?:-v\b|--volumes)/i,
  /\bkubectl\s[^;&|\n]*\bdelete\b|\bterraform\s[^;&|\n]*\bdestroy\b|\bgh\s(?:repo|release)\sdelete\b/i,
  /\b(?:npm|pnpm|yarn|cargo|bun)\s(?:publish|unpublish)\b/i,
  cmd("reg", String.raw`\sdelete\b`),
  /\bvssadmin\s[^;&|\n]*delete\b/i,
];

/** Virgolette e caratteri di escape tolti (anche quelli di cmd e PowerShell): non devono nascondere il comando. */
function plain(command: string): string {
  return command.replace(/["'^`]/g, "").replace(/[ \t]+/g, " ").trim();
}

export function isDestructive(command: string): boolean {
  const text = plain(command);
  return PATTERNS.some((p) => p.test(text));
}
