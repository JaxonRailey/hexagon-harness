import { PageTitle } from "../components/PageTitle";
import { Dropdown } from "../components/Dropdown";
import { useEffect, useState, type CSSProperties } from "react";
import { Icon, type IconName } from "../components/Icon";
import { lang, langChoice, setLangChoice, t, type LangChoice } from "../i18n";
import { backend, type Backend } from "../lib/backend";
import { DEFAULT_CONTEXT_WINDOW } from "../lib/context";
import { ParamsFields } from "../components/ParamsFields";
import { LimitEditor } from "../components/LoopLimits";
import { TelegramSection } from "../components/TelegramSection";
import { UpdateSection } from "../components/UpdateSection";
import { hasParams } from "../lib/params";
import { DEFAULT_LOOP_TURNS, DEFAULT_MAX_STEPS, features, MAX_LIMIT } from "../lib/storage";
import type { Features } from "../types";
import { playSound } from "../lib/sound";
import { errorText } from "../lib/ui";
import { useApp } from "../state";
import { COLORS, DEFAULT_ACCENT, SKINS, type Accent, type AccentId } from "../lib/theme";

/** Gruppi del menu interno, nell'ordine della pagina. «Generali» raccoglie Aspetto, Notifiche, Agente e Aggiornamenti. */
type SectionId = "general" | "features" | "prompt" | "params" | "telegram";

const SECTIONS: { id: SectionId; icon: IconName; label: () => string }[] = [
  { id: "general", icon: "sliders", label: () => t.settings.tabs.general },
  { id: "features", icon: "layers", label: () => t.settings.features },
  { id: "prompt", icon: "pencil", label: () => t.settings.tabs.prompt },
  { id: "params", icon: "spark", label: () => t.settings.tabs.params },
  { id: "telegram", icon: "telegram", label: () => t.telegram.section },
];

const FEATURE_ORDER: (keyof Features)[] = [
  "assistants", "knowledge", "skills", "spaces", "planMode", "multiAgent", "verify", "params", "schema", "memory", "tasks", "mcp", "goLive", "telegram", "details",
];

function FeatureToggle({ name, checked, onChange }: { name: keyof Features; checked: boolean; onChange(on: boolean): void }) {
  const text = t.settings.featureList[name];
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track"><span className="toggle-thumb" /></span>
      <span>
        <strong>{text.label}</strong>
        <span className="small muted block">{text.hint}</span>
      </span>
    </label>
  );
}

/** Limite numerico: si salva uscendo dal campo, un valore fuori intervallo torna a quello salvato. */
function LimitField({ label, hint, value, onSave }: { label: string; hint: string; value: number; onSave(value: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="field">
      <span>{label}</span>
      <input type="number" min={1} max={MAX_LIMIT} value={text} className="input-narrow"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = Number(text);
          if (Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT) onSave(n);
          else setText(String(value));
        }} />
      <span className="small muted">{hint}</span>
    </label>
  );
}

/**
 * Una scelta dell'Aspetto. Colore: un cerchio con l'accento. Skin: una finestra in miniatura con sfondo, barra laterale,
 * pannello e accento. I colori ci sono in chiaro e in scuro; il CSS usa quelli del tema attuale.
 */
function AccentOption({ accent: a, selected, onPick }: { accent: Accent; selected: boolean; onPick(id: AccentId): void }) {
  const style = {
    "--sw-accent-l": a.light.accent, "--sw-gradient-l": `linear-gradient(135deg, ${a.light.accent}, ${a.light.accent2})`,
    "--sw-accent-d": a.dark.accent, "--sw-gradient-d": `linear-gradient(135deg, ${a.dark.accent}, ${a.dark.accent2})`,
    ...(a.surfaces && {
      "--sk-bg-l": a.surfaces.light.bg, "--sk-side-l": a.surfaces.light.sidebar, "--sk-panel-l": a.surfaces.light.panel,
      "--sk-line-l": a.surfaces.light.border, "--sk-text-l": a.surfaces.light.text,
      "--sk-bg-d": a.surfaces.dark.bg, "--sk-side-d": a.surfaces.dark.sidebar, "--sk-panel-d": a.surfaces.dark.panel,
      "--sk-line-d": a.surfaces.dark.border, "--sk-text-d": a.surfaces.dark.text,
    }),
  } as CSSProperties;
  return (
    <button type="button" role="radio" aria-checked={selected} style={style}
      className={"accent-option" + (a.surfaces ? " skin-option" : "") + (selected ? " selected" : "")} onClick={() => onPick(a.id)}>
      {a.surfaces ? (
        <span className="skin-preview" aria-hidden="true">
          <span className="skin-side" />
          <span className="skin-panel">
            <span className="skin-line" />
            <span className="skin-line short" />
            <span className="skin-button">{selected && <Icon name="check" size={13} />}</span>
          </span>
        </span>
      ) : (
        <span className="accent-swatch">{selected && <Icon name="check" size={18} />}</span>
      )}
      {t.settings.accents[a.id]}
    </button>
  );
}

