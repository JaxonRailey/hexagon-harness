// Funzioni del rilascio, separate dallo script per poterle provare (src/lib/updater.test.ts).
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

/** Gli installer stanno nelle release di GitHub; sul sito resta solo latest.json. */
export const REPO = "https://github.com/JaxonRailey/hexagon-harness";

/** Chiave privata: HEXAGON_UPDATE_KEY oppure %USERPROFILE%\.hexagon\update-key.pem (fuori dal progetto). */
export function keyPath() {
  return process.env.HEXAGON_UPDATE_KEY || path.join(os.homedir(), ".hexagon", "update-key.pem");
}

/** Testo firmato: deve coincidere con `signedText` di src/lib/updater.ts e con update.rs. */
export function signedText(version, sha256) {
  return `hexagon-update\n${version}\n${sha256.toLowerCase()}`;
}

/** Nuova coppia di chiavi: PEM privato e chiave pubblica grezza (32 byte) in base64. */
export function generateKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const der = publicKey.export({ type: "spki", format: "der" });
  return {
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicB64: der.subarray(der.length - 32).toString("base64"),
  };
}

export function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** Manifesto firmato per l'installer indicato. */
export function buildManifest({ version, notes, data, privatePem, repo = REPO }) {
  const sha256 = sha256Hex(data);
  const signature = crypto.sign(null, Buffer.from(signedText(version, sha256)), crypto.createPrivateKey(privatePem)).toString("base64");
  return {
    version,
    notes,
    url: `${repo}/releases/download/v${version}/${installerName(version)}`,
    sha256,
    signature,
    pub_date: new Date().toISOString(),
  };
}

export function installerName(version) {
  return `Hexagon_${version}_x64-setup.exe`;
}

/** File di release/ da caricare nella release di GitHub. `hexagon.exe` è il nome fisso usato dal sito. */
export function releaseFiles(version) {
  return [installerName(version), "hexagon.exe", "latest.json"];
}

/**
 * Controlla che manifesto e installer locali siano di quella versione, con hash e firma validi.
 * `read(nome)` legge un file di release/. Restituisce il manifesto.
 */
export function checkLocalFiles({ version, read, publicB64, repo = REPO }) {
  const manifest = JSON.parse(read("latest.json").toString("utf8"));
  if (manifest.version !== version) throw new Error(`release/latest.json è della versione ${manifest.version}, non ${version}.`);
  if (manifest.url !== `${repo}/releases/download/v${version}/${installerName(version)}`) throw new Error(`Indirizzo inatteso in release/latest.json: ${manifest.url}`);
  for (const name of [installerName(version), "hexagon.exe"]) {
    if (sha256Hex(read(name)) !== manifest.sha256) throw new Error(`release/${name} non corrisponde a release/latest.json.`);
  }
  const raw = Buffer.from(publicB64.trim(), "base64");
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
  if (!crypto.verify(null, Buffer.from(signedText(version, manifest.sha256)), key, Buffer.from(manifest.signature, "base64"))) {
    throw new Error("La firma in release/latest.json non corrisponde a update-key.pub.");
  }
  return manifest;
}

/** Problemi dei file caricati su GitHub rispetto a quelli locali (`digests`: nome → "sha256:..."). */
export function checkAssets(assets, digests) {
  return Object.entries(digests).flatMap(([name, digest]) => {
    const asset = assets.find((a) => a.name === name);
    if (!asset) return [`manca ${name}`];
    return asset.digest === digest ? [] : [`${name} su GitHub è diverso da quello locale`];
  });
}

/** Testo della release su GitHub. */
export function releaseBody(notes) {
  const platforms = "Windows: scarica hexagon.exe.\nmacOS (Apple Silicon: aarch64.dmg, Intel: x64.dmg) e Linux: build automatiche, non ancora provate; la versione macOS non è firmata.";
  return [notes.trim(), platforms].filter(Boolean).join("\n\n") + "\n";
}

/** Aggiorna la versione nei tre file del progetto (testi già letti); restituisce i testi nuovi. */
export function bumpVersion({ packageJson, tauriConf, cargoToml }, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Versione non valida: «${version}» (es. 0.2.0)`);
  const pkg = JSON.parse(packageJson);
  pkg.version = version;
  const conf = JSON.parse(tauriConf);
  conf.version = version;
  // Solo la versione del pacchetto (la prima, sotto [package]), non quelle delle dipendenze.
  const cargo = cargoToml.replace(/(\[package\][^[]*?\nversion\s*=\s*")[^"]+(")/, `$1${version}$2`);
  if (cargo === cargoToml && !cargoToml.includes(`version = "${version}"`)) throw new Error("Versione non trovata in Cargo.toml");
  return {
    packageJson: JSON.stringify(pkg, null, 2) + "\n",
    tauriConf: JSON.stringify(conf, null, 2) + "\n",
    cargoToml: cargo,
  };
}
