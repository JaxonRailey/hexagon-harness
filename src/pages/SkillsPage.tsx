import { PageTitle } from "../components/PageTitle";
import { useState } from "react";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { deleteSkill, setSkillEnabled } from "../lib/skills";
import { HoldButton } from "../components/HoldButton";
import { errorText } from "../lib/ui";
import { useApp } from "../state";

export function SkillsPage() {
  const { skills, reloadSkills, config, saveConfig } = useApp();
  const off = config.disabledSkills ?? [];
  // Lo switch salva subito: vale dal prossimo messaggio, in chat, attività e Telegram.
  const toggle = (folder: string, on: boolean) => saveConfig({ ...config, disabledSkills: setSkillEnabled(config.disabledSkills, folder, on) });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // Skill aperta: descrizione e, a richiesta, istruzioni.
  const [shown, setShown] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const install = async () => {
    setMessage("");
    setError("");
    try {
      const b = await backend();
      const folder = await b.pickFolder(t.skills.pick);
      if (!folder) return;
      const name = await b.installSkill(folder);
      setMessage(t.skills.installed(name));
      await reloadSkills();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const remove = async (folder: string) => {
    await deleteSkill(folder);
    if (off.includes(folder)) await toggle(folder, true);
    await reloadSkills();
  };

  return (
    <div className="page page-wide">
      <div className="page-head">
        <PageTitle icon="puzzle">{t.skills.title}</PageTitle>
        <button className="btn btn-primary" onClick={install}>
          <Icon name="folder" /> {t.skills.install}
        </button>
      </div>
      <p className="muted">{t.skills.intro}</p>
      {message && <div className="banner banner-info">{message}</div>}
      {error && <div className="banner banner-error">{error}</div>}

      {skills.length === 0 && <p className="muted">{t.skills.empty}</p>}
      <div className="cards">
        {skills.map((s) => (
          <div key={s.folder} className="card">
            <div className="row">
              <button className="card-toggle grow" aria-expanded={shown === s.folder}
                onClick={() => {
                  setShown(shown === s.folder ? null : s.folder);
                  setOpen(null);
                }}>
                <Icon name="puzzle" />
                <strong>{s.name}</strong>
                <span className="tool-toggle">{shown === s.folder ? "▾" : "▸"}</span>
              </button>
              <HoldButton title={t.common.hold(t.common.delete)} onHold={() => void remove(s.folder)}>
                <Icon name="trash" size={15} />
              </HoldButton>
              <label className="toggle" title={off.includes(s.folder) ? t.skills.enable : t.skills.disable}>
                <input type="checkbox" checked={!off.includes(s.folder)} aria-label={t.skills.toggle(s.name)}
                  onChange={(e) => void toggle(s.folder, e.target.checked)} />
                <span className="toggle-track"><span className="toggle-thumb" /></span>
              </label>
            </div>
            {shown === s.folder && (
              <>
                <p className="small">{s.description || "—"}</p>
                <button className="link-btn small" onClick={() => setOpen(open === s.folder ? null : s.folder)}>
                  {open === s.folder ? t.skills.hideBody : t.skills.showBody}
                </button>
                {open === s.folder && <div className="skill-body"><Markdown text={s.body} compact /></div>}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
