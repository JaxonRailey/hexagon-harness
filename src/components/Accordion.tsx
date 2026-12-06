import { useState, type ReactNode } from "react";
import { Icon } from "./Icon";

/** Sezione apribile (es. "Avanzate" nei moduli), con lo stesso aspetto dei riquadri della pagina Provider. */
export function Accordion({ title, hint, defaultOpen = false, children }: {
  title: string;
  /** Testo breve a destra dell'intestazione, es. quante impostazioni sono attive. */
  hint?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={"collapse" + (open ? " open" : "")}>
      <button type="button" className="collapse-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="chevron" size={15} className="collapse-chevron" />
        <span className="collapse-title"><strong>{title}</strong></span>
        {hint && <span className="small muted">{hint}</span>}
      </button>
      {open && <div className="collapse-body">{children}</div>}
    </div>
  );
}
