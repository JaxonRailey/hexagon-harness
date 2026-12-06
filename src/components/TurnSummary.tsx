import { useState } from "react";
import { locale, t } from "../i18n";
import { formatDuration, type TurnSummary as Summary } from "../lib/turn";
import { Icon } from "./Icon";

/**
 * Riga compatta a fine turno: cosa ha fatto l'agente (file, comandi, strumenti, memoria, token, durata).
 * Un clic apre l'elenco dettagliato; "Annulla" c'è solo se il turno ha effetti annullabili.
 */
export function TurnSummary({ summary, tokens, undoable, disabled, onShowFiles, onUndo }: {
  summary: Summary;
  /** Token nel riepilogo (funzionalità "Dettagli"). */
  tokens: boolean;
  undoable: boolean;
  disabled?: boolean;
  onShowFiles(): void;
  onUndo(): void;
}) {
  const [open, setOpen] = useState(false);
  const { files, commands, tools, memory, usage, duration } = summary;
  const toolCount = tools.reduce((n, x) => n + x.count, 0);
  const n = (x: number) => x.toLocaleString(locale);
  const parts = [
    files.length > 0 && t.chat.changes(files.length),
    commands.length > 0 && t.turn.commands(commands.length),
    toolCount > 0 && t.turn.tools(toolCount),
    memory > 0 && t.turn.memory(memory),
    tokens && usage && t.turn.tokens(n(usage.input + usage.output), !!usage.estimated),
    duration !== undefined && formatDuration(duration),
  ].filter((p): p is string => !!p);

  return (
    <div className={"turn-summary" + (open ? " open" : "")}>
      <div className="turn-summary-row">
        <button className="turn-summary-toggle" aria-expanded={open} title={open ? t.turn.hide : t.turn.show} onClick={() => setOpen(!open)}>
          <Icon name="chevron" size={12} className={"turn-chevron" + (open ? " open" : "")} />
          {parts.map((p, i) => (
            <span key={p}>{i > 0 && <span className="turn-dot">·</span>}{p}</span>
          ))}
        </button>
        {undoable && (
          <button className="link-btn small" disabled={disabled} title={t.turn.undoHint} onClick={onUndo}>
            <Icon name="undo" size={13} /> {t.chat.undo}
          </button>
        )}
      </div>
      {open && (
        <div className="turn-summary-body">
          {files.length > 0 && (
            <section>
              <div className="turn-summary-title">{t.turn.filesTitle}</div>
              {files.map((f) => (
                <button key={f.path} className="turn-item turn-item-link" title={t.turn.openChanges} onClick={onShowFiles}>
                  <Icon name="file" size={13} />
                  <span className="mono grow">{f.path}</span>
                  <span className={"badge" + (f.created ? " badge-ok" : "")}>{f.created ? t.chat.newFileBadge : t.chat.modifiedBadge}</span>
                </button>
              ))}
            </section>
          )}
          {commands.length > 0 && (
            <section>
              <div className="turn-summary-title">{t.turn.commandsTitle}</div>
              {commands.map((c, i) => (
                <div key={i} className={"turn-item" + (c.error ? " turn-item-error" : "")}>
                  <Icon name="terminal" size={13} />
                  <span className="mono grow">$ {c.command}</span>
                  {c.error && <span className="small">{t.turn.failed}</span>}
                </div>
              ))}
            </section>
          )}
          {tools.length > 0 && (
            <section>
              <div className="turn-summary-title">{t.turn.toolsTitle}</div>
              {tools.map((x) => (
                <div key={x.name} className={"turn-item" + (x.errors ? " turn-item-error" : "")}>
                  <Icon name="tool" size={13} />
                  <span className="mono grow">{x.name}</span>
                  {x.errors > 0 && <span className="small">{t.turn.errors(x.errors)}</span>}
                  {x.count > 1 && <span className="small muted">×{x.count}</span>}
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