export function SettingsPage() {
  const app = useApp();
  const [reloading, setReloading] = useState(false);
  const [reloadResult, setReloadResult] = useState("");
  const [dataDir, setDataDir] = useState("");
  const [globalPrompt, setGlobalPrompt] = useState(app.config.systemPrompt ?? "");
  const [promptSaved, setPromptSaved] = useState(false);
  const [allowCommands, setAllowCommands] = useState(app.config.allowCommands !== false);
  const [notifications, setNotifications] = useState(app.config.notifications !== false);
  const [sounds, setSounds] = useState(app.config.sounds !== false);
  const [contextWindow, setContextWindow] = useState(String(app.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW));
  const on = features(app.config);
  // Sezione scelta nel menu interno; null = tutte, come «Impostazioni».
  const [tab, setTab] = useState<SectionId | null>(null);
  const sections = SECTIONS.filter((s) => s.id !== "params" || on.params);
  // Una sezione sparita (es. Parametri spenti fra le funzionalità) riporta a tutte.
  const current = tab && sections.some((s) => s.id === tab) ? tab : null;
  const show = (id: SectionId) => current === null || current === id;

  useEffect(() => {
    setGlobalPrompt(app.config.systemPrompt ?? "");
    setAllowCommands(app.config.allowCommands !== false);
    setNotifications(app.config.notifications !== false);
    setSounds(app.config.sounds !== false);
    setContextWindow(String(app.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW));
  }, [app.config]);

  const pickAccent = (id: AccentId) => void app.saveConfig({ ...app.config, accent: id === DEFAULT_ACCENT ? undefined : id });

  const saveGlobalPrompt = async () => {
    await app.saveConfig({ ...app.config, systemPrompt: globalPrompt.trim() || undefined });
    setPromptSaved(true);
  };

  const saveAgent = async (patch: { allowCommands?: boolean; contextWindow?: number; notifications?: boolean; sounds?: boolean }) => {
    await app.saveConfig({ ...app.config, ...patch });
  };

  useEffect(() => {
    void backend().then((b) => b.dataDir()).then(setDataDir);
  }, []);

  const open = (action: (b: Backend) => Promise<void>) => {
    backend().then(action).catch((e) => setReloadResult(errorText(e)));
  };

  const reload = async () => {
    setReloading(true);
    setReloadResult("");
    try {
      await app.reloadConfig();
      setReloadResult(t.settings.reloaded);
    } catch (e) {
      setReloadResult(errorText(e));
    } finally {
      setReloading(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <PageTitle icon="gear">{t.settings.title}</PageTitle>
        <div className="row">
          {app.desktop && (
            <>
              <button className="btn" onClick={() => open((b) => b.openConfig())}>
                <Icon name="file" /> {t.settings.openConfig}
              </button>
              <button className="btn" title={dataDir} onClick={() => open((b) => b.openDataDir())}>
                <Icon name="folder" /> {t.settings.openData}
              </button>
            </>
          )}
          <button className="btn" disabled={reloading} title={t.settings.reloadHint} onClick={() => void reload()}>
            <Icon name="refresh" className={reloading ? "spin" : undefined} /> {t.settings.reloadFile}
          </button>
        </div>
      </div>

      {reloadResult && !app.configErrors.length && (
        <div className="banner banner-info banner-notice">
          <span className="grow">{reloadResult}</span>
          <button className="icon-btn" title={t.common.close} onClick={() => setReloadResult("")}><Icon name="x" size={13} /></button>
        </div>
      )}

      {app.configErrors.length > 0 && (
        <div className="banner banner-error">
          <strong>{t.settings.configErrors}</strong>
          <ul>{app.configErrors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}

      <div className="settings-tabs-wrap">
      <nav className="settings-tabs" aria-label={t.settings.tabs.label}>
        <button className={"settings-tab settings-tab-all" + (current === null ? " active" : "")} aria-current={current === null ? "page" : undefined}
          onClick={() => setTab(null)}>
          <Icon name="gear" size={18} /> <span>{t.settings.title}</span>
        </button>
        {sections.map((s) => (
          <button key={s.id} className={"settings-tab" + (current === s.id ? " active" : "")} aria-current={current === s.id ? "page" : undefined}
            title={s.label()} aria-label={s.label()} onClick={() => setTab(s.id)}>
            <Icon name={s.icon} size={18} /> <span>{s.label()}</span>
          </button>
        ))}
      </nav>
      </div>

      {show("general") && <section className="section">
        <h2>{t.settings.language}</h2>
        <p className="muted small">{t.settings.languageIntro}</p>
        <Dropdown value={langChoice()} title={t.settings.languageRestart}
          onChange={(v) => setLangChoice(v as LangChoice)}
          options={[
            { value: "auto", label: `${t.settings.languageAuto} (${lang === "it" ? "Italiano" : "English"})` },
            { value: "it", label: "Italiano" },
            { value: "en", label: "English" },
          ]} />
      </section>}

      {show("general") && <section className="section">
        <h2>{t.settings.appearance}</h2>
        <p className="muted small">{t.settings.appearanceIntro}</p>
        {/* Una sola scelta: un colore d'accento oppure una skin (sfondo e accento insieme). */}
        <div role="radiogroup" aria-label={t.settings.appearance} className="appearance-groups">
          <h3 className="appearance-title">{t.settings.colorsTitle}</h3>
          <div className="accent-grid">
            {COLORS.map((a) => (
              <AccentOption key={a.id} accent={a} selected={(app.config.accent ?? DEFAULT_ACCENT) === a.id} onPick={pickAccent} />
            ))}
          </div>
          <h3 className="appearance-title">{t.settings.skinsTitle}</h3>
          <p className="muted small">{t.settings.skinsIntro}</p>
          <div className="accent-grid skin-grid">
            {SKINS.map((a) => (
              <AccentOption key={a.id} accent={a} selected={app.config.accent === a.id} onPick={pickAccent} />
            ))}
          </div>
        </div>
      </section>}

      {show("general") && <section className="section">
        <h2>{t.settings.notifications}</h2>
        <label className="toggle">
          <input type="checkbox" checked={notifications} onChange={(e) => {
            setNotifications(e.target.checked);
            void saveAgent({ notifications: e.target.checked });
          }} />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
          <span>
            <strong>{t.settings.notifications}</strong>
            <span className="small muted block">{t.settings.notificationsHint}</span>
          </span>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={sounds} onChange={(e) => {
            setSounds(e.target.checked);
            void saveAgent({ sounds: e.target.checked });
            if (e.target.checked) playSound("done");
          }} />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
          <span>
            <strong>{t.settings.sounds}</strong>
            <span className="small muted block">{t.settings.soundsHint}</span>
          </span>
        </label>
      </section>}

      {show("general") && <section className="section">
        <h2>{t.settings.agent}</h2>
        <p className="muted small">{t.settings.agentIntro}</p>
        <label className="toggle">
          <input type="checkbox" checked={allowCommands} onChange={(e) => {
            setAllowCommands(e.target.checked);
            void saveAgent({ allowCommands: e.target.checked });
          }} />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
          <span>
            <strong>{t.settings.allowCommands}</strong>
            <span className="small muted block">{t.settings.allowCommandsHint}</span>
            {allowCommands && <span className="small warn-text block">{t.settings.commandsWarning}</span>}
          </span>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={app.config.autoApproveDefault === true}
            onChange={(e) => void app.saveConfig({ ...app.config, autoApproveDefault: e.target.checked || undefined })} />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
          <span>
            <strong>{t.settings.autoApproveDefault}</strong>
            <span className="small muted block">{t.settings.autoApproveDefaultHint}</span>
            {app.config.autoApproveDefault && <span className="small warn-text block">{t.settings.autoApproveWarning}</span>}
          </span>
        </label>
        {on.memory && (
          <label className="toggle">
            <input type="checkbox" checked={app.config.memoryDefault !== false}
              onChange={(e) => void app.saveConfig({ ...app.config, memoryDefault: e.target.checked ? undefined : false })} />
            <span className="toggle-track"><span className="toggle-thumb" /></span>
            <span>
              <strong>{t.settings.memoryDefault}</strong>
              <span className="small muted block">{t.settings.memoryDefaultHint}</span>
            </span>
          </label>
        )}
        {on.memory && (
          <label className="toggle">
            <input type="checkbox" checked={app.config.memoryConfirm === true}
              onChange={(e) => void app.saveConfig({ ...app.config, memoryConfirm: e.target.checked || undefined })} />
            <span className="toggle-track"><span className="toggle-thumb" /></span>
            <span>
              <strong>{t.settings.memoryConfirm}</strong>
              <span className="small muted block">{t.settings.memoryConfirmHint}</span>
            </span>
          </label>
        )}
        <label className="field">
          <span>{t.settings.contextWindow}</span>
          <input type="number" min={1000} step={1000} value={contextWindow} className="input-narrow"
            onChange={(e) => setContextWindow(e.target.value)}
            onBlur={() => {
              const n = Number(contextWindow);
              if (n > 0) void saveAgent({ contextWindow: Math.round(n) });
              else setContextWindow(String(app.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW));
            }} />
          <span className="small muted">{t.settings.contextWindowHint}</span>
        </label>
        <LimitField label={t.settings.maxSteps} hint={t.settings.maxStepsHint} value={app.config.maxSteps ?? DEFAULT_MAX_STEPS}
          onSave={(maxSteps) => void app.saveConfig({ ...app.config, maxSteps })} />
        <LimitField label={t.settings.maxLoopTurns} hint={t.settings.maxLoopTurnsHint} value={app.config.maxLoopTurns ?? DEFAULT_LOOP_TURNS}
          onSave={(maxLoopTurns) => void app.saveConfig({ ...app.config, maxLoopTurns })} />
        <div className="field">
          <span>{t.budget.title}</span>
          <span className="small muted">{t.budget.hint} {t.budget.example}</span>
          <LimitEditor value={app.config.loopBudget} save={loopBudget =>
            app.saveConfig({ ...app.config, loopBudget: Object.keys(loopBudget).length ? loopBudget : undefined })} />
        </div>
      </section>}

      {show("general") && <UpdateSection />}

      {show("features") && <section className="section">
        <h2>{t.settings.features}</h2>
        <p className="muted small">{t.settings.featuresIntro}</p>
        {FEATURE_ORDER.map((name) => (
          <FeatureToggle key={name} name={name} checked={on[name]}
            onChange={(value) => void app.saveConfig({ ...app.config, features: { ...app.config.features, [name]: value } })} />
        ))}
      </section>}

      {show("prompt") && <section className="section">
        <h2>{t.settings.globalPrompt}</h2>
        <p className="muted small">{t.settings.globalPromptIntro}</p>
        <textarea rows={6} value={globalPrompt} placeholder={t.settings.globalPromptPlaceholder}
          onChange={(e) => {
            setGlobalPrompt(e.target.value);
            setPromptSaved(false);
          }} />
        <div className="row">
          <button className="btn btn-primary" onClick={saveGlobalPrompt}>{promptSaved ? t.common.saved : t.common.save}</button>
        </div>
      </section>}

      {on.params && show("params") && (
        <section className="section">
          <h2>{t.settings.params}</h2>
          <p className="muted small">{t.settings.paramsIntro}</p>
          <ParamsFields value={app.config.modelParams} resetHint={t.params.resetGlobalHint}
            onChange={(p) => void app.saveConfig({ ...app.config, modelParams: hasParams(p) ? p : undefined })} />
        </section>
      )}

      {show("telegram") && <TelegramSection />}
    </div>
  );
}
