import { useState } from "react";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { canSelfUpdate, DOWNLOAD_URL, downloadVerified } from "../lib/updater";
import { errorText } from "../lib/ui";
import { useApp } from "../state";
import { Icon } from "./Icon";
import { Markdown } from "./Markdown";

/** Avviso di una nuova versione: Aggiorna scarica, verifica e avvia l'installer in modalità passiva. */
export function UpdateBanner() {
  const { update, dismissUpdate, running, maintain } = useApp();
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  if (!update) return null;
  const busy = running.size > 0;
  const percent = Math.round((progress ?? 0) * 100);

  const install = async () => {
    // macOS e Linux: nessun installer da avviare da qui, si apre la pagina di download.
    setError("");
    setProgress(0);
    try {
      const b = await backend();
      if (!canSelfUpdate()) {
        await maintain(t.backup.creating, () => b.createBackup());
        await b.openUrl(DOWNLOAD_URL);
        setProgress(null);
        return;
      }
      const data = await downloadVerified(update, setProgress);
      // Rust ricontrolla firma e hash, avvia l'installer e chiude Hexagon.
      await maintain(t.update.verifying, () => b.runUpdate(data, update), true);
    } catch (e) {
      setProgress(null);
      setError(errorText(e));
    }
  };

  return (
    <section className="update-card" role="status">
      <div className="update-head">
        <span className="update-icon"><Icon name="spark" size={19} /></span>
        <div className="update-heading">
          <div className="update-title">
            <strong>{t.update.title}</strong>
            <span className="update-version">v{update.version}</span>
          </div>
          <span className="small muted">{canSelfUpdate() ? t.update.subtitle : t.update.manualSubtitle}</span>
        </div>
        {progress === null && (
          <div className="update-actions">
            <button className="btn btn-small" onClick={dismissUpdate}>{t.update.later}</button>
            <button className="btn btn-primary btn-small" disabled={busy} title={busy ? t.update.waitRunning : undefined} onClick={() => void install()}>
              {canSelfUpdate() ? t.update.install : t.update.download}
            </button>
          </div>
        )}
      </div>
      {update.notes && (
        <details className="update-notes">
          <summary>{t.update.notes}</summary>
          <Markdown text={update.notes} compact />
        </details>
      )}
      {progress !== null && (
        <div className="update-run">
          <div className="update-progress" role="progressbar" aria-label={t.update.downloading} aria-valuenow={percent}>
            <span style={{ width: `${percent}%` }} />
          </div>
          <span className="small muted">{percent < 100 ? t.update.installing(percent) : t.update.verifying}</span>
        </div>
      )}
      {error && <div className="small error-text update-error">{error}</div>}
    </section>
  );
}
