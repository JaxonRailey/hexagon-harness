/**
 * Tutte le stringhe dell'interfaccia, in italiano (locales/it.ts) e inglese (locales/en.ts).
 * `t` si usa come un oggetto normale (t.nav.newChat): legge sempre la lingua attiva.
 * La lingua è scelta una volta all'avvio: dalle Impostazioni, altrimenti dal dispositivo
 * (italiano se il dispositivo è in italiano, inglese in ogni altro caso). Cambiandola l'interfaccia si ricarica.
 */
import { en } from "./locales/en";
import { it } from "./locales/it";
import type { Locale } from "./locales/types";

export type Lang = "it" | "en";
export type LangChoice = Lang | "auto";

const KEY = "hexagon.lang";

/** Lingua del dispositivo: italiano solo se il dispositivo è in italiano. */
export function deviceLang(languages?: readonly string[]): Lang {
  const list = languages ?? (typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]);
  return /^it\b/i.test(list[0] ?? "") ? "it" : "en";
}

export function langChoice(): LangChoice {
  try {
    const v = typeof window === "undefined" ? null : localStorage.getItem(KEY);
    return v === "it" || v === "en" ? v : "auto";
  } catch {
    return "auto";
  }
}

function resolve(): Lang {
  const choice = langChoice();
  if (choice !== "auto") return choice;
  // Senza interfaccia (test in Node) si resta sull'italiano, la lingua di riferimento, salvo HEXAGON_LANG=en.
  if (typeof window === "undefined") return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HEXAGON_LANG === "en" ? "en" : "it";
  return deviceLang();
}

export const lang: Lang = resolve();

/** Salva la scelta e ricarica l'interfaccia per applicarla. */
export function setLangChoice(choice: LangChoice) {
  try {
    if (choice === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    /* archivio non disponibile: la scelta non si salva */
  }
  location.reload();
}

export const t: Locale = lang === "en" ? en : it;

/** Codice per date e numeri (toLocaleString). */
export const locale = lang === "en" ? "en-US" : "it-IT";

if (typeof document !== "undefined") document.documentElement.lang = lang;

/** Testo nella lingua attiva, per i messaggi interni (errori degli strumenti, note al modello) che non stanno in locales/. */
export const pick = <T>(it: T, en: T): T => (lang === "en" ? en : it);
