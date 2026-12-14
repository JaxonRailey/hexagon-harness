import { useEffect, useState } from "react";
import { locale, t } from "../i18n";
import { backend, type DataBackup } from "../lib/backend";
import { ask, errorText, formatSize } from "../lib/ui";
import { useApp } from "../state";

const date = (id: string) => new Date(Number(id)).toLocaleString(locale);

export function BackupSection() {
  const { running, maintain } = useApp();
  const [copies, setCopies] = useState<DataBackup[]>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const busy = running.size > 0;

  useEffect(() => {
    let active = true;
    void backend().then(b => b.listBackups()).then(list => {
      if (active) setCopies(list);
    }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, []);

  const run = async (action: "create" | "open" | "restore", id?: string) => {
    setError("");
    setSaved(false);
    try {
      const b = await backend();
      if (action === "open") return await b.openBackups();
      if (action === "restore" && id) {
        if (await ask(t.backup.confirm(date(id)), { danger: true, confirmLabel: t.backup.restore })) {
          await maintain(t.backup.restoring, () => b.restoreBackup(id), true);
        }
        return;
      }
      await maintain(t.backup.creating, () => b.createBackup());
      setCopies(await b.listBackups());
      setSaved(true);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className="section">
      <h2>{t.backup.title}</h2>
      <p className="small muted">{t.backup.hint}</p>
      <div className="row">
        <button className="btn btn-small" disabled={busy} onClick={() => void run("create")}>{t.backup.create}</button>
        <button className="btn btn-small" onClick={() => void run("open")}>{t.backup.open}</button>
      </div>
      {busy && <p className="small muted">{t.update.waitRunning}</p>}
      {error && <p className="small error-text" role="alert">{error}</p>}
      {saved && <p className="small" role="status">{t.backup.saved}</p>}
      {!error && !copies?.length && <p className="small muted">{copies ? t.backup.empty : t.common.loading}</p>}
      {copies?.map(copy => (
        <div className="row update-check-row" key={copy.id}>
          <div className="grow">
            <strong>{date(copy.id)}</strong>
            <span className="small muted block">{t.backup.kinds[copy.kind]} · v{copy.version} · {formatSize(copy.bytes)}</span>
          </div>
          <button className="btn btn-small" disabled={busy} onClick={() => void run("restore", copy.id)}>{t.backup.restore}</button>
        </div>
      ))}
    </section>
  );
}
