import { useEffect, useSyncExternalStore } from "react";
import { t } from "../i18n";
import { dialog } from "../lib/dialog";

/** Finestra delle domande sì/no dell'app (vedi `ask` in lib/ui). */
export function DialogHost() {
  const req = useSyncExternalStore(dialog.subscribe, dialog.current);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        req.resolve(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [req]);

  if (!req) return null;
  return (
    <div className="modal-backdrop dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && req.resolve(false)}>
      <div className="modal dialog" role="alertdialog" aria-modal="true" aria-labelledby={`dialog-${req.id}`}>
        <h2 id={`dialog-${req.id}`}>{req.title ?? t.dialog.title}</h2>
        <p className="dialog-message">{req.message}</p>
        <div className="modal-actions">
          <span className="spacer" />
          {/* Il fuoco va sulla scelta più sicura: Invio conferma solo se l'azione non è distruttiva. */}
          <button className="btn" autoFocus={req.danger} onClick={() => req.resolve(false)}>
            {req.cancelLabel ?? t.common.cancel}
          </button>
          <button className={"btn " + (req.danger ? "btn-danger" : "btn-primary")} autoFocus={!req.danger} onClick={() => req.resolve(true)}>
            {req.confirmLabel ?? t.dialog.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
