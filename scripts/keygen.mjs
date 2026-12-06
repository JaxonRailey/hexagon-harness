// Crea la coppia di chiavi degli aggiornamenti (una volta sola): npm run release:keygen
// - chiave privata in %USERPROFILE%\.hexagon\update-key.pem (o HEXAGON_UPDATE_KEY), fuori dal progetto;
// - chiave pubblica in update-key.pub, letta dall'app (frontend e Rust).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeys, keyPath } from "./release-lib.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pubFile = path.join(root, "update-key.pub");
const privFile = keyPath();

if (fs.existsSync(privFile)) {
  console.error(`Esiste già una chiave privata in ${privFile}: non la sovrascrivo.`);
  console.error("Cambiare chiave impedirebbe alle installazioni esistenti di aggiornarsi.");
  process.exit(1);
}
if (fs.existsSync(pubFile) && fs.readFileSync(pubFile, "utf8").trim()) {
  console.error("update-key.pub contiene già una chiave pubblica: non la sovrascrivo.");
  process.exit(1);
}

const { privatePem, publicB64 } = generateKeys();
fs.mkdirSync(path.dirname(privFile), { recursive: true });
fs.writeFileSync(privFile, privatePem, { mode: 0o600, flag: "wx" });
fs.writeFileSync(pubFile, publicB64 + "\n");

console.log(`Chiave privata: ${privFile}`);
console.log("  → Fanne un backup in un posto sicuro. Se la perdi, le installazioni esistenti non potranno più aggiornarsi.");
console.log("  → Non metterla nel progetto e non condividerla.");
console.log(`Chiave pubblica scritta in update-key.pub: ${publicB64}`);
console.log("Ricompila Hexagon: da questa versione l'app accetta gli aggiornamenti firmati con questa chiave.");
