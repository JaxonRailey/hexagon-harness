import { useState } from "react";
import { locale, t } from "../i18n";
import { useApp } from "../state";
import type { Chat, LoopCheckpoint } from "../types";
import { backend, type CheckpointDifference } from "../lib/backend";
import { restoredChat } from "../lib/checkpoints";
import { dropSnapshots } from "../lib/rewind";
import { persistChat } from "../lib/storage";
import { ask, errorText, formatSize } from "../lib/ui";
import { Markdown } from "./Markdown";

const l = t.loop.dashboard;

function Compare({ chat, point, disabled }: { chat: Chat; point: LoopCheckpoint; disabled: boolean }) {
  const app = useApp();
  const [files, setFiles] = useState<CheckpointDifference[]>();
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    setPending(true);
    setError("");
    try {
      const b = await backend();
      if (!files) {
        setSelected(new Set());
        setFiles(await b.checkpointFiles(point.root, chat.id, point.id));
        return;
      }
      const chosen = files.filter(f => selected.has(f.path));
      if (!await ask(l.confirm(chosen.length, chosen.filter(f => !f.saved).length, point.task),
        { danger: true, confirmLabel: l.restore })) return;
      await app.maintain(l.restoring, async () => {
        // Il backend ricontrolla i contenuti prima della prima scrittura.
        const partial = chosen.length !== files.length;
        await b.checkpointFiles(point.root, chat.id, point.id, chosen, partial);
        const next = restoredChat(chat, point, chosen, partial);
        app.updateChat(next);
        await persistChat(next);
        await dropSnapshots(chat, next);
      });
      setFiles(undefined);
      await app.reloadChats();
    } catch (e) {
      setFiles(undefined);
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }

  return <>
    <div className="row">
      <button className="btn btn-small" disabled={disabled || pending || (!!files?.length && !selected.size)} onClick={() => void run()}>
        {pending ? t.common.loading : !files ? l.preview : files.length ? l.restore + " (" + selected.size + ")" : l.reset}
      </button>
      {files && <button className="btn btn-small" disabled={pending} onClick={() => setFiles(undefined)}>{t.common.cancel}</button>}
    </div>
    {files && <div>
      <p className="small muted">{files.length ? l.select : l.identical}</p>
      {files.map(f => <label key={f.path} className="checkpoint-file">
        <input type="checkbox" disabled={pending || disabled} checked={selected.has(f.path)} onChange={() => {
          const next = new Set(selected);
          if (!next.delete(f.path)) next.add(f.path);
          setSelected(next);
        }} />
        <span><strong className={!f.saved ? "error-text" : ""}>{!f.saved ? l.remove : f.current ? l.replace : l.add}</strong> {f.path}</span>
      </label>)}
    </div>}
    {error && <span role="alert" className="error-text">{error}</span>}
  </>;
}

export function LoopCheckpoints({ chat, workspace, disabled }: { chat: Chat; workspace?: string; disabled: boolean }) {
  const loop = chat.loop!;
  return <section className="checkpoint-list">
    <strong>{l.points}</strong>
    <div className="muted small">{loop.checkpoints?.length ? l.hint : l.empty}</div>
    {loop.checkpointIssue && <div className="warn-text">{l[loop.checkpointIssue]}</div>}
    {loop.checkpoints?.slice().reverse().map(point => <div key={point.id} className="checkpoint-item">
      <strong>{l.task(point.task)}</strong>
      <Markdown text={loop.plan?.[point.task - 1]?.title ?? ""} compact />
      <span className="muted small">{new Date(point.at).toLocaleString(locale)} · {formatSize(point.bytes)}
        {point.skipped > 0 && " · " + l.skipped(point.skipped)}</span>
      {workspace !== point.root ? <span className="small warn-text">{l.changedRoot} {point.root}</span> :
        <Compare key={chat.updatedAt} chat={chat} point={point} disabled={disabled} />}
    </div>)}
  </section>;
}
