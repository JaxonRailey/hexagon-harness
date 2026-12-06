import { useEffect, useRef } from "react";
import type { Assistant } from "../types";
import { locale } from "../i18n";
import { dialog, type AskOptions } from "./dialog";

/** Porta in vista l'elemento quando cambia `key` (es. il modulo sotto l'elenco, alla scelta di una voce). */
export function useScrollIntoView<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (key !== undefined && key !== null) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [key]);
  return ref;
}

/** Domanda sì/no con la finestra dell'app (mai quelle native del sistema o del browser). */
export function ask(message: string, opts?: AskOptions): Promise<boolean> {
  return dialog.ask(message, opts);
}

/** Anteprima di un assistente: la descrizione, altrimenti l'inizio del system prompt. */
export function assistantPreview(a: Pick<Assistant, "description" | "systemPrompt">): string {
  return a.description?.trim() || a.systemPrompt.trim();
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
}

/** Ultima parte di un percorso, per mostrare il nome della cartella. */
export function baseName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
