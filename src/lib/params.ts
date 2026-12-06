import { t, pick } from "../i18n";
import type { ModelParams } from "../types";

export type ParamKey = keyof ModelParams;

export interface ParamSpec {
  key: ParamKey;
  /** Nome del campo nel corpo di `/chat/completions`. */
  api: string;
  min?: number;
  max?: number;
  step: number;
  integer?: boolean;
  /** Corsa dello slider (per i parametri senza massimo è un limite pratico; il campo numerico va oltre). */
  slider?: { min: number; max: number };
  /** Posizione dello slider quando il parametro non è impostato (valore tipico dei provider). */
  typical?: number;
}

/** Parametri di generazione, nell'ordine in cui si mostrano. */
export const PARAMS: ParamSpec[] = [
  { key: "temperature", api: "temperature", min: 0, max: 2, step: 0.05, typical: 1 },
  { key: "topP", api: "top_p", min: 0, max: 1, step: 0.01, typical: 1 },
  { key: "topK", api: "top_k", min: 0, step: 1, integer: true, slider: { min: 0, max: 200 }, typical: 40 },
  { key: "minP", api: "min_p", min: 0, max: 1, step: 0.01, typical: 0 },
  { key: "frequencyPenalty", api: "frequency_penalty", min: -2, max: 2, step: 0.05, typical: 0 },
  { key: "presencePenalty", api: "presence_penalty", min: -2, max: 2, step: 0.05, typical: 0 },
  { key: "repeatPenalty", api: "repeat_penalty", min: 0, max: 2, step: 0.01, typical: 1 },
  // -1 = tutto il contesto (llama.cpp, Ollama).
  { key: "repeatLastN", api: "repeat_last_n", min: -1, step: 1, integer: true, slider: { min: -1, max: 2048 }, typical: 64 },
  { key: "maxTokens", api: "max_tokens", min: 1, step: 1, integer: true, slider: { min: 1, max: 32768 }, typical: 4096 },
  // Il seed è un identificativo, non una quantità: solo campo numerico.
  { key: "seed", api: "seed", step: 1, integer: true },
];

/** Corsa dello slider di un parametro, o null se il parametro non ha slider. */
export function sliderRange(p: ParamSpec): { min: number; max: number } | null {
  if (p.slider) return p.slider;
  return p.min !== undefined && p.max !== undefined ? { min: p.min, max: p.max } : null;
}

/** Regola di un parametro, in parole (per errori e suggerimenti). */
export function paramRule(p: ParamSpec): string {
  if (!p.integer) return t.params.ruleNumber(p.min!, p.max!);
  return p.min === undefined ? t.params.ruleAnyInteger : t.params.ruleInteger(p.min);
}

/** Intervallo breve mostrato accanto al campo (es. "0 – 2", "≥ 1", "intero"). */
export function paramRange(p: ParamSpec): string {
  if (p.min !== undefined && p.max !== undefined) return t.params.range(String(p.min), String(p.max));
  return p.min !== undefined ? t.params.rangeMin(String(p.min)) : t.params.any;
}

export function validParam(p: ParamSpec, v: unknown): v is number {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  if (p.integer && !Number.isInteger(v)) return false;
  if (p.min !== undefined && v < p.min) return false;
  return p.max === undefined || v <= p.max;
}

/** Tiene solo i parametri validi; gli altri diventano errori in italiano. */
export function cleanParams(raw: unknown, where = "modelParams"): { params: ModelParams; errors: string[] } {
  const params: ModelParams = {};
  const errors: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { params, errors: [pick(`«${where}» deve essere un oggetto.`, `"${where}" must be an object.`)] };
  }
  const obj = raw as Record<string, unknown>;
  for (const p of PARAMS) {
    const v = obj[p.key];
    if (v === undefined || v === null) continue;
    if (validParam(p, v)) params[p.key] = v;
    else errors.push(t.params.invalid(`${where}.${p.key}`, paramRule(p)));
  }
  return { params, errors };
}

/** Valori effettivi: ogni livello prevale, campo per campo, su quelli prima (es. globali → workspace → chat). */
export function mergeParams(...levels: (ModelParams | undefined)[]): ModelParams {
  const out: ModelParams = {};
  for (const level of levels) {
    for (const p of PARAMS) if (level?.[p.key] !== undefined) out[p.key] = level[p.key];
  }
  return out;
}

/** Parametri nei nomi dell'API; `undefined` se non ce n'è nessuno. */
export function apiParams(p: ModelParams): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const spec of PARAMS) if (p[spec.key] !== undefined) out[spec.api] = p[spec.key]!;
  return Object.keys(out).length ? out : undefined;
}

export function hasParams(p?: ModelParams): boolean {
  return !!p && PARAMS.some((spec) => p[spec.key] !== undefined);
}
