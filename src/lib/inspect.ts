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
    return "La pagina non ha finito di caricarsi entro il tempo massimo: potrebbe esserci un ciclo infinito, una risorsa che non risponde o un errore grave prima dell'evento load.";
  }
  let r: PageReport;
  try {
    r = JSON.parse(raw) as PageReport;
  } catch {
    return "Rapporto della pagina non leggibile.";
  }
  const logs = r.logs ?? [];
  const errors = logs.filter((l) => l.level === "error");
  const warnings = logs.filter((l) => l.level === "warn");
  const others = logs.filter((l) => l.level !== "error" && l.level !== "warn");
  const failed = r.failed ?? [];
  const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
  const body = r.text ?? "";
  const text = body.length > MAX_TEXT ? body.slice(0, MAX_TEXT) + "\n[… testo troncato]" : body;
  return [
    `Pagina: ${r.url}`,
    `Titolo: ${r.title || "(nessuno)"}`,
    `Finestra: ${r.viewport?.[0] ?? "?"}×${r.viewport?.[1] ?? "?"}, altezza della pagina ${r.pageHeight ?? "?"} px`,
    errors.length ? `Errori della console (${errors.length}):\n${list(errors.map((e) => e.text))}` : "Errori della console: nessuno",
    warnings.length ? `Avvisi della console (${warnings.length}):\n${list(warnings.map((e) => e.text))}` : "",
    failed.length ? `Risorse non caricate (${failed.length}):\n${list(failed)}` : "Risorse non caricate: nessuna",
    others.length ? `Altri messaggi della console:\n${list(others.slice(0, 30).map((e) => e.text))}` : "",
    `Testo visibile:\n${text || "(vuoto)"}`,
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
