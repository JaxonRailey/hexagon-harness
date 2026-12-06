import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";

/** Testo su una riga con i puntini: un clic lo apre per intero. Se ci sta tutto, non c'è nulla da aprire. */
export function ExpandableText({ text, className = "" }: { text: string; className?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setLong(el.scrollWidth > el.clientWidth);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <button ref={ref} className={`expand-text ${open ? "open" : ""} ${className}`} disabled={!long} aria-expanded={long ? open : undefined}
      title={long ? (open ? t.multi.showLess : t.multi.showMore) : undefined} onClick={() => setOpen(!open)}>
      {text}
    </button>
  );
}
