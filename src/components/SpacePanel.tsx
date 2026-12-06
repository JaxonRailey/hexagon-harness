import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { readAttachment } from "../lib/attachments";
import { backend } from "../lib/backend";
import { mcp } from "../lib/mcp";
import { hasParams } from "../lib/params";
import { modelOptions, normalizeRef } from "../lib/providers";
import { MAX_SPACE_CHARS } from "../lib/runner";
import { features } from "../lib/storage";
import { baseName, formatSize } from "../lib/ui";
import { useApp } from "../state";
import type { Space } from "../types";
import { Accordion } from "./Accordion";
import { CheckList } from "./CheckList";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icon";
import { Offcanvas } from "./Offcanvas";
import { ParamsFields } from "./ParamsFields";

/** Impostazioni di un workspace: contesto comune a tutte le sue chat. Si salva a ogni modifica. */
export function SpacePanel() {
  const app = useApp();
  const { spaces, spacePanel, openSpace, saveSpace, assistants, knowledge, skills, models, config } = app;
  const space = spaces.find((s) => s.id === spacePanel);
  const close = useRef(() => openSpace(null)).current;
  if (!space) return null;
  return (
    <Offcanvas title={t.spaces.title(space.name)} icon="layers" onClose={close}>
      <SpaceForm key={space.id} space={space} save={(patch) => void saveSpace({ ...patch, id: space.id })}
        assistants={assistants} knowledge={knowledge} skills={skills} models={models} config={config} />
    </Offcanvas>
  );
}

/** Impostazioni avanzate scelte (mostrato accanto ad "Avanzate"). */
function advancedCount(s: Space): number {
  return [s.assistantId, s.model, s.knowledgeId, s.workspace, s.mcpServers?.length, s.skills?.length, hasParams(s.params)].filter(Boolean).length;
}

type FormProps = Pick<ReturnType<typeof useApp>, "assistants" | "knowledge" | "skills" | "models" | "config"> & {
  space: Space;
  save(patch: Partial<Space>): void;
};

