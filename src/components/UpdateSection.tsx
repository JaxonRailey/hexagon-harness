import { useEffect, useState } from "react";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { UPDATE_PUBLIC_KEY } from "../lib/updater";
import { errorText } from "../lib/ui";
import { useApp } from "../state";
import { Icon } from "./Icon";
import { BackupSection } from "./BackupSection";

/** Impostazioni → Aggiornamenti: versione, controllo all'avvio, controllo manuale. */
export function UpdateSection() {
  const app = useApp();
  const [version, setVersion] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void backend().then((b) => b.appVersion()).then(setVersion).catch(() => {});
  }, []);

  const check = async () => {
    setChecking(true);
    setResult("");
    setError("");
    try {
      const found = await app.checkForUpdate();
      setResult(found ? t.update.found(found.version) : t.update.upToDate);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
    <section className="section">
      <h2>{t.update.section}</h2>
      {!app.desktop ? (
        <p className="small muted">{t.update.desktopOnly}</p>
      ) : (
        <>
          {!UPDATE_PUBLIC_KEY ? (
            <>
              {version && <p><strong>{t.update.version(version)}</strong></p>}
              <p className="small muted">{t.update.notConfigured}</p>
            </>
          ) : (
            <>
              {/* Versione ed esito a sinistra, controllo manuale a destra. */}
              <div className="row update-check-row">
                {version && <strong>{t.update.version(version)}</strong>}
                {result && <span className="small muted">{result}</span>}
                <span className="spacer" />
                <button className="btn btn-small" disabled={checking} onClick={() => void check()}>
                  <Icon name="refresh" size={14} className={checking ? "spin" : undefined} />
                  {checking ? t.update.checking : t.update.checkNow}
                </button>
              </div>
              {error && <div className="small error-text">{error}</div>}
              <label className="toggle">
                <input type="checkbox" checked={app.config.autoUpdate !== false}
                  onChange={(e) => void app.saveConfig({ ...app.config, autoUpdate: e.target.checked ? undefined : false })} />
                <span className="toggle-track"><span className="toggle-thumb" /></span>
                <span>
                  <strong>{t.update.auto}</strong>
                  <span className="small muted block">{t.update.autoHint}</span>
                </span>
              </label>
            </>
          )}
        </>
      )}
    </section>
    {app.desktop && <BackupSection />}
    </>
  );
}
