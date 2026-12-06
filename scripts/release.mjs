// Rilascio di una nuova versione: npm run release -- 0.2.0 [--notes "- novità 1\n- novità 2"]
// Aggiorna la versione, compila l'installer, lo firma e prepara release/ (i file per la release di GitHub)
// e deploy/latest.json. Prima si pubblica la release, poi la cartella deploy su Cloudflare.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { buildManifest, bumpVersion, installerName, keyPath } from "./release-lib.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = (...p) => path.join(root, ...p);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const args = process.argv.slice(2);
const version = args.find((a) => !a.startsWith("--"));
const notesAt = args.indexOf("--notes");
if (!version) fail('Uso: npm run release -- 0.2.0 [--notes "- novità"]');

const priv = keyPath();
if (!fs.existsSync(priv)) fail(`Chiave privata non trovata (${priv}). Creala con: npm run release:keygen`);
if (!fs.readFileSync(file("update-key.pub"), "utf8").trim()) fail("update-key.pub è vuoto: crea le chiavi con npm run release:keygen.");

// 1. Versione nei tre file.
const paths = { packageJson: file("package.json"), tauriConf: file("src-tauri", "tauri.conf.json"), cargoToml: file("src-tauri", "Cargo.toml") };
const next = bumpVersion(Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, fs.readFileSync(p, "utf8")])), version);
for (const [k, p] of Object.entries(paths)) fs.writeFileSync(p, next[k]);
console.log(`Versione ${version} scritta in package.json, tauri.conf.json e Cargo.toml.`);

// 2. Note della versione.
let notes = notesAt >= 0 ? (args[notesAt + 1] ?? "").replace(/\\n/g, "\n") : "";
if (notesAt < 0 && process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log("Novità di questa versione, una per riga (riga vuota per finire):");
  const lines = [];
  for (;;) {
    const line = (await rl.question("- ")).trim();
    if (!line) break;
    lines.push(`- ${line}`);
  }
  rl.close();
  notes = lines.join("\n");
}

// 3. Installer.
const build = spawnSync("npm", ["run", "build:win"], { cwd: root, stdio: "inherit", shell: true });
if (build.status !== 0) fail("Compilazione non riuscita.");
const installer = file("src-tauri", "target", "release", "bundle", "nsis", installerName(version));
if (!fs.existsSync(installer)) fail(`Installer non trovato: ${installer}`);

// 4. Firma, release/ e deploy/latest.json.
const data = fs.readFileSync(installer);
const manifest = buildManifest({ version, notes, data, privatePem: fs.readFileSync(priv, "utf8") });
fs.mkdirSync(file("release"), { recursive: true });
fs.copyFileSync(installer, file("release", installerName(version)));
// Copia con nome fisso: è quella del pulsante "Scarica" del sito.
fs.copyFileSync(installer, file("release", "hexagon.exe"));
// deploy/ non è nel repository: su un clone nuovo va creata.
fs.mkdirSync(file("deploy"), { recursive: true });
fs.writeFileSync(file("deploy", "latest.json"), JSON.stringify(manifest, null, 2) + "\n");

console.log("");
console.log(`Pronto: release/${installerName(version)}, release/hexagon.exe, deploy/latest.json (${version}).`);
console.log("Ora, in quest'ordine:");
console.log(`1. fai commit, push e il tag v${version}; aspetta la bozza della release su GitHub;`);
console.log("2. nella bozza carica i due file di release/, al posto dell'installer Windows creato da GitHub, e pubblicala;");
console.log("3. solo dopo pubblica la cartella deploy su Cloudflare: le installazioni esistenti vedranno l'aggiornamento al prossimo avvio.");
