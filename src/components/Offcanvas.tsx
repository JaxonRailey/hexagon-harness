import { useEffect, type ReactNode } from "react";
import { t } from "../i18n";
import { Icon, type IconName } from "./Icon";

/** Pannello laterale a destra sopra la chat; si chiude con Esc, con la X o cliccando fuori. */
export function Offcanvas({ title, icon, actions, onClose, children }: {
  title: string;
  icon?: IconName;
  /** Azioni nell'intestazione, accanto alla X (es. "Usa i valori globali"). */
  actions?: ReactNode;
  onClose(): void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="offcanvas-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="offcanvas" role="dialog" aria-label={title}>
        <header className="offcanvas-head">
          {icon && <Icon name={icon} size={16} />}
          <strong>{title}</strong>
          {actions}
          <button className="icon-btn" title={t.common.close} aria-label={t.common.close} onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </header>
        <div className="offcanvas-body">{children}</div>
      </aside>
    </div>
  );
}
