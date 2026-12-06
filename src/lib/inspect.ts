import { pick } from "../i18n";
/** Rapporto inviato dalla pagina ispezionata (vedi `src-tauri/src/inspect.rs`). */
export interface PageReport {
  url: string;
  title: string;
  text: string;
  logs: { level: string; text: string }[];
  failed: string[];
  viewport: [number, number];
  pageHeight: number;
}

const MAX_TEXT = 6000;

/** Testo per il modello: prima i problemi (errori, risorse mancanti), poi il contenuto visibile. */
export function formatPageReport(raw: string | null | undefined, screenshotNote = ""): string {
  if (!raw) {
    return pick("La pagina non ha finito di caricarsi entro il tempo massimo: potrebbe esserci un ciclo infinito, una risorsa che non risponde o un errore grave prima dell'evento load.", "The page did not finish loading within the maximum time: there may be an infinite loop, a resource that does not respond or a serious error before the load event.");
  }
  let r: PageReport;
  try {
    r = JSON.parse(raw) as PageReport;
  } catch {
    return pick("Rapporto della pagina non leggibile.", "Page report not readable.");
  }
  const logs = r.logs ?? [];
  const errors = logs.filter((l) => l.level === "error");
  const warnings = logs.filter((l) => l.level === "warn");
  const others = logs.filter((l) => l.level !== "error" && l.level !== "warn");
  const failed = r.failed ?? [];
  const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
  const body = r.text ?? "";
  const text = body.length > MAX_TEXT ? body.slice(0, MAX_TEXT) + pick("\n[… testo troncato]", "\n[… text truncated]") : body;
  return [
    pick(`Pagina: ${r.url}`, `Page: ${r.url}`),
    pick(`Titolo: ${r.title || "(nessuno)"}`, `Title: ${r.title || "(none)"}`),
    pick(`Finestra: ${r.viewport?.[0] ?? "?"}×${r.viewport?.[1] ?? "?"}, altezza della pagina ${r.pageHeight ?? "?"} px`, `Window: ${r.viewport?.[0] ?? "?"}×${r.viewport?.[1] ?? "?"}, page height ${r.pageHeight ?? "?"} px`),
    errors.length ? pick(`Errori della console (${errors.length}):\n${list(errors.map((e) => e.text))}`, `Console errors (${errors.length}):\n${list(errors.map((e) => e.text))}`) : pick("Errori della console: nessuno", "Console errors: none"),
    warnings.length ? pick(`Avvisi della console (${warnings.length}):\n${list(warnings.map((e) => e.text))}`, `Console warnings (${warnings.length}):\n${list(warnings.map((e) => e.text))}`) : "",
    failed.length ? pick(`Risorse non caricate (${failed.length}):\n${list(failed)}`, `Resources that failed to load (${failed.length}):\n${list(failed)}`) : pick("Risorse non caricate: nessuna", "Resources that failed to load: none"),
    others.length ? pick(`Altri messaggi della console:\n${list(others.slice(0, 30).map((e) => e.text))}`, `Other console messages:\n${list(others.slice(0, 30).map((e) => e.text))}`) : "",
    pick(`Testo visibile:\n${text || "(vuoto)"}`, `Visible text:\n${text || "(empty)"}`),
    screenshotNote,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** URL della pagina sul server Go Live, con il percorso codificato segmento per segmento. */
export function pageUrl(port: number, path: string): string {
  const clean = path.trim().replace(/^[\\/]+/, "").replace(/\\/g, "/");
  return `http://127.0.0.1:${port}/${clean.split("/").map(encodeURIComponent).join("/")}`;
}
