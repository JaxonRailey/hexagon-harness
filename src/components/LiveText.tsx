import { useEffect, useRef, type WheelEvent } from "react";
import { lastLine } from "../lib/text";

/** Tiene in fondo un riquadro che si riempie, finché l'utente non risale a leggere. */
export function useFollow<T extends HTMLElement>(text: string) {
  const ref = useRef<T>(null);
  const stick = useRef(true);
  const top = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    top.current = el.scrollTop;
  }, [text]);
  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    stick.current = el.scrollTop >= top.current && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    top.current = el.scrollTop;
  };
  // La rotellina si sente subito: con il testo in arrivo, l'evento di scorrimento arriverebbe dopo il riposizionamento.
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY < 0) stick.current = false;
  };
  return { ref, onScroll, onWheel };
}

/** Ultima riga del testo in arrivo, a destra dell'intestazione. */
export function LiveTail({ text }: { text: string }) {
  return <span className="live-tail mono"><span>{lastLine(text)}</span></span>;
}

/** Riga di attesa: non c'è ancora nulla da aprire, ma si dice cosa sta succedendo. */
export function WaitingRow({ text }: { text: string }) {
  return (
    <div className="thinking-row">
      <div className="thinking"><span /><span /><span /></div>
      {text}
    </div>
  );
}
