import { useEffect, useRef } from "react";
import { Icon, type IconName } from "./Icon";

export interface SuggestItem {
  key: string;
  label: string;
  hint?: string;
  icon?: IconName;
}

/** Menu dei suggerimenti sopra il composer (@file e /comandi). La tastiera è gestita dalla textarea. */
export function ComposerSuggest({ title, items, cursor, empty, onPick, onHover }: {
  title: string;
  items: SuggestItem[];
  cursor: number;
  empty: string;
  onPick(index: number): void;
  onHover(index: number): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  return (
    <div className="suggest-menu" role="listbox">
      <div className="suggest-title">{title}</div>
      <div className="dd-options" ref={list}>
        {items.length === 0 && <div className="dd-empty">{empty}</div>}
        {items.map((it, i) => (
          <button
            key={it.key}
            type="button"
            data-index={i}
            className={"dd-option" + (i === cursor ? " dd-cursor" : "")}
            // mousedown invece di click: la textarea non perde il focus
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(i);
            }}
            onMouseEnter={() => onHover(i)}
          >
            {it.icon && <Icon name={it.icon} size={14} />}
            <span className="dd-option-text">
              <span className="mono">{it.label}</span>
              {it.hint && <small>{it.hint}</small>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
