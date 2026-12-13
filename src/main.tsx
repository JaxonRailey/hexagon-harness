import { invoke } from "@tauri-apps/api/core";
import { lang } from "./i18n";
import type { HeadlessJob } from "./lib/headless";

// La riga di comando (hexagon) avvia l'app (hexagon-gui) con la finestra nascosta e un compito da eseguire: niente interfaccia.
const inTauri = "__TAURI_INTERNALS__" in window;
// I messaggi di Rust seguono la lingua dell'interfaccia.
if (inTauri) await invoke("set_lang", { lang }).catch(() => undefined);
const job = inTauri ? await invoke<HeadlessJob | null>("cli_job").catch(() => null) : null;
if (job) {
  await (await import("./lib/headless")).startHeadless(job);
} else {
  await import("./desktop");
}
