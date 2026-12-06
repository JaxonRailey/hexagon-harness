import { useEffect, useState } from "react";
import { t } from "../i18n";
import { formatElapsed } from "../lib/text";
import { Icon } from "./Icon";

/** Tempo trascorso da `since`; si aggiorna ogni secondo finché non c'è `until`. */
export function Elapsed({ since, until, title = t.chat.elapsed }: { since: number; until?: number; title?: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (until) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return (
    <span className="elapsed" title={title}>
      <Icon name="clock" size={13} /> {formatElapsed((until ?? now) - since)}
    </span>
  );
}