function SpaceForm({ space, save, assistants, knowledge, skills, models, config }: FormProps) {
  const on = features(config);
  const [name, setName] = useState(space.name);
  const [prompt, setPrompt] = useState(space.systemPrompt ?? "");
  const [notice, setNotice] = useState("");
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => setName(space.name), [space.name]);

  // Chiudendo il pannello i campi non perdono il fuoco: si salva ciò che è stato scritto.
  const pending = useRef({ name, prompt, space, save });
  pending.current = { name, prompt, space, save };
  useEffect(() => () => {
    const p = pending.current;
    const patch: Partial<Space> = {};
    if (p.name.trim() && p.name.trim() !== p.space.name) patch.name = p.name.trim();
    if (p.prompt !== (p.space.systemPrompt ?? "")) patch.systemPrompt = p.prompt.trim() || undefined;
    if (Object.keys(patch).length) p.save(patch);
  }, []);

  const files = space.attachments ?? [];
  const used = files.reduce((n, f) => n + f.content.length, 0);

  const addFiles = async (list: File[]) => {
    const next = [...files];
    const skipped: string[] = [];
    let total = used;
    for (const file of list) {
      const read = await readAttachment(file);
      if (!read.readable) {
        skipped.push(t.spaces.fileSkipped(read.name));
        continue;
      }
      if (total + read.content.length > MAX_SPACE_CHARS) {
        skipped.push(t.spaces.filesTooBig(formatSize(MAX_SPACE_CHARS)));
        break;
      }
      total += read.content.length;
      // Un file con lo stesso nome viene sostituito.
      const at = next.findIndex((f) => f.path === read.name);
      if (at >= 0) next[at] = { path: read.name, content: read.content };
      else next.push({ path: read.name, content: read.content });
    }
    setNotice(skipped.join(" "));
    save({ attachments: next.length ? next : undefined });
  };

  const pickFolder = async () => {
    const folder = await (await backend()).pickFolder(t.chat.chooseFolder);
    if (folder) save({ workspace: folder });
  };

  return (
    <div className="space-form">
      <p className="small muted">{t.spaces.intro}</p>
      <label className="field">
        <span>{t.spaces.name}</span>
        <input value={name} onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name.trim() !== space.name && save({ name: name.trim() })} />
      </label>

      <label className="field">
        <span>{t.spaces.systemPrompt}</span>
        <textarea rows={6} value={prompt} placeholder={t.spaces.systemPromptPlaceholder}
          onChange={(e) => setPrompt(e.target.value)}
          onBlur={() => prompt !== (space.systemPrompt ?? "") && save({ systemPrompt: prompt.trim() || undefined })} />
        <span className="small muted">{t.spaces.systemPromptHint}</span>
      </label>

      <div className="field">
        <span>{t.spaces.files}</span>
        <span className="small muted">{t.spaces.filesHint}</span>
        <div className={"dropzone dropzone-small" + (over ? " over" : "")}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
          onDrop={(e) => {
            setOver(false);
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            void addFiles([...e.dataTransfer.files]);
          }}>
          <p>
            {t.knowledge.drop}{" "}
            <button className="dropzone-link" onClick={() => fileInput.current?.click()}>{t.knowledge.clickHere}</button>
          </p>
          <p className="small muted">{t.spaces.filesSize(formatSize(used), formatSize(MAX_SPACE_CHARS))}</p>
        </div>
        {files.length > 0 && (
          <div className="space-files">
            {files.map((f) => (
              <span key={f.path} className="pending-file" title={f.path}>
                <Icon name="file" size={13} /> {f.path} <span className="muted">{formatSize(f.content.length)}</span>
                <button className="pending-file-x" title={t.common.remove}
                  onClick={() => {
                    const next = files.filter((x) => x.path !== f.path);
                    save({ attachments: next.length ? next : undefined });
                  }}>
                  <Icon name="x" size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <input ref={fileInput} type="file" multiple hidden
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }} />
        {notice && <span className="small warn-text">{notice}</span>}
      </div>

      <Accordion title={t.common.advanced} hint={t.common.advancedSet(advancedCount(space))}>
        {on.assistants && (
          <div className="field">
            <span>{t.spaces.assistant}</span>
            <Dropdown icon="bot" value={space.assistantId ?? ""} onChange={(id) => save({ assistantId: id || undefined })}
              options={[{ value: "", label: t.chat.noAssistant }, ...assistants.map((a) => ({ value: a.id, label: a.name }))]} />
            <span className="small muted">{t.spaces.assistantHint}</span>
          </div>
        )}

        <div className="field">
          <span>{t.spaces.model}</span>
          <Dropdown icon="spark" value={normalizeRef(space.model ?? "", models)} searchable={models.length > 6}
            onChange={(m) => save({ model: m || undefined })}
            options={[{ value: "", label: t.common.defaultOption }, ...modelOptions(models, config, space.model)]} />
        </div>

        {on.knowledge && (
          <div className="field">
            <span>{t.spaces.knowledge}</span>
            <Dropdown icon="book" value={space.knowledgeId ?? ""} onChange={(id) => save({ knowledgeId: id || undefined })}
              options={[{ value: "", label: t.chat.noKnowledge }, ...knowledge.map((kb) => ({ value: kb.id, label: kb.name }))]} />
          </div>
        )}

        <div className="field">
          <span>{t.spaces.folder}</span>
          <div className="row">
            <button className="chip" onClick={pickFolder} title={space.workspace}>
              <Icon name="folder" size={15} /> {space.workspace ? baseName(space.workspace) : t.common.choose}
            </button>
            {space.workspace && <button className="link-btn small" onClick={() => save({ workspace: undefined })}>{t.common.remove}</button>}
          </div>
          {space.workspace && <span className="small muted mono">{space.workspace}</span>}
        </div>

        {on.mcp && (
          <div className="field">
            <span>{t.spaces.mcp}</span>
            <CheckList items={mcp.names().map((n) => ({ id: n, label: n }))} selected={space.mcpServers ?? []}
              onChange={(ids) => save({ mcpServers: ids.length ? ids : undefined })} />
            <span className="small muted">{t.spaces.allHint}</span>
          </div>
        )}

        {on.skills && (
          <div className="field">
            <span>{t.spaces.skills}</span>
            <CheckList items={skills.map((s) => ({ id: s.folder, label: s.name, hint: s.description }))} selected={space.skills ?? []}
              onChange={(ids) => save({ skills: ids.length ? ids : undefined })} />
            <span className="small muted">{t.spaces.allHint}</span>
          </div>
        )}

        {on.params && (
          <div className="field">
            <span>{t.spaces.params}</span>
            <span className="small muted">{t.spaces.paramsHint}</span>
            <ParamsFields value={space.params} fallback={config.modelParams} resetHint={t.spaces.resetParams}
              onChange={(p) => save({ params: hasParams(p) ? p : undefined })} />
          </div>
        )}
      </Accordion>
    </div>
  );
}
