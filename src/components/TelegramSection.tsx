import qrcode from "qrcode-generator";
import { useEffect, useMemo, useState } from "react";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { features } from "../lib/storage";
import { TelegramApi } from "../lib/telegram/api";
import { ask, errorText } from "../lib/ui";
import { HoldButton } from "./HoldButton";
import { useApp } from "../state";
import { Icon } from "./Icon";

/** QR del link di abbinamento, generato in locale (SVG, moduli scuri su fondo chiaro). */
function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const path = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { d, n: n + 8 };
  }, [text]);
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${path.n} ${path.n}`} role="img" aria-label={text} shapeRendering="crispEdges">
      <rect width={path.n} height={path.n} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}

/** Minuti rimasti prima della scadenza del codice (aggiornati ogni 15 s). */
function useMinutesLeft(until: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.ceil((until - now) / 60_000));
}

function Pairing({ bot, code, link, expiresAt }: { bot: string; code: string; link: string; expiresAt: number }) {
  const app = useApp();
  const minutes = useMinutesLeft(expiresAt);
  return (
    <div className="tg-pair">
      <Qr text={link} />
      <div className="tg-pair-text">
        <strong>{t.telegram.waiting(bot)}</strong>
        <span className="small muted">{t.telegram.scan}</span>
        <button className="link-btn" onClick={() => void backend().then((b) => b.openUrl(link))}>{link}</button>
        <code className="tg-code">/start {code}</code>
        <span className="small muted">{t.telegram.expires(minutes)}</span>
        <div className="row">
          <button className="btn btn-small" onClick={app.telegramNewCode}>
            <Icon name="refresh" size={14} /> {t.telegram.newCode}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Impostazioni → Telegram: token del bot, abbinamento con QR, scollegamento. */
export function TelegramSection() {
  const app = useApp();
  const { config, telegram: status } = app;
  const tg = config.telegram;
  const on = features(config).telegram;
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const connect = async () => {
    const value = token.trim();
    if (!value) return;
    setBusy(true);
    setError("");
    try {
      // Si controlla il token prima di salvarlo: un errore di battitura si vede subito.
      await new TelegramApi(value).getMe();
      await app.saveConfig({ ...config, telegram: { token: value } });
      setToken("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const removeBot = async () => {
    if (tg?.chatId) await app.telegramUnpair();
    const { telegram: _, ...rest } = app.config;
    await app.saveConfig(rest);
  };

  // Verifica connessione: il bot riparte e il primo esito dice se Telegram risponde (l'errore è nel banner).
  const [check, setCheck] = useState<"idle" | "checking" | "ok">("idle");
  const verify = async () => {
    setCheck("checking");
    const result = await app.telegramReconnect();
    setCheck(result.state === "pairing" || result.state === "paired" ? "ok" : "idle");
  };

  const unpair = async () => {
    if (await ask(t.telegram.confirmUnpair(tg?.user ?? ""), { danger: true, confirmLabel: t.telegram.unpairYes })) await app.telegramUnpair();
  };

  return (
    <section className="section">
      <h2>{t.telegram.section}</h2>
      <p className="muted small">{t.telegram.intro}</p>
      {!on && <div className="banner banner-warn">{t.telegram.off}</div>}
      {!app.desktop && <p className="small muted">{t.telegram.browserOnly}</p>}
      {app.telegramNotice && (
        <div className="banner banner-info">
          {app.telegramNotice}
          <button className="link-btn" onClick={app.clearTelegramNotice}>{t.common.close}</button>
        </div>
      )}

      {!tg ? (
        <>
          <ol className="tg-steps small">
            {t.telegram.steps.map((s) => <li key={s}>{s}</li>)}
          </ol>
          <div className="row">
            <button className="btn btn-small" onClick={() => void backend().then((b) => b.openUrl("https://t.me/BotFather"))}>
              <Icon name="send" size={14} /> {t.telegram.botFather}
            </button>
          </div>
          <label className="field">
            <span>{t.telegram.token}</span>
            <div className="row">
              <input className="grow mono" type={show ? "text" : "password"} value={token} placeholder={t.telegram.tokenPlaceholder}
                autoComplete="off" spellCheck={false}
                onChange={(e) => setToken(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void connect()} />
              <button className="btn btn-small" onClick={() => setShow(!show)}>{show ? t.providers.hide : t.providers.show}</button>
              <button className="btn btn-primary btn-small" disabled={busy || !token.trim()} onClick={() => void connect()}>
                {t.telegram.connect}
              </button>
            </div>
          </label>
          {error && <div className="small error-text">{error}</div>}
        </>
      ) : (
        <>
          {status.state === "starting" && <p className="small muted">{t.telegram.starting}</p>}
          {status.state === "error" && <div className="banner banner-error">{status.message}</div>}
          {status.state === "pairing" && <Pairing {...status} />}
          {status.state === "paired" && (
            <div className="row">
              <span className="status status-ready" />
              <span className="grow">{t.telegram.pairedTo(status.user, status.bot)}</span>
            </div>
          )}
          {on && (
            <label className="toggle">
              <input type="checkbox" checked={tg.keepAwake !== false}
                onChange={(e) => void app.saveConfig({ ...config, telegram: { ...tg, keepAwake: e.target.checked ? undefined : false } })} />
              <span className="toggle-track"><span className="toggle-thumb" /></span>
              <span>
                <strong>{t.telegram.keepAwake}</strong>
                <span className="small muted block">{t.telegram.keepAwakeHint}</span>
              </span>
            </label>
          )}
          <p className="small muted">{t.telegram.risk}</p>
          <div className="row">
            {on && (
              <button className="btn btn-small" disabled={check === "checking"} title={t.telegram.verifyHint} onClick={() => void verify()}>
                <Icon name="refresh" size={14} className={check === "checking" ? "spin" : undefined} />
                {check === "checking" ? t.telegram.verifying : t.telegram.verify}
              </button>
            )}
            {tg.chatId && (
              <button className="btn btn-small" onClick={() => void unpair()}>
                <Icon name="x" size={14} /> {t.telegram.unpair}
              </button>
            )}
            <HoldButton className="btn btn-small btn-danger" title={t.common.hold(t.telegram.removeBot)}
              label={t.telegram.removeBot} onHold={() => void removeBot()}>
              <Icon name="trash" size={14} />
            </HoldButton>
          </div>
          {check === "ok" && status.state !== "error" && <p className="small ok-text">{t.telegram.verified}</p>}
        </>
      )}
    </section>
  );
}
