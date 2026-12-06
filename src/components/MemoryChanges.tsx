import { t } from "../i18n";
import type { MemoryChange } from "../types";
import { Icon, type IconName } from "./Icon";

const ACTION: Record<MemoryChange["action"], { icon: IconName; label: string }> = {
  add: { icon: "plus", label: t.memory.actionAdd },
  update: { icon: "pencil", label: t.memory.actionUpdate },
  remove: { icon: "minus", label: t.memory.actionRemove },
};

/** Box a fine risposta: cosa è cambiato nella memoria in questo turno, con Annulla. */
export function MemoryChanges({ changes, disabled, onUndo, onOpen }: {
  changes: MemoryChange[];
  disabled: boolean;
  onUndo(): void;
  onOpen(): void;
}) {
  if (!changes.length) return null;
  const undone = changes.every((c) => c.undone);
  return (
    <section className={"memory-box" + (undone ? " undone" : "")} aria-label={t.memory.boxTitle}>
      <header className="memory-box-head">
        <span className="memory-box-icon"><Icon name="brain" size={15} /></span>
        <strong>{undone ? t.memory.undoneTitle : t.memory.boxTitle}</strong>
        <span className="memory-box-count">{t.memory.changes(changes.length)}</span>
        <span className="spacer" />
        <button className="link-btn small" onClick={onOpen}>{t.memory.open}</button>
        {!undone && (
          <button className="btn btn-small memory-undo" disabled={disabled} onClick={onUndo}>
            <Icon name="undo" size={13} /> {t.memory.undo}
          </button>
        )}
      </header>
      <ul className="memory-box-list">
        {changes.map((c) => (
          <li key={c.at + c.text} className={`memory-row memory-${c.action}`}>
            <span className="memory-row-icon" title={ACTION[c.action].label} aria-label={ACTION[c.action].label}>
              <Icon name={ACTION[c.action].icon} size={12} />
            </span>
            <div className="memory-row-body">
              <div className="memory-row-meta">
                <span className="memory-row-action">{ACTION[c.action].label}</span>
                <span className="memory-scope">{c.scope === "global" ? t.memory.scopeGlobalLabel : t.memory.scopeProjectLabel}</span>
              </div>
              <p className="memory-row-text">{c.text}</p>
              {c.action === "update" && c.previous && <p className="memory-row-prev">{c.previous}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
