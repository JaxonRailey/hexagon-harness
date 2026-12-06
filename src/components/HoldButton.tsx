import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

interface Props {
  /** Chiamata solo se il pulsante resta premuto per tutta la durata. */
  onHold(): void;
  /** Millisecondi di pressione richiesti. */
  duration?: number;
  title: string;
  /** Con un'etichetta è un pulsante con testo: il cerchio si riempie intorno all'icona e `className` sostituisce `icon-btn`. */
  label?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * Pulsante a pressione prolungata: tenendolo premuto, il bordo di un cerchio si riempie intorno all'icona;
 * a cerchio completo parte l'azione. Rilasciando prima, non succede nulla.
 * Funziona con mouse, tocco e tastiera (Invio o Spazio tenuti premuti).
 */
export function HoldButton({ onHold, duration = 1500, title, label, className = "", children }: Props) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const cancel = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  };

  const start = () => {
    if (timer.current !== undefined) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      onHold();
    }, duration);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const ring = (
    <svg className="hold-ring" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" pathLength={100} />
    </svg>
  );

  return (
    <button
      type="button"
      className={`${label === undefined ? "icon-btn " : ""}hold-btn${holding ? " holding" : ""} ${className}`}
      title={title}
      aria-label={title}
      style={{ "--hold-duration": `${duration}ms` } as CSSProperties}
      // Il pulsante sta dentro elementi cliccabili (es. la riga della chat): il clic non deve arrivarci.
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        start();
      }}
      // Rilasciare o spostarsi fuori dal pulsante annulla.
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      draggable={false}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          start();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === "Enter" || e.key === " ") cancel();
      }}
      onBlur={cancel}
    >
      {label === undefined ? (
        <>
          {ring}
          {children}
        </>
      ) : (
        <>
          <span className="hold-icon">
            {ring}
            {children}
          </span>
          {label}
        </>
      )}
    </button>
  );
}
