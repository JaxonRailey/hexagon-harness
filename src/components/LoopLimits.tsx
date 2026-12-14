import { useEffect, useState } from "react";
import { locale, t } from "../i18n";
import type { BudgetLimits, LoopBudget } from "../types";
import { budgetKeys, consumed, limitNumber, promptBudget, restrictBudget, validLimit } from "../lib/budget";
import { Icon } from "./Icon";
import { activeBudget } from "../lib/budgetMeter";

export function LimitEditor({ value, ceiling, save }: {
  value?: BudgetLimits; ceiling?: BudgetLimits; save: (limits: BudgetLimits) => void | Promise<void>;
}) {
  const [values, setValues] = useState(() => Object.fromEntries(budgetKeys.map(k => [k, String(value?.[k] ?? "")])));
  const [saved, setSaved] = useState(false);
  const limits: BudgetLimits = {};
  let invalid = false;
  for (const key of budgetKeys) {
    if (!values[key].trim()) continue;
    const n = limitNumber(key, values[key]);
    if (!validLimit(key, n) || n > (ceiling?.[key] ?? Infinity)) invalid = true;
    else limits[key] = n;
  }
  return <div className="loop-limits">
    <div className="limit-fields">
      {budgetKeys.map(key => <label key={key} className="field">
        <span>{t.budget.labels[key]}</span>
        <input inputMode={key === "minutes" ? "decimal" : "numeric"} value={values[key]}
          placeholder={ceiling?.[key]?.toLocaleString(locale) ?? t.budget.empty}
          onChange={e => { setSaved(false); setValues({ ...values, [key]: e.target.value }); }} />
      </label>)}
    </div>
    {invalid && <span className="warn-text small">{t.budget.invalid}</span>}
    <button type="button" className="btn btn-small" disabled={invalid} onClick={async () => {
      await save(restrictBudget(ceiling, limits));
      setSaved(true);
    }}>{saved ? t.budget.saved : t.budget.save}</button>
  </div>;
}

export function LimitPreview({ text, ceiling }: { text: string; ceiling?: BudgetLimits }) {
  const requested = promptBudget(text);
  if (!Object.keys(requested).length) return null;
  const limits = restrictBudget(ceiling, requested);
  return <div className="banner banner-info">{t.budget.preview} · {budgetKeys.filter(k => limits[k])
    .map(k => t.budget.labels[k] + " " + limits[k]!.toLocaleString(locale)).join(" · ")}</div>;
}

export function LoopLimits({ id, budget, running, ceiling, save, compact }: {
  compact?: boolean; id: string; budget: LoopBudget; running: boolean; ceiling?: BudgetLimits; save?: (limits: BudgetLimits) => void;
}) {
  const [, tick] = useState(0);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [running, id]);
  const current = running ? activeBudget(id) ?? budget : budget;
  const used = consumed(current);
  const near = budgetKeys.some(k => used[k] >= (current.limits[k] ?? Infinity) * 0.8);
  const meters = <>
    <div className="limit-fields">
      {budgetKeys.map(key => {
        const limit = current.limits[key];
        const value = used[key];
        return <span key={key} className="limit-meter">
          <span>{t.budget.labels[key]}</span> <span>{key === "tokens" && current.estimated && "≈"}
          {value.toLocaleString(locale, { maximumFractionDigits: 2 })}
          {limit && " / " + limit.toLocaleString(locale)}</span>
          {limit && <progress aria-label={t.budget.labels[key]} max={limit} value={Math.min(limit, value)} />}
        </span>;
      })}
    </div>
    {save && <details onToggle={e => setEditing(e.currentTarget.open)}>
      <summary>{t.budget.edit}</summary>
      <p className="small muted">{t.budget.local}</p>
      {editing && <LimitEditor value={current.limits} ceiling={ceiling} save={save} />}
    </details>}
  </>;
  return <div className="loop-limits">
    {compact ? <details className="loop-usage">
      <summary><Icon name="sliders" size={14} />{t.budget.title}<Icon name="chevron" size={13} /></summary>
      {meters}
    </details> : meters}
    {near && running && <span role="status" className="warn-text small">{t.budget.near}</span>}
  </div>;
}
