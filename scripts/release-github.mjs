// La parte del rilascio su GitHub: attende le build del tag, mette nella bozza i file firmati in locale,
// li ricontrolla e pubblica. I comandi arrivano da fuori (`gh`), così si può provare senza GitHub.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO, checkAssets, checkLocalFiles, releaseBody, releaseFiles, sha256Hex } from "./release-lib.mjs";

export const SLUG = new URL(REPO).pathname.slice(1);

/**
 * `gh(args, { inherit })` esegue GitHub CLI e restituisce l'output (lancia se il comando fallisce).
 * `confirm(domanda)` deve restituire true solo per un sì esplicito.
 * Si può rieseguire: una release già pubblicata viene solo controllata.
 */
export async function publishRelease({ version, commit, dir, publicB64, gh, confirm, log = console.log, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const tag = `v${version}`;
  const read = (name) => fs.readFileSync(path.join(dir, name));
  const manifest = checkLocalFiles({ version, read, publicB64 });
  const files = releaseFiles(version);
  const digests = Object.fromEntries(files.map((name) => [name, `sha256:${sha256Hex(read(name))}`]));

  // 1. Le build del tag: tutte riuscite, altrimenti non si pubblica.
  let run;
  for (let i = 0; i < 30 && !run; i++) {
    if (i) await wait(10_000);
    const runs = JSON.parse(gh(["run", "list", "--repo", SLUG, "--workflow", "build.yml", "--branch", tag, "--limit", "20", "--json", "databaseId,headSha"]));
    run = runs.find((r) => r.headSha === commit);
  }
  if (!run) throw new Error(`Nessuna build trovata per ${tag}. Controlla le Actions su ${REPO}/actions.`);
  const id = String(run.databaseId);
  log(`Attendo le build di ${tag} (di solito 10-20 minuti)...`);
  gh(["run", "watch", id, "--repo", SLUG, "--interval", "60", "--exit-status"], { inherit: true });
  const { conclusion } = JSON.parse(gh(["run", "view", id, "--repo", SLUG, "--json", "conclusion"]));
  if (conclusion !== "success") throw new Error(`La build di ${tag} non è riuscita (${conclusion}): non pubblico nulla.`);

  // 2. Una sola release per il tag.
  const find = () => {
    const found = JSON.parse(gh(["api", `repos/${SLUG}/releases?per_page=100`])).filter((r) => r.tag_name === tag);
    if (found.length !== 1) throw new Error(`Trovate ${found.length} release per ${tag}, ne serve una sola: sistemale su ${REPO}/releases e rilancia.`);
    return found[0];
  };
  let release = find();

  if (release.draft) {
    // 3. I file firmati in locale prendono il posto di quelli della CI.
    log("Carico nella bozza i file firmati sul tuo PC...");
    gh(["release", "upload", tag, ...files.map((name) => path.join(dir, name)), "--repo", SLUG, "--clobber"], { inherit: true });
    // L'installer .msi della CI non è usato dal sito né dagli aggiornamenti.
    for (const a of release.assets.filter((a) => a.name.endsWith(".msi"))) gh(["release", "delete-asset", tag, a.name, "--repo", SLUG, "--yes"]);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hexagon-release-"));
    fs.writeFileSync(path.join(tmp, "notes.md"), releaseBody(manifest.notes ?? ""));
    gh(["release", "edit", tag, "--repo", SLUG, "--title", `Hexagon ${tag}`, "--notes-file", path.join(tmp, "notes.md")]);
    fs.rmSync(tmp, { recursive: true, force: true });
    release = find();
  }

  // 4. Ciò che GitHub ha davvero deve coincidere con i file locali.
  const problems = checkAssets(release.assets, digests);
  if (problems.length) throw new Error(`La release ${tag} non è a posto: ${problems.join("; ")}.`);
  log("I file su GitHub coincidono con quelli firmati.");

  if (!release.draft) {
    log(`La release ${tag} è già pubblicata.`);
    return "già pubblicata";
  }
  log(`\nNote:\n${releaseBody(manifest.notes ?? "")}`);
  if (!(await confirm(`Pubblicare Hexagon ${version}? Chi ha l'app riceverà l'aggiornamento. (s/N) `))) {
    log(`Non pubblicata: la bozza è pronta. Per pubblicarla rilancia npm run release -- ${version}`);
    return "bozza";
  }
  gh(["release", "edit", tag, "--repo", SLUG, "--draft=false", "--latest"]);
  log(`Pubblicata: ${REPO}/releases/tag/${tag}`);
  return "pubblicata";
}
