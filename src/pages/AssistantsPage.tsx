import { PageTitle } from "../components/PageTitle";
import { useState } from "react";
import { Accordion } from "../components/Accordion";
import { CheckList } from "../components/CheckList";
import { Dropdown } from "../components/Dropdown";
import { Icon } from "../components/Icon";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { mcp } from "../lib/mcp";
import { modelOptions, normalizeRef } from "../lib/providers";
import { deleteAssistant, features, newId, saveAssistant } from "../lib/storage";
import { HoldButton } from "../components/HoldButton";
import { assistantPreview, baseName, errorText, useScrollIntoView } from "../lib/ui";
import { useApp } from "../state";
import type { Assistant } from "../types";

/** Quante impostazioni facoltative sono attive (mostrato accanto ad "Avanzate"). */
function advancedCount(a: Assistant): number {
  return [a.model, a.workspace, a.skills.length, a.mcpServers.length, a.knowledgeId].filter(Boolean).length;
}

function blank(): Assistant {
  const now = Date.now();
  return { id: newId(), name: "", systemPrompt: "", skills: [], mcpServers: [], createdAt: now, updatedAt: now };
}

export function AssistantsPage() {
  const { assistants, reloadAssistants, models, config, skills, knowledge, newChat } = useApp();
  const on = features(config);
  const [edit, setEdit] = useState<Assistant | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const formRef = useScrollIntoView<HTMLElement>(edit?.id);

  const select = (a: Assistant) => {
    setEdit(structuredClone(a));
    setError("");
    setSaved(false);
  };

  const save = async () => {
    if (!edit) return;
    if (!edit.name.trim()) return setError(t.assistants.nameRequired);
    try {
      const next = { ...edit, name: edit.name.trim(), description: edit.description?.trim() || undefined, updatedAt: Date.now() };
      await saveAssistant(next);
      setEdit(next);
      setError("");
      setSaved(true);
      await reloadAssistants();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const remove = async () => {
    if (!edit) return;
    await deleteAssistant(edit.id);
    setEdit(null);
    await reloadAssistants();
  };

  const pickFolder = async () => {
    const folder = await (await backend()).pickFolder(t.chat.chooseFolder);
    if (folder && edit) setEdit({ ...edit, workspace: folder });
  };

  const persisted = edit && assistants.some((a) => a.id === edit.id);
  const set = (patch: Partial<Assistant>) => {
    setEdit((e) => (e ? { ...e, ...patch } : e));
    setSaved(false);
  };

  return (
    <div className="page page-split">
      <section className="list-pane">
        <div className="page-head">
          <PageTitle icon="bot">{t.assistants.title}</PageTitle>
          <button className="btn btn-primary" onClick={() => select(blank())}>
            <Icon name="plus" /> {t.assistants.new}
          </button>
        </div>
        <p className="muted">{t.assistants.intro}</p>
        {assistants.length === 0 && <p className="muted">{t.assistants.empty}</p>}
        {assistants.map((a) => (
          <button key={a.id} className={"card card-btn" + (edit?.id === a.id ? " active" : "")} onClick={() => select(a)}>
            <strong>{a.name}</strong>
            {/* La card è già un pulsante: si apre quando la si seleziona. */}
            <span className={"small muted" + (edit?.id === a.id ? "" : " one-line")}>{assistantPreview(a) || "—"}</span>
          </button>
        ))}
      </section>

      {edit && (
        <section className="form-pane" ref={formRef}>
          <label className="field">
            <span>{t.assistants.name}</span>
            <input value={edit.name} placeholder={t.assistants.namePlaceholder} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="field">
            <span>{t.assistants.description}</span>
            <input value={edit.description ?? ""} maxLength={200} placeholder={t.assistants.descriptionPlaceholder}
              onChange={(e) => set({ description: e.target.value || undefined })} />
          </label>
          <label className="field">
            <span>{t.assistants.systemPrompt}</span>
            <textarea rows={10} value={edit.systemPrompt} placeholder={t.assistants.systemPromptPlaceholder}
              onChange={(e) => set({ systemPrompt: e.target.value })} />
          </label>
          <Accordion key={edit.id} title={t.common.advanced} hint={t.common.advancedSet(advancedCount(edit))}>
            <div className="field">
              <span>{t.assistants.model}</span>
              <Dropdown
                icon="spark"
                value={normalizeRef(edit.model ?? "", models)}
                onChange={(m) => set({ model: m || undefined })}
                searchable={models.length > 6}
                options={[{ value: "", label: t.common.defaultOption }, ...modelOptions(models, config, edit.model)]}
              />
            </div>
            {on.knowledge && (
              <div className="field">
                <span>{t.assistants.knowledge}</span>
                <Dropdown
                  icon="book"
                  value={edit.knowledgeId ?? ""}
                  onChange={(id) => set({ knowledgeId: id || undefined })}
                  options={[
                    { value: "", label: t.chat.noKnowledge },
                    ...knowledge.map((kb) => ({ value: kb.id, label: kb.name, hint: t.knowledge.fileCount(kb.files.length) })),
                  ]}
                />
                <span className="small muted">{t.assistants.knowledgeHint}</span>
              </div>
            )}
            {on.mcp && (
              <div className="field">
                <span>{t.assistants.mcp}</span>
                <CheckList items={mcp.names().map((n) => ({ id: n, label: n }))}
                  selected={edit.mcpServers} onChange={(ids) => set({ mcpServers: ids })} />
              </div>
            )}
            {on.skills && (
              <div className="field">
                <span>{t.assistants.skills}</span>
                <CheckList items={skills.map((s) => ({ id: s.folder, label: s.name, hint: s.description }))}
                  selected={edit.skills} onChange={(ids) => set({ skills: ids })} />
              </div>
            )}
            <div className="field">
              <span>{t.assistants.folder}</span>
              <div className="row">
                <button className="chip" onClick={pickFolder} title={edit.workspace}>
                  <Icon name="folder" size={15} /> {edit.workspace ? baseName(edit.workspace) : t.common.choose}
                </button>
                {edit.workspace && (
                  <button className="link-btn small" onClick={() => set({ workspace: undefined })}>{t.common.remove}</button>
                )}
              </div>
              {edit.workspace && <span className="small muted mono">{edit.workspace}</span>}
            </div>
          </Accordion>

          {error && <div className="banner banner-error">{error}</div>}
          <div className="row">
            <button className="btn btn-primary" onClick={save}>{saved ? t.common.saved : t.common.save}</button>
            {persisted && (
              <>
                <button className="btn" onClick={() => newChat({ assistantId: edit.id })}>
                  <Icon name="chat" /> {t.assistants.startChat}
                </button>
                <button
                  className="btn"
                  onClick={() => select({ ...edit, id: newId(), name: edit.name + t.assistants.copySuffix, createdAt: Date.now() })}
                >
                  <Icon name="copy" /> {t.assistants.duplicate}
                </button>
                <span className="spacer" />
                <HoldButton className="btn btn-danger-outline" title={t.common.hold(t.common.delete)} label={t.common.delete}
                  onHold={() => void remove()}>
                  <Icon name="trash" />
                </HoldButton>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
