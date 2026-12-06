import { StrictMode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { lang } from "./i18n";
import { AppProvider } from "./state";
import type { HeadlessJob } from "./lib/headless";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";

// La riga di comando (hexagon) avvia l'app (hexagon-gui) con la finestra nascosta e un compito da eseguire: niente interfaccia.
const inTauri = "__TAURI_INTERNALS__" in window;
// I messaggi di Rust seguono la lingua dell'interfaccia.
if (inTauri) await invoke("set_lang", { lang }).catch(() => undefined);
const job = inTauri ? await invoke<HeadlessJob | null>("cli_job").catch(() => null) : null;
if (job) {
  await (await import("./lib/headless")).startHeadless(job);
} else {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <AppProvider>
        <App />
      </AppProvider>
    </StrictMode>,
  );
}
