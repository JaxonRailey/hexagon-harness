import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { hasParams, PARAMS, paramRange, sliderRange, validParam, type ParamSpec } from "../lib/params";
import type { ModelParams } from "../types";
import { Icon } from "./Icon";

/** Attesa prima di salvare mentre si trascina lo slider, per non scrivere a ogni passo. */
const SAVE_DELAY = 350;

function ParamField({ spec, value, fallback, onChange }: {
  spec: ParamSpec;
  value?: number;
  /** Valore usato se il campo non è impostato (globale nella chat), se c'è. */
  fallback?: number;
  onChange(v: number | undefined): void;
}) {
  const range = sliderRange(spec);
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setText(value === undefined ? "" : String(value)), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const n = Number(text.replace(",", "."));
  const set = text.trim() !== "";
  const bad = set && !validParam(spec, n);
  const commit = (next: number | undefined, delay = 0) => {
    clearTimeout(timer.current);
    if (next === value) return;
    timer.current = setTimeout(() => onChange(next), delay);
  };
  // Senza valore lo slider sta sul valore che verrà usato, attenuato.
  const shown = set && !bad ? n : fallback ?? spec.typical ?? range?.min ?? 0;

  return (
    <div className={"param-field" + (set ? "" : " param-unset")}>
      <div className="param-head">
        <span className="param-name">{t.params.labels[spec.key]}</span>
        <span className="small muted">{paramRange(spec)}</span>
        {set && (
          <button className="icon-btn param-reset" title={t.params.reset} aria-label={t.params.reset} onClick={() => commit(undefined)}>
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      <div className="param-controls">
        {range && (
          <input type="range" min={range.min} max={range.max} step={spec.step}
            value={Math.min(range.max, Math.max(range.min, shown))}
            aria-label={t.params.labels[spec.key]}
            onChange={(e) => {
              setText(e.target.value);
              commit(Number(e.target.value), SAVE_DELAY);
            }} />
        )}
        <input type="number" inputMode="decimal" className={"param-number" + (bad ? " input-bad" : "") + (range ? "" : " param-number-wide")}
          min={spec.min} max={spec.max} step={spec.step} value={text}
          placeholder={fallback !== undefined ? String(fallback) : t.params.providerDefault}
          onChange={(e) => setText(e.target.value)}
          // Il numero scritto si salva uscendo dal campo; un valore non valido torna a quello salvato.
          onBlur={() => {
            if (!set) return commit(undefined);
            if (validParam(spec, n)) return commit(n);
            setText(value === undefined ? "" : String(value));
          }} />
      </div>
    </div>
  );
}

/** Parametri del modello con slider; un campo non impostato mostra il valore che verrà usato al suo posto. */
export function ParamsFields({ value, fallback, resetHint, onChange }: {
  value?: ModelParams;
  /** Valori usati quando un campo è vuoto (nella chat: quelli globali). */
  fallback?: ModelParams;
  /** Spiegazione del tasto Reset (cosa succede togliendo tutti i valori). */
  resetHint: string;
  onChange(next: ModelParams): void;
}) {
  // L'ultima versione dei valori: due salvataggi ravvicinati non si sovrascrivono.
  const latest = useRef(value);
  latest.current = value;
  const set = (key: keyof ModelParams, v: number | undefined) => {
    const next = { ...latest.current };
    if (v === undefined) delete next[key];
    else next[key] = v;
    latest.current = next;
    onChange(next);
  };
  return (
    <div className="params">
      <div className="params-toolbar">
        <button className="btn btn-small" title={resetHint} disabled={!hasParams(value)}
          onClick={() => {
            latest.current = {};
            onChange({});
          }}>
          <Icon name="refresh" size={14} /> {t.params.resetAll}
        </button>
      </div>
      <div className="params-grid">
        {PARAMS.map((spec) => (
          <ParamField key={spec.key} spec={spec} value={value?.[spec.key]} fallback={fallback?.[spec.key]}
            onChange={(v) => set(spec.key, v)} />
        ))}
      </div>
      <p className="small muted">{t.params.nonStandard}</p>
    </div>
  );
}
