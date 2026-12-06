import { PageTitle } from "../components/PageTitle";
import { useEffect, useRef, useState } from "react";
import { Dropdown } from "../components/Dropdown";
import { Icon } from "../components/Icon";
import { t } from "../i18n";
import { fetchModels, isConfigured } from "../lib/llm";
import { modelOptions, normalizeRef, parseModelRef, providerLabel, setProviderEnabled } from "../lib/providers";
import { providerId } from "../lib/storage";
import { HoldButton } from "../components/HoldButton";
import { errorText } from "../lib/ui";
import { useApp } from "../state";
import type { ProviderConfig } from "../types";

const same = (a?: ProviderConfig, b?: ProviderConfig) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

function ProviderItem({ draft, saved, index, open, onToggle, onChange, onSave, onRemove, onEnable }: {
  draft: ProviderConfig;
  /** Versione salvata in config.json; assente per un provider appena aggiunto. */
  saved?: ProviderConfig;
  index: number;
  open: boolean;
  onToggle(): void;
  onChange(p: ProviderConfig): void;
  onSave(): Promise<void>;
  onRemove(): void;
  /** Switch attivo/disattivo: si salva subito, senza toccare le altre modifiche in corso. */
  onEnable(on: boolean): void;
}) {
  const { models, providerErrors } = useApp();
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = !same(draft, saved);
  const count = models.filter((m) => m.providerId === draft.id).length;
  const error = saved && providerErrors[draft.id];

  const test = async () => {
    setTesting(true);
    setStatus(null);
    try {
      const list = await fetchModels(draft);
      setStatus({ ok: true, text: t.providers.testOk(list.length) });
    } catch (e) {
      setStatus({ ok: false, text: errorText(e) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    try {
      await onSave();
      setStatus({ ok: true, text: t.common.saved });
    } catch (e) {
      setStatus({ ok: false, text: errorText(e) });
    }
  };

  const off = !!draft.disabled;
  const state = !isConfigured(draft) || off ? "stopped" : error ? "error" : count ? "ready" : "stopped";
  const name = providerLabel(draft, index);

  return (
    <div className={"collapse" + (open ? " open" : "")}>
      <div className="collapse-row">
        <button className="collapse-head" onClick={onToggle} aria-expanded={open}>
          <Icon name="chevron" size={15} className="collapse-chevron" />
          <span className={`status status-${state}`} />
          <span className="collapse-title">
            <strong>{name}</strong>
            <span className="small muted mono">{draft.baseUrl || t.providers.notConfigured}</span>
          </span>
          {dirty && <span className="badge badge-warn">{t.providers.unsaved}</span>}
          {!dirty && off && <span className="small muted">{t.providers.off}</span>}
          {!dirty && !off && isConfigured(draft) && (
            <span className={"small " + (error ? "error-text" : "muted")}>{error ? t.settings.status.error : t.providers.models(count)}</span>
          )}
        </button>
        {/* Fuori dal pulsante che apre il riquadro: un clic sullo switch non lo apre né lo chiude. */}
        <label className="toggle" title={off ? t.providers.enable : t.providers.disable}>
          <input type="checkbox" checked={!off} aria-label={t.providers.toggle(name)} onChange={(e) => onEnable(e.target.checked)} />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
        </label>
      </div>
      {open && (
        <div className="collapse-body">
          <label className="field">
            <span>{t.providers.name}</span>
            <input value={draft.name} placeholder={t.providers.namePlaceholder}
              onChange={(e) => onChange({ ...draft, name: e.target.value })} />
          </label>
          <label className="field">
            <span>{t.providers.baseUrl}</span>
            <input value={draft.baseUrl} placeholder={t.providers.baseUrlPlaceholder} spellCheck={false}
              onChange={(e) => onChange({ ...draft, baseUrl: e.target.value })} />
          </label>
          <label className="field">
            <span>{t.providers.apiKey}</span>
            <div className="row">
              <input className="grow mono" type={showKey ? "text" : "password"} value={draft.apiKey} spellCheck={false}
                placeholder={t.providers.apiKeyPlaceholder} autoComplete="off"
                onChange={(e) => onChange({ ...draft, apiKey: e.target.value })} />
              <button className="btn" onClick={() => setShowKey(!showKey)}>{showKey ? t.providers.hide : t.providers.show}</button>
            </div>
          </label>
          {error && <div className="small error-text">{error}</div>}
          <div className="row">
            <button className="btn btn-primary" onClick={save} disabled={!dirty}>{t.common.save}</button>
            <button className="btn" onClick={test} disabled={testing || !draft.baseUrl.trim()}>
              {testing && <span className="spinner" />} {t.providers.test}
            </button>
            {status && <span className={status.ok ? "ok-text" : "error-text"}>{status.text}</span>}
            <span className="spacer" />
            <HoldButton className="btn btn-danger-outline" title={t.common.hold(t.providers.remove)} label={t.providers.remove}
              onHold={onRemove}>
              <Icon name="trash" />
            </HoldButton>
          </div>
        </div>
      )}
    </div>
  );
}

export function ProvidersPage() {
  const app = useApp();
  const saved = app.config.providers;
  const [drafts, setDrafts] = useState<ProviderConfig[]>(saved);
  // Aperto all'inizio solo il provider da configurare (es. al primo avvio).
  const [open, setOpen] = useState<Set<string>>(() => new Set(saved.filter((p) => !isConfigured(p)).map((p) => p.id)));
  const previous = useRef(saved);

  // Quando la configurazione cambia (salvataggio o "Ricarica dal file") si aggiornano le bozze,
  // senza perdere le modifiche non ancora salvate degli altri provider.
  useEffect(() => {
    const before = previous.current;
    previous.current = saved;
    setDrafts((list) => {
      const kept = saved.map((s) => {
        const d = list.find((x) => x.id === s.id);
        const untouched = !d || same(d, before.find((b) => b.id === s.id));
        return untouched ? s : d;
      });
      const added = list.filter((d) => !saved.some((s) => s.id === d.id) && !before.some((b) => b.id === d.id));
      return [...kept, ...added];
    });
  }, [saved]);

  const toggle = (id: string) => setOpen((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const add = () => {
    const id = providerId(t.providers.title, [...saved, ...drafts].map((p) => p.id));
    setDrafts([...drafts, { id, name: "", baseUrl: "", apiKey: "" }]);
    setOpen((s) => new Set(s).add(id));
  };

  const saveOne = async (draft: ProviderConfig) => {
    const exists = saved.some((p) => p.id === draft.id);
    const providers = exists ? saved.map((p) => (p.id === draft.id ? draft : p)) : [...saved, draft];
    await app.saveConfig({ ...app.config, providers });
  };

  // La bozza si aggiorna insieme al salvato, così lo switch non lascia «Modifiche non salvate»
  // e un Salva successivo delle altre modifiche non lo annulla. Un provider mai salvato cambia solo nella bozza.
  const setEnabled = async (draft: ProviderConfig, on: boolean) => {
    setDrafts((list) => setProviderEnabled(list, draft.id, on));
    if (saved.some((p) => p.id === draft.id)) await app.saveConfig({ ...app.config, providers: setProviderEnabled(saved, draft.id, on) });
  };

  const remove = async (draft: ProviderConfig) => {
    const persisted = saved.some((p) => p.id === draft.id);
    if (persisted) {
      const providers = saved.filter((p) => p.id !== draft.id);
      const defaultModel = parseModelRef(app.config.defaultModel ?? "").providerId === draft.id ? "" : app.config.defaultModel;
      await app.saveConfig({ ...app.config, providers, defaultModel });
    }
    setDrafts((list) => list.filter((p) => p.id !== draft.id));
  };

  const defaultModel = app.config.defaultModel ?? "";

  return (
    <div className="page page-wide">
      <div className="page-head">
        <PageTitle icon="plug">{t.providers.title}</PageTitle>
        <button className="btn btn-primary" onClick={add}>
          <Icon name="plus" /> {t.providers.add}
        </button>
      </div>
      <p className="muted">{t.providers.intro}</p>
      <span className="small warn-text">{t.providers.keyWarning}</span>

      <div className="collapse-list">
        {drafts.map((d, i) => (
          <ProviderItem
            key={d.id}
            draft={d}
            saved={saved.find((p) => p.id === d.id)}
            index={i}
            open={open.has(d.id)}
            onToggle={() => toggle(d.id)}
            onChange={(next) => setDrafts((list) => list.map((x) => (x.id === d.id ? next : x)))}
            onSave={() => saveOne(d)}
            onRemove={() => void remove(d)}
            onEnable={(on) => void setEnabled(d, on)}
          />
        ))}
      </div>

      <section className="section">
        <h2>{t.providers.defaultModel}</h2>
        <p className="muted small">{t.providers.defaultModelHint}</p>
        <div className="row">
          <div className="grow">
            <Dropdown
              icon="spark"
              value={normalizeRef(defaultModel, app.models)}
              onChange={(m) => void app.saveConfig({ ...app.config, defaultModel: m })}
              searchable={app.models.length > 6}
              options={[{ value: "", label: t.common.none }, ...modelOptions(app.models, app.config, defaultModel)]}
            />
          </div>
          <button className="btn" onClick={app.refreshModels} disabled={app.modelsLoading} title={t.common.reload}>
            {app.modelsLoading ? <span className="spinner" /> : <Icon name="refresh" />}
          </button>
        </div>
      </section>
    </div>
  );
}
