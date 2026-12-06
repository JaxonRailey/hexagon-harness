// Rilascio di una nuova versione con un solo comando: npm run release -- 1.0.1 [--notes "- novità 1\n- novità 2"]
// Controlla, compila e firma l'installer sul PC (la chiave privata non esce da qui), fa commit, tag e push,
// aspetta le build di GitHub, mette nella bozza i file firmati e, dopo conferma, pubblica.
// Si può rilanciare: se il tag è già su GitHub non ricompila e riprende dalla release.
// Serve GitHub CLI collegata al proprio account (winget install --id GitHub.cli, poi gh auth login).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { publishRelease } from "./release-github.mjs";
import { buildManifest, bumpVersion, installerName, keyPath } from "./release-lib.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = (...p) => path.join(root, ...p);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

/** Esegue un programma; con `inherit` mostra l'output, altrimenti lo restituisce. */
function run(command, args, { inherit = false, shell = false } = {}) {
  // L'elenco delle release di GitHub supera presto il limite predefinito di 1 MB.
  const r = spawnSync(command, args, { cwd: root, shell, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: inherit ? "inherit" : "pipe" });
  if (r.error || r.status !== 0) {
    throw new Error(`Comando non riuscito: ${command} ${args.join(" ")}\n${r.error?.message ?? r.stderr ?? ""}`.trim());
  }
  return (r.stdout ?? "").trim();
}
const git = (...args) => run("git", args);

// Appena installata, gh può non essere ancora nel PATH del terminale.
const ghFallback = path.join(process.env.ProgramFiles ?? "", "GitHub CLI", "gh.exe");
const ghPath = fs.existsSync(ghFallback) ? ghFallback : "gh";
const gh = (args, opts) => run(ghPath, args, opts);

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim();
  rl.close();
  return answer;
}
/** Senza un terminale interattivo la risposta è sempre no. */
const confirm = async (question) => Boolean(process.stdin.isTTY) && /^(s|si|sì)$/i.test(await ask(question));

const VERSION_FILES = ["package.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];

async function buildAndTag(version, notesArg) {
  const tag = `v${version}`;
  const priv = keyPath();
  if (!fs.existsSync(priv)) fail(`Chiave privata non trovata (${priv}). Creala con: npm run release:keygen`);
  // Nel commit della versione finiscono solo i file della versione: il resto va committato prima.
  const dirty = run("git", ["status", "--porcelain", "--", ".", ...VERSION_FILES.map((f) => `:(exclude)${f}`)]);
  if (dirty) fail(`Ci sono modifiche non committate:\n${dirty}`);
  // Un tag rimasto in locale si segnala subito, prima di compilare e di inviare commit.
  if (git("tag", "-l", tag) && (git("rev-list", "-n1", tag) !== git("rev-parse", "HEAD") || git("status", "--porcelain", "--", ...VERSION_FILES))) {
    fail(`Il tag locale ${tag} punta a un altro commit: eliminalo (git tag -d ${tag}) e rilancia.`);
  }

  // 1. Versione nei tre file.
  const paths = { packageJson: file("package.json"), tauriConf: file("src-tauri", "tauri.conf.json"), cargoToml: file("src-tauri", "Cargo.toml") };
  const next = bumpVersion(Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, fs.readFileSync(p, "utf8")])), version);
  for (const [k, p] of Object.entries(paths)) fs.writeFileSync(p, next[k]);
  console.log(`Versione ${version} scritta in package.json, tauri.conf.json e Cargo.toml.`);

  // 2. Note della versione.
  let notes = (notesArg ?? "").replace(/\\n/g, "\n");
  if (notesArg === undefined && process.stdin.isTTY) {
    console.log("Novità di questa versione, una per riga (riga vuota per finire):");
    const lines = [];
    for (;;) {
      const line = await ask("- ");
      if (!line) break;
      lines.push(`- ${line}`);
    }
    notes = lines.join("\n");
  }

  // 3. Controlli e installer.
  const show = { inherit: true, shell: true };
  run("npm", ["run", "typecheck"], show);
  run("npm", ["test"], show);
  run("cargo", ["test", "--manifest-path", "src-tauri/Cargo.toml"], { inherit: true });
  run("npm", ["run", "build:win"], show);
  const installer = file("src-tauri", "target", "release", "bundle", "nsis", installerName(version));
  if (!fs.existsSync(installer)) fail(`Installer non trovato: ${installer}`);

  // 4. Firma e release/.
  const manifest = buildManifest({ version, notes, data: fs.readFileSync(installer), privatePem: fs.readFileSync(priv, "utf8") });
  fs.mkdirSync(file("release"), { recursive: true });
  fs.copyFileSync(installer, file("release", installerName(version)));
  // Copia con nome fisso: è quella del pulsante "Scarica" del sito.
  fs.copyFileSync(installer, file("release", "hexagon.exe"));
  fs.writeFileSync(file("release", "latest.json"), JSON.stringify(manifest, null, 2) + "\n");

  // 5. Commit, push e tag.
  git("add", "--", ...VERSION_FILES);
  if (git("diff", "--cached", "--name-only")) git("commit", "-m", `Versione ${version}`);
  run("git", ["push", "origin", "main"], { inherit: true });
  if (!git("tag", "-l", tag)) git("tag", tag);
  run("git", ["push", "origin", tag], { inherit: true });
}

async function main() {
  const args = process.argv.slice(2);
  const notesAt = args.indexOf("--notes");
  const notesArg = notesAt >= 0 ? (args[notesAt + 1] ?? "") : undefined;
  const version = args.find((a, i) => !a.startsWith("--") && !(notesAt >= 0 && i === notesAt + 1));
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail('Uso: npm run release -- 1.0.1 [--notes "- novità"]');
  const tag = `v${version}`;
  const publicB64 = fs.readFileSync(file("update-key.pub"), "utf8").trim();
  if (!publicB64) fail("update-key.pub è vuoto: crea le chiavi con npm run release:keygen.");

  // Prima di toccare qualsiasi cosa: GitHub CLI collegata e repository allineato.
  try {
    gh(["auth", "status"]);
  } catch {
    fail("Serve GitHub CLI collegata al tuo account:\n  winget install --id GitHub.cli\n  gh auth login   (in un terminale nuovo)");
  }
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") fail("Il rilascio si fa dal branch main.");
  run("git", ["fetch", "origin"]);
  if (git("rev-list", "--count", "HEAD..origin/main") !== "0") fail("main è indietro rispetto a GitHub: fai prima git pull.");

  const remoteTag = () => git("ls-remote", "origin", `refs/tags/${tag}`).split(/\s/)[0];
  if (remoteTag()) console.log(`Il tag ${tag} è già su GitHub: non ricompilo, riprendo dalla release.`);
  else await buildAndTag(version, notesArg);

  const result = await publishRelease({ version, commit: remoteTag(), dir: file("release"), publicB64, gh, confirm });
  if (result !== "bozza") console.log("/latest.json e il download del sito puntano all'ultima release, se è online il sito con deploy/_redirects: va caricato una volta, poi solo quando cambia.");
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
