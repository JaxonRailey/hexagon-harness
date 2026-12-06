import { pick } from "../i18n";
import { backend } from "./backend";

/**
 * Verifica a fine turno: se il modello ha cambiato codice e chiude senza aver lanciato i controlli del progetto,
 * Hexagon glielo chiede una volta sola. Finché non serve non costa nulla: niente nel system prompt, niente letture.
 */

/** Script di package.json che verificano il progetto, nell'ordine in cui conviene eseguirli. */
const SCRIPTS = ["typecheck", "type-check", "check", "lint", "test"];
const FILES = [
  "package.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.toml", "src-tauri/Cargo.toml", "go.mod", "pyproject.toml", "pytest.ini",
];

/** Comandi di verifica ricavati dai file della radice. Solo nomi noti: al modello non arriva testo del progetto. */
export function checksFrom(files: Record<string, string | null>): string[] {
  const out: string[] = [];
  const has = (name: string) => typeof files[name] === "string";
  const pkg = files["package.json"];
  if (pkg) {
    try {
      const scripts = (JSON.parse(pkg) as { scripts?: Record<string, unknown> } | null)?.scripts ?? {};
      const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") ? "bun" : "npm";
      for (const name of SCRIPTS) {
        const script = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
        // Uno script che resta in ascolto non finirebbe mai.
        if (typeof script === "string" && !/no test specified|--watch(?!=false)/.test(script)) out.push(`${pm} run ${name}`);
      }
    } catch {
      // package.json non valido: nessun comando.
    }
  }
  if (has("Cargo.toml")) out.push("cargo test");
  if (has("src-tauri/Cargo.toml")) out.push("cargo test --manifest-path src-tauri/Cargo.toml");
  if (has("go.mod")) out.push("go vet ./...", "go test ./...");
  if (files["pyproject.toml"]?.includes("pytest") || has("pytest.ini")) out.push("python -m pytest");
  return out;
}

/** Comandi di verifica della cartella di lavoro; un file illeggibile non ferma il turno. */
export async function detectChecks(root: string): Promise<string[]> {
  try {
    const b = await backend();
    const read = async (path: string) => [path, await b.read(root, path).catch(() => null)] as const;
    return checksFrom(Object.fromEntries(await Promise.all(FILES.map(read))));
  } catch {
    return [];
  }
}

/** File che non si verificano con test e build. */
const NOT_CODE = /\.(?:md|mdx|txt|rst|adoc|csv|log|svg)$|(?:^|[\\/])(?:LICENSE|\.gitignore)$/i;
const CHECK = /\b(?:tests?|vitest|jest|mocha|pytest|phpunit|rspec|playwright|tsc|type-?check|check|lint|eslint|clippy|vet|build|compile|make|mvn|gradlew?)\b/i;
/** Comandi che nominano i test senza lanciarli. */
const READERS = /^(?:git|cat|type|echo|ls|dir|cd|grep|rg|findstr|head|tail|mkdir|rm|cp|mv|del|copy|move|touch)\b/i;

/** true se il comando verifica il lavoro. Nel dubbio sì: meglio un richiamo in meno che uno inutile. */
export function isCheck(command: string): boolean {
  return command.split(/&&|\|\||[;|\n]/).some((part) => !READERS.test(part.trim()) && CHECK.test(part));
}

/** Codice scritto e non ancora verificato in un turno. */
export class Unverified {
  private files = new Set<string>();

  wrote(path: string) {
    if (!NOT_CODE.test(path)) this.files.add(path);
  }

  /** Anche rifiutato dall'utente: in quel caso non si insiste. */
  ran(command: string) {
    if (isCheck(command)) this.files.clear();
  }

  get pending(): boolean {
    return this.files.size > 0;
  }
}

export function nudgeText(checks: string[]): string {
  return (
    pick("[Hexagon] Hai cambiato codice senza verificarlo dopo l'ultima modifica. ", "[Hexagon] You changed code without verifying it after the last change. ") +
    pick(`Controlli del progetto: ${checks.map((c) => `\`${c}\``).join(", ")}. `, `Project checks: ${checks.map((c) => `\`${c}\``).join(", ")}. `) +
    pick("Lancia quelli pertinenti e correggi gli errori dovuti alle tue modifiche, senza indebolire i test. ", "Run the relevant ones and fix the errors caused by your changes, without weakening the tests. ") +
    pick("Se l'utente non vuole che li lanci, o non riguardano ciò che hai cambiato, dillo. ", "If the user does not want you to run them, or they do not concern what you changed, say so. ") +
    pick("Poi riscrivi la risposta finale completa, con l'esito reale delle verifiche.", "Then rewrite the complete final reply, with the actual outcome of the checks.")
  );
}
