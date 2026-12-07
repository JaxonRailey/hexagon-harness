// Solo macOS, prima del bundle: firma ad-hoc la riga di comando (secondo eseguibile di Hexagon.app).
// codesign non firma l'app se dentro c'è un eseguibile senza firma: su Apple Silicon la mette il linker,
// su Intel no, e la build falliva con "code object is not signed at all".
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "darwin") {
  const target = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "src-tauri", "target");
  // Con --target gli eseguibili stanno in target/<triple>/, senza in target/.
  const triple = process.env.TAURI_ENV_TARGET_TRIPLE ?? "";
  const profile = process.env.TAURI_ENV_DEBUG === "true" ? "debug" : "release";
  const binary = [path.join(target, triple, profile, "hexagon"), path.join(target, profile, "hexagon")].find((p) => fs.existsSync(p));
  if (!binary) {
    console.error("Riga di comando non trovata: impossibile firmarla.");
    process.exit(1);
  }
  const r = spawnSync("codesign", ["--force", "--sign", "-", binary], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
