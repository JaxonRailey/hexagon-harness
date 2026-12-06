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
import { deleteTask, initialRun, newTask, saveTask } from "../lib/scheduler";
import { features } from "../lib/storage";
import { HoldButton } from "../components/HoldButton";
import { baseName, errorText, formatDate, useScrollIntoView } from "../lib/ui";
import { useApp } from "../state";
import type { RepeatUnit, ScheduledTask } from "../types";

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = 24 * 60 * 60_000;

/** Data nel formato di <input type="datetime-local"> (ora locale). */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function describe(task: ScheduledTask): string {
  const when = new Date(task.startAt);
  const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
  if (task.repeat === "none") return t.tasks.once(formatDate(task.startAt));
  const base = t.tasks.every(task.every, task.repeat, time);
  return task.endAt === undefined ? base : `${base}, ${t.tasks.until(formatDate(task.endAt))}`;
}

/** Quante impostazioni facoltative sono attive (mostrato accanto ad "Avanzate"). */
function advancedCount(task: ScheduledTask): number {
  return [task.model, task.knowledgeId, task.mcpServers.length, task.skills.length, task.workspace].filter(Boolean).length;
}

function status(task: ScheduledTask, running: boolean): { cls: string; text: string } {
  if (running) return { cls: "status-starting", text: t.tasks.running };
  if (!task.enabled) return { cls: "status-stopped", text: t.tasks.disabled };
  if (task.lastError) return { cls: "status-error", text: t.tasks.failed };
  if (task.nextRunAt === undefined) return { cls: "status-stopped", text: task.endAt !== undefined ? t.tasks.ended : t.tasks.done };
  return { cls: "status-ready", text: t.tasks.next(formatDate(task.nextRunAt)) };
}

