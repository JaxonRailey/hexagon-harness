import type { BudgetLimits, LoopBudget } from "../types";

export const budgetKeys = ["tokens", "minutes", "calls"] as const;
export type BudgetKey = typeof budgetKeys[number];

export function validLimit(key: BudgetKey, value: unknown): value is number {
  return typeof value === "number" && value > 0 && value <= Number.MAX_SAFE_INTEGER &&
    (key === "minutes" ? value >= 1 / 60000 : Number.isSafeInteger(value));
}

export function restrictBudget(ceiling: BudgetLimits = {}, requested: BudgetLimits = {}): BudgetLimits {
  const result: BudgetLimits = {};
  for (const key of budgetKeys) {
    const n = requested[key];
    const limit = Math.min(ceiling[key] ?? Infinity, validLimit(key, n) ? n : Infinity);
    if (validLimit(key, limit)) result[key] = limit;
  }
  return result;
}

export function limitNumber(key: BudgetKey, raw: string): number {
  const text = raw.trim();
  if (key === "minutes") return /^\d+(?:[.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : NaN;
  if (/^\d+$/.test(text)) return Number(text);
  return /^\d{1,3}([., ]\d{3})+$/.test(text) ? Number(text.replace(/[., ]/g, "")) : NaN;
}

/** Solo istruzioni esplicite nel testo dell'utente, mai argomenti generati dal modello. */
export function promptBudget(text: string): BudgetLimits {
  const limits: BudgetLimits = {};
  text = text.replace(/\b(\d+)\s*(?:ore|ora|hours?|h)\s*(?:e|and)?\s*(\d+)\s*(?:minut[io]|minutes?|mins?)\b/gi,
    (_, h, m) => String(Number(h) * 60 + Number(m)) + " min");
  const pattern = /\b(\d+(?:[.,]\d+)*)\s*(tokens?|chiamat[ae](?: api)?|(?:api )?calls?|minut[io]|minutes?|mins?|ore|ora|hours?|h)\b/giu;
  const prefix = /(?:\b(?:budget|limite|limit|massimo|max|maximum|non superare|non oltre|entro|fino a|no more than|at most|up to|capped at|usa|use|fermati dopo|stop after)\b)[ \t]*(?:(?:di|of|massimo|massima|max|maximum|per|del loop|is|è|:|=)\s*)*$/iu;
  let end = -1;
  for (const m of text.matchAll(pattern)) {
    const unit = m[2].toLowerCase();
    const key: BudgetKey = unit.startsWith("token") ? "tokens" : /^(chiam|api|call)/.test(unit) ? "calls" : "minutes";
    const before = text.slice(Math.max(0, m.index! - 100), m.index);
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 30);
    const joined = end >= 0 && /^\s*(?:,|e|and|ed|, e|, and)\s*$/i.test(text.slice(end, m.index));
    if (!prefix.test(before) && !joined && !/^\s+(?:al massimo|max|massimo|maximum)\b/i.test(after) &&
        !(key === "minutes" && /\b(?:per|for|durata|duration|lavora|work)\s*$/i.test(before))) continue;
    const n = limitNumber(key, m[1]);
    const value = key === "minutes" && /^(or|h)/.test(unit) ? n * 60 : n;
    if (validLimit(key, value)) {
      limits[key] = Math.min(limits[key] ?? Infinity, value);
      end = m.index! + m[0].length;
    }
  }
  return limits;
}

export function consumed(b: LoopBudget) {
  return { tokens: b.tokens, calls: b.calls, minutes: b.elapsedMs / 60000 };
}

export function budgetStop(b: LoopBudget): BudgetKey | undefined {
  const used = consumed(b);
  return budgetKeys.find(key => used[key] >= (b.limits[key] ?? Infinity));
}
