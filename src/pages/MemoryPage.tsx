import { PageTitle } from "../components/PageTitle";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Dropdown } from "../components/Dropdown";
import { ExpandableText } from "../components/ExpandableText";
import { Icon } from "../components/Icon";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { addMemory, memoryItems, readMemory, removeMemory, replaceMemory, writeMemory } from "../lib/memory";
import { features } from "../lib/storage";
import { HoldButton } from "../components/HoldButton";
import { baseName, errorText } from "../lib/ui";
import { useApp } from "../state";

/** Link per aprire MEMORY.md con l'applicazione predefinita e la sua cartella in Esplora file (solo app desktop). */
function MemoryFileLinks({ root, exists, onCreated, onError }: {
  root: string | null;
  exists: boolean;
  onCreated(): Promise<void>;
  onError(message: string): void;
}) {
  const { desktop } = useApp();
  if (!desktop) return null;

  const open = async (reveal: boolean) => {
    onError("");
    try {
      // Il file si crea al primo ricordo; aprendolo prima si crea vuoto, con il titolo.
      // Si rilegge adesso: un file comparso nel frattempo non si sovrascrive.
      if (!reveal && !exists && (await readMemory(root)) === null) {
        await writeMemory(root, `${t.memory.fileTitle}\n`);
        await onCreated();
      }
      await (await backend()).openMemory(root, reveal);
    } catch (e) {
      onError(errorText(e));
    }
  };

  return (
    <div className="memory-file-links">
      <button className="link-btn small" onClick={() => void open(true)}>
        <Icon name="folder" size={13} /> {t.memory.reveal}
      </button>
      <button className="link-btn small" onClick={() => void open(false)}>
        <Icon name="file" size={13} /> {t.memory.openFile}
      </button>
    </div>
  );
}

/** Elenco modificabile dei ricordi di un MEMORY.md (`root` null = memoria globale). */
function MemoryList({ root }: { root: string | null }) {
  const [content, setContent] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [error, setError] = useState("");
  // Il file c'è ma non si legge: niente elenco «vuoto», e si può ancora aprire per sistemarlo.
  const [unreadable, setUnreadable] = useState(false);
  const items = memoryItems(content);

  const load = useCallback(async () => {
    try {
      setContent(await readMemory(root));
      setUnreadable(false);
    } catch (e) {
      setContent(null);
      setUnreadable(true);
      setError(errorText(e));
    }
    setLoaded(true);
  }, [root]);

  useEffect(() => {
    setLoaded(false);
    setEditing(null);
    setError("");
    void load();
  }, [load]);

  // Ogni modifica riparte dal file su disco: un cambiamento fatto altrove nel frattempo non si perde.
  const apply = async (change: (current: string | null) => string) => {
    setError("");
    try {
      const next = change(await readMemory(root));
      await writeMemory(root, next);
      setContent(next);
      setUnreadable(false);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };

  const add = async () => {
    if (draft.trim() && (await apply((c) => addMemory(c, draft)))) setDraft("");
  };

  const save = async (old: string) => {
    if (editText.trim() && editText.trim() !== old) await apply((c) => replaceMemory(c, old, editText));
    setEditing(null);
  };

  const remove = async (text: string) => {
    await apply((c) => removeMemory(c, text));
  };

  const clear = async () => {
    await apply((c) => memoryItems(c).reduce<string>((acc, item) => removeMemory(acc, item), c ?? ""));
  };

  if (!loaded) return null;
  return (
    <div className="memory-list">
      <MemoryFileLinks root={root} exists={unreadable || content !== null} onCreated={load} onError={setError} />
      {unreadable ? null : items.length === 0 ? (
        <p className="muted small">{t.memory.empty}</p>
      ) : (
        <div className="table">
          {items.map((item, i) => (
            <div key={i + item} className="table-row">
              {editing === i ? (
                <input className="grow" autoFocus value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onBlur={() => void save(item)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void save(item);
                    if (e.key === "Escape") setEditing(null);
                  }} />
              ) : (
                <div className="grow memory-item" title={t.memory.edit}
                  onDoubleClick={() => {
                    setEditText(item);
                    setEditing(i);
                  }}>
                  <ExpandableText text={item} />
                </div>
              )}
              <HoldButton title={t.common.hold(t.common.remove)} onHold={() => void remove(item)}>
                <Icon name="trash" size={15} />
              </HoldButton>
            </div>
          ))}
        </div>
      )}
      <div className="row">
        <input className="grow" value={draft} placeholder={t.memory.addPlaceholder}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <button className="btn btn-primary btn-field" disabled={!draft.trim()} onClick={() => void add()}>
          <Icon name="plus" size={14} /> {t.memory.add}
        </button>
        {items.length > 0 && (
          <HoldButton className="btn btn-field" title={t.common.hold(t.memory.clear)} label={t.memory.clear} onHold={() => void clear()}>
            <Icon name="trash" size={14} />
          </HoldButton>
        )}
      </div>
      {error && <div className="small error-text">{error}</div>}
    </div>
  );
}

export function MemoryPage() {
  const app = useApp();
  const [tab, setTab] = useState<"global" | "projects">("global");
  const [picked, setPicked] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null>(null);

  // Cartelle note: quelle delle chat, degli assistenti e dei workspace, più quelle scelte qui.
  const folders = useMemo(() => {
    const all = [
      ...app.chats.map((c) => c.workspace),
      ...app.assistants.map((a) => a.workspace),
      ...app.spaces.map((s) => s.workspace),
      ...picked,
    ].filter((f): f is string => !!f);
    return [...new Set(all)].sort((a, b) => baseName(a).localeCompare(baseName(b)));
  }, [app.chats, app.assistants, app.spaces, picked]);

  useEffect(() => {
    if (tab === "projects" && !folder && folders.length) setFolder(folders[0]);
  }, [tab, folder, folders]);

  const pick = async () => {
    try {
      const chosen = await (await backend()).pickFolder(t.chat.chooseFolder);
      if (!chosen) return;
      setPicked((p) => [...p, chosen]);
      setFolder(chosen);
    } catch {
      // Selettore non disponibile: nulla da fare.
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <PageTitle icon="brain">{t.memory.title}</PageTitle>
      </div>
      <p className="muted small">{t.memory.intro}</p>
      {!features(app.config).memory && <div className="banner banner-warn">{t.memory.off}</div>}

      <div className="memory-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "global"} className={"memory-tab" + (tab === "global" ? " active" : "")}
          onClick={() => setTab("global")}>
          {t.memory.tabGlobal}
        </button>
        <button role="tab" aria-selected={tab === "projects"} className={"memory-tab" + (tab === "projects" ? " active" : "")}
          onClick={() => setTab("projects")}>
          {t.memory.tabProjects}
        </button>
      </div>

      {tab === "global" ? (
        <MemoryList root={null} />
      ) : (
        <>
          {/* Con molti progetti il menu ha la ricerca (per nome o percorso). */}
          <div className="row memory-folders">
            {folders.length > 0 && (
              <div className="grow">
                <Dropdown icon="folder" value={folder ?? ""} onChange={setFolder} placeholder={t.memory.folders}
                  options={folders.map((f) => ({ value: f, label: baseName(f), hint: f }))} />
              </div>
            )}
            <button className="btn btn-field btn-accent-soft" onClick={() => void pick()}>
              <Icon name="plus" size={14} /> {t.memory.pickFolder}
            </button>
          </div>
          {!folders.length && <p className="muted small">{t.memory.noFolders}</p>}
          {folder && <MemoryList root={folder} />}
        </>
      )}
    </div>
  );
}