export function TasksPage() {
  const app = useApp();
  const { tasks, models, config, knowledge, skills, runningTasks } = app;
  const on = features(config);
  const [edit, setEdit] = useState<ScheduledTask | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const formRef = useScrollIntoView<HTMLElement>(edit?.id);

  const select = (task: ScheduledTask) => {
    setEdit(structuredClone(task));
    setError("");
    setSaved(false);
  };

  const set = (patch: Partial<ScheduledTask>) => {
    setEdit((e) => (e ? { ...e, ...patch } : e));
    setSaved(false);
  };

  const persisted = !!edit && tasks.some((x) => x.id === edit.id);
  const original = edit ? tasks.find((x) => x.id === edit.id) : undefined;

  const save = async (): Promise<ScheduledTask | null> => {
    if (!edit) return null;
    if (!edit.name.trim()) {
      setError(t.tasks.nameRequired);
      return null;
    }
    if (!edit.prompt.trim()) {
      setError(t.tasks.promptRequired);
      return null;
    }
    // La data di fine vale solo per le attività che si ripetono.
    const endAt = edit.repeat === "none" ? undefined : edit.endAt;
    if (endAt !== undefined && endAt <= edit.startAt) {
      setError(t.tasks.endBeforeStart);
      return null;
    }
    const now = Date.now();
    const draft: ScheduledTask = { ...edit, endAt, name: edit.name.trim(), every: Math.max(1, Math.round(edit.every || 1)) };
    // La pianificazione si ricalcola solo se cambiano date, ripetizione o attivazione.
    const scheduleChanged =
      !original ||
      original.startAt !== draft.startAt ||
      original.endAt !== draft.endAt ||
      original.repeat !== draft.repeat ||
      original.every !== draft.every ||
      original.enabled !== draft.enabled;
    const next: ScheduledTask = { ...draft, nextRunAt: scheduleChanged ? initialRun(draft, now) : draft.nextRunAt, updatedAt: now };
    try {
      await saveTask(next);
      setEdit(next);
      setError("");
      setSaved(true);
      await app.reloadTasks();
      return next;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  };

  const runNow = async () => {
    const task = await save();
    if (task) void app.runTaskNow(task);
  };

  const pickFolder = async () => {
    const folder = await (await backend()).pickFolder(t.chat.chooseFolder);
    if (folder) set({ workspace: folder });
  };

  const remove = async () => {
    if (!edit) return;
    await deleteTask(edit.id);
    setEdit(null);
    await app.reloadTasks();
  };

  const repeatOptions: { value: RepeatUnit; label: string }[] = [
    { value: "none", label: t.tasks.repeatNone },
    { value: "minutes", label: t.tasks.units.minutes },
    { value: "hours", label: t.tasks.units.hours },
    { value: "days", label: t.tasks.units.days },
    { value: "weeks", label: t.tasks.units.weeks },
  ];

  const dateInput = (value: number, onChange: (ms: number) => void) => (
    <input
      type="datetime-local"
      value={toLocalInput(value)}
      onChange={(e) => {
        const ms = new Date(e.target.value).getTime();
        if (!Number.isNaN(ms)) onChange(ms);
      }}
    />
  );

  return (
    <div className="page page-split">
      <section className="list-pane">
        <div className="page-head">
          <PageTitle icon="clock">{t.tasks.title}</PageTitle>
          <button className="btn btn-primary" onClick={() => select(newTask())}>
            <Icon name="plus" /> {t.tasks.new}
          </button>
        </div>
        <p className="muted">{t.tasks.intro}</p>
        {tasks.length === 0 && <p className="muted">{t.tasks.empty}</p>}
        {tasks.map((task) => {
          const s = status(task, runningTasks.has(task.id));
          return (
            <button key={task.id} className={"card card-btn" + (edit?.id === task.id ? " active" : "")} onClick={() => select(task)}>
              <div className="row">
                <span className={`status ${s.cls}`} />
                <strong className="grow">{task.name}</strong>
                <span className="small muted">{s.text}</span>
              </div>
              <span className="small muted">{describe(task)}</span>
            </button>
          );
        })}
      </section>

      {edit && (
        <section className="form-pane" ref={formRef}>
          <label className="field">
            <span>{t.tasks.name}</span>
            <input value={edit.name} placeholder={t.tasks.namePlaceholder} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="field">
            <span>{t.tasks.prompt}</span>
            <textarea rows={6} value={edit.prompt} placeholder={t.tasks.promptPlaceholder} onChange={(e) => set({ prompt: e.target.value })} />
          </label>

          <label className="field">
            <span>{t.tasks.startAt}</span>
            {dateInput(edit.startAt, (ms) => set({ startAt: ms }))}
          </label>
          <div className="field">
            <span>{t.tasks.repeat}</span>
            <div className="row nowrap">
              {edit.repeat !== "none" && (
                <>
                  <span className="small muted">{t.tasks.everyLabel}</span>
                  <input type="number" min={1} className="input-tiny" value={edit.every}
                    onChange={(e) => set({ every: Math.max(1, Number(e.target.value) || 1) })} />
                </>
              )}
              <div className="grow">
                <Dropdown icon="clock" value={edit.repeat} onChange={(v) => set({ repeat: v as RepeatUnit })} options={repeatOptions} />
              </div>
            </div>
          </div>
          {edit.repeat !== "none" && (
            <div className="field">
              <label className="toggle">
                <input type="checkbox" checked={edit.endAt !== undefined}
                  onChange={(e) => set({ endAt: e.target.checked ? Math.max(edit.startAt, Date.now()) + 30 * DAY : undefined })} />
                <span className="toggle-track"><span className="toggle-thumb" /></span>
                <span><strong>{t.tasks.hasEnd}</strong></span>
              </label>
              {edit.endAt !== undefined && (
                <label className="field">
                  <span>{t.tasks.endAt}</span>
                  {dateInput(edit.endAt, (ms) => set({ endAt: ms }))}
                </label>
              )}
            </div>
          )}
          <p className="small muted schedule-preview">
            <Icon name="clock" size={13} /> {describe(edit)}
          </p>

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
                <span>{t.knowledge.title}</span>
                <Dropdown
                  icon="book"
                  value={edit.knowledgeId ?? ""}
                  onChange={(id) => set({ knowledgeId: id || undefined })}
                  options={[
                    { value: "", label: t.chat.noKnowledge },
                    ...knowledge.map((kb) => ({ value: kb.id, label: kb.name, hint: t.knowledge.fileCount(kb.files.length) })),
                  ]}
                />
              </div>
            )}
            {on.mcp && (
              <div className="field">
                <span>{t.assistants.mcp}</span>
                <CheckList items={mcp.names().map((n) => ({ id: n, label: n }))} selected={edit.mcpServers}
                  onChange={(ids) => set({ mcpServers: ids })} />
              </div>
            )}
            {on.skills && (
              <div className="field">
                <span>{t.assistants.skills}</span>
                <CheckList items={skills.map((s) => ({ id: s.folder, label: s.name, hint: s.description }))} selected={edit.skills}
                  onChange={(ids) => set({ skills: ids })} />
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
              <span className="small muted">{t.tasks.folderHint}</span>
            </div>
          </Accordion>

          <label className="toggle">
            <input type="checkbox" checked={edit.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            <span className="toggle-track"><span className="toggle-thumb" /></span>
            <span><strong>{t.tasks.enabled}</strong></span>
          </label>

          <p className="small muted">{t.tasks.note}</p>
          {original?.lastRunAt && (
            <p className="small">
              {t.tasks.lastRun(formatDate(original.lastRunAt))}
              {original.lastError && <span className="error-text block">{original.lastError}</span>}
            </p>
          )}

          {error && <div className="banner banner-error">{error}</div>}
          <div className="row">
            <button className="btn btn-primary" onClick={() => void save()}>{saved ? t.common.saved : t.common.save}</button>
            <button className="btn" onClick={runNow} disabled={runningTasks.has(edit.id)}>
              {runningTasks.has(edit.id) ? <span className="spinner" /> : <Icon name="play" size={14} />} {t.tasks.runNow}
            </button>
            {persisted && (
              <>
                <button className="btn" onClick={() => app.openChat(edit.chatId)}>
                  <Icon name="chat" /> {t.tasks.openChat}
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
