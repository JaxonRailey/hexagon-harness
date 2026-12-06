import { useState } from "react";
import { t } from "../i18n";
import type { Chat, FileChange, Snapshot } from "../types";
import { Diff } from "./Diff";
import { Icon } from "./Icon";

interface Turn {
  turnId: string;
  prompt: string;
  changes: FileChange[];
  snapshot?: Snapshot;
}

/** Modifiche e istantanee raggruppate per messaggio dell'utente, dal più recente. */
export function groupByTurn(chat: Chat): Turn[] {
  const turns = new Map<string, Turn>();
  const turnOf = (turnId: string) => {
    let turn = turns.get(turnId);
    if (!turn) {
      const prompt = chat.messages.find((m) => m.id === turnId)?.content ?? "";
      turn = { turnId, prompt, changes: [] };
      turns.set(turnId, turn);
    }
    return turn;
  };
  for (const c of chat.changes ?? []) turnOf(c.turnId).changes.push(c);
  for (const s of chat.snapshots ?? []) turnOf(s.turnId).snapshot = s;
  // In ordine di conversazione, dal più recente.
  const order = chat.messages.map((m) => m.id);
  return [...turns.values()].sort((a, b) => order.indexOf(b.turnId) - order.indexOf(a.turnId));
}

function ChangeRow({ change }: { change: FileChange }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="change">
      <button className="change-head" onClick={() => setOpen(!open)}>
        <Icon name="file" size={14} />
        <span className="mono grow">{change.path}</span>
        <span className={"badge" + (change.before === null ? " badge-ok" : "")}>
          {change.before === null ? t.chat.newFileBadge : t.chat.modifiedBadge}
        </span>
        <span className="tool-toggle">{open ? "▾" : "▸"}</span>
      </button>
      {open && <Diff before={change.before} after={change.after} />}
    </div>
  );
}

export function ChangesPanel({ chat, busy, onUndo, onClose }: {
  chat: Chat;
  busy: boolean;
  onUndo(turnId: string): void;
  onClose(): void;
}) {
  const turns = groupByTurn(chat);
  return (
    <aside className="changes-panel">
      <div className="changes-head">
        <h2>{t.chat.changesTitle}</h2>
        <button className="icon-btn" onClick={onClose} title={t.common.close}>
          <Icon name="x" />
        </button>
      </div>
      <p className="small muted">{t.chat.changesNote}</p>
      {turns.length === 0 && <p className="muted">{t.chat.changesEmpty}</p>}
      {turns.map((turn) => (
        <section key={turn.turnId} className="changes-turn">
          <div className="row">
            <span className="grow small clamp">«{turn.prompt}»</span>
            {(turn.changes.length > 0 || turn.snapshot?.complete) && (
              <button className="btn btn-small" disabled={busy} onClick={() => onUndo(turn.turnId)}>
                <Icon name="undo" size={13} /> {t.chat.undo}
              </button>
            )}
          </div>
          {turn.snapshot && (
            <div className={"small " + (turn.snapshot.complete ? "muted" : "warn-text")}>
              <Icon name="terminal" size={13} />{" "}
              {turn.snapshot.complete ? t.chat.commandsUndoable(turn.snapshot.command) : t.chat.commandsNotUndoable}
            </div>
          )}
          {turn.changes.map((c) => (
            <ChangeRow key={`${c.path}-${c.at}`} change={c} />
          ))}
        </section>
      ))}
    </aside>
  );
}
