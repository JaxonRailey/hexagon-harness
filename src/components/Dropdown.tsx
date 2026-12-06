import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n";
import { Icon, type IconName } from "./Icon";

export interface DropdownOption {
  value: string;
  label: string;
  hint?: string;
  /** Intestazione del gruppo: le voci consecutive con lo stesso gruppo stanno sotto un unico titolo. */
  group?: string;
}

interface Props {
  value: string;
  options: DropdownOption[];
  onChange(value: string): void;
  icon?: IconName;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  /** pill: barra della chat · small: composer · field: moduli */
  variant?: "pill" | "small" | "field";
  /** Evidenzia il pulsante (es. knowledge attiva). */
  active?: boolean;
  /** Ricerca nel menu; di default compare con più di 8 voci. */
  searchable?: boolean;
  /** Testo del pulsante quando è scelta la voce vuota (""), al posto della sua etichetta nel menu. */
  emptyLabel?: string;
}

const MENU_MAX_HEIGHT = 320;

/** Menu a tendina personalizzato: sostituisce <select>, che su Windows non si può rendere gradevole. */
export function Dropdown({ value, options, onChange, icon, placeholder, disabled, title, variant = "field", active, searchable, emptyLabel }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [style, setStyle] = useState<CSSProperties>({});
  // Incrementato al ridimensionamento della finestra, per riposizionare il menu.
  const [tick, setTick] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const selected = options.find((o) => o.value === value);
  const showSearch = searchable ?? options.length > 8;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q) || o.group?.toLowerCase().includes(q)) : options;
  }, [options, query]);

  // Posizione del menu: sotto il pulsante, oppure sopra se in basso non c'è spazio (es. composer).
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const up = below < Math.min(MENU_MAX_HEIGHT, 60 + options.length * 38) && r.top > below;
    const width = Math.max(r.width, 240);
    const left = Math.min(r.left, window.innerWidth - width - 12);
    setStyle({
      left,
      minWidth: width,
      maxHeight: Math.min(MENU_MAX_HEIGHT, (up ? r.top : below) - 8),
      ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
    });
  }, [open, options.length, tick]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(Math.max(0, options.findIndex((o) => o.value === value)));
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setOpen(false);
    };
    const onResize = () => setTick((n) => n + 1);
    document.addEventListener("mousedown", close);
    window.addEventListener("resize", onResize);
    requestAnimationFrame(() => (showSearch ? search.current : menu.current)?.focus());
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  useEffect(() => {
    menu.current?.querySelector(`[data-index="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const choose = (v: string) => {
    onChange(v);
    setOpen(false);
    trigger.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(filtered.length - 1, c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filtered[cursor]) choose(filtered[cursor].value);
    } else if (e.key === "Escape" || e.key === "Tab") {
      setOpen(false);
      trigger.current?.focus();
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`dd dd-${variant}` + (active ? " dd-active" : "") + (open ? " dd-open" : "")}
        title={title}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon && <Icon name={icon} size={variant === "small" ? 13 : 15} />}
        <span className={"dd-label" + (selected ? "" : " dd-placeholder")}>{(value === "" && emptyLabel) || (selected?.label ?? placeholder ?? t.common.choose)}</span>
        <svg className="dd-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open &&
        createPortal(
          <div ref={menu} className="dd-menu" style={style} role="listbox" tabIndex={-1} onKeyDown={onKeyDown}>
            {showSearch && (
              <div className="dd-search">
                <input
                  ref={search}
                  value={query}
                  placeholder={t.common.search}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setCursor(0);
                  }}
                />
              </div>
            )}
            <div className="dd-options">
              {filtered.length === 0 && <div className="dd-empty">{t.common.noResults}</div>}
              {filtered.map((o, i) => [
                o.group && o.group !== filtered[i - 1]?.group && (
                  <div key={`g:${i}`} className="dd-group" role="presentation">{o.group}</div>
                ),
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={o.value === value}
                  data-index={i}
                  className={"dd-option" + (i === cursor ? " dd-cursor" : "") + (o.value === value ? " dd-selected" : "")}
                  onMouseEnter={() => setCursor(i)}
                  onClick={() => choose(o.value)}
                >
                  <span className="dd-option-text">
                    <span>{o.label}</span>
                    {o.hint && <small>{o.hint}</small>}
                  </span>
                  {o.value === value && (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"
                      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M5 12l5 5 9-10" />
                    </svg>
                  )}
                </button>,
              ])}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
