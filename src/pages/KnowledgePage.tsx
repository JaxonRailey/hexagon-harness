import { PageTitle } from "../components/PageTitle";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Icon } from "../components/Icon";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { buildDoc, SUPPORTED_EXTENSIONS } from "../lib/knowledge";
import {
  addKnowledgeFile,
  createKnowledgeBase,
  deleteKnowledgeBase,
  knowledgeFolder,
  removeKnowledgeFile,
  renameKnowledgeBase,
} from "../lib/storage";
import { HoldButton } from "../components/HoldButton";
import { errorText, formatDate, formatSize, useScrollIntoView } from "../lib/ui";
import { useApp } from "../state";
import type { KnowledgeBase } from "../types";

function KnowledgeDetail({ kb, scrollKey }: { kb: KnowledgeBase; scrollKey: string | null }) {
  const { reloadKnowledge, desktop } = useApp();
  const ref = useScrollIntoView<HTMLElement>(scrollKey);
  const [name, setName] = useState(kb.name);
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(kb.name);
    setErrors([]);
  }, [kb.id, kb.name]);

  const rename = async () => {
    if (name.trim() && name.trim() !== kb.name) {
      await renameKnowledgeBase(kb.id, name);
      await reloadKnowledge();
    } else {
      setName(kb.name);
    }
  };

  const upload = async (files: FileList | File[]) => {
    const errs: string[] = [];
    for (const file of Array.from(files)) {
      setBusy(t.knowledge.processing(file.name));
      try {
        const doc = await buildDoc(file);
        await addKnowledgeFile(kb.id, file, doc, new Uint8Array(await file.arrayBuffer()));
      } catch (e) {
        errs.push(t.knowledge.failed(file.name, errorText(e)));
      }
    }
    setBusy("");
    setErrors(errs);
    await reloadKnowledge();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
  };

  const removeFile = async (id: string) => {
    await removeKnowledgeFile(kb.id, id);
    await reloadKnowledge();
  };

  const removeBase = async () => {
    await deleteKnowledgeBase(kb.id);
    await reloadKnowledge();
  };

  return (
    <section className="form-pane" ref={ref}>
      <label className="field">
        <span>{t.knowledge.name}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={rename}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      </label>

      <div
        className={"dropzone" + (over ? " over" : "")}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <p>
          {t.knowledge.drop}{" "}
          <button className="dropzone-link" disabled={!!busy} onClick={() => input.current?.click()}>
            {t.knowledge.clickHere}
          </button>
        </p>
        <p className="small muted">{t.knowledge.supported}</p>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={SUPPORTED_EXTENSIONS.join(",")}
          onChange={(e) => {
            if (e.target.files?.length) void upload(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {busy && <div className="banner banner-info"><span className="spinner" /> {busy}</div>}
      {errors.map((err) => (
        <div key={err} className="banner banner-error">{err}</div>
      ))}

      {kb.files.length === 0 ? (
        <p className="muted">{t.knowledge.noFiles}</p>
      ) : (
        <div className="table">
          {[...kb.files].sort((a, b) => a.name.localeCompare(b.name, "it")).map((f) => (
            <div key={f.id} className="table-row">
              <Icon name="file" />
              <span className="grow">{f.name}</span>
              <span className="small muted">{formatSize(f.size)}</span>
              <span className="small muted">{t.knowledge.chunks(f.chunkCount)}</span>
              <span className="small muted">{formatDate(f.addedAt)}</span>
              <HoldButton title={t.common.hold(t.common.delete)} onHold={() => void removeFile(f.id)}>
                <Icon name="trash" size={15} />
              </HoldButton>
            </div>
          ))}
        </div>
      )}

      <div className="row">
        {desktop && (
          <button className="btn" onClick={() => backend().then((b) => b.openDataDir(knowledgeFolder(kb.id) + "/files"))}>
            <Icon name="folder" /> {t.knowledge.openFolder}
          </button>
        )}
        <span className="spacer" />
        <HoldButton className="btn btn-danger-outline" title={t.common.hold(t.knowledge.deleteBase)} label={t.knowledge.deleteBase}
          onHold={() => void removeBase()}>
          <Icon name="trash" />
        </HoldButton>
      </div>
    </section>
  );
}

export function KnowledgePage() {
  const { knowledge, reloadKnowledge } = useApp();
  const [selected, setSelected] = useState<string | null>(null);

  const current = knowledge.find((kb) => kb.id === selected) ?? knowledge[0];

  // Come per assistenti e attività: si crea subito e il nome si cambia nel modulo sotto.
  const create = async () => {
    let n = 1;
    while (knowledge.some((kb) => kb.name === t.knowledge.defaultName(n))) n++;
    const kb = await createKnowledgeBase(t.knowledge.defaultName(n));
    await reloadKnowledge();
    setSelected(kb.id);
  };

  return (
    <div className="page page-split">
      <section className="list-pane">
        <div className="page-head">
          <PageTitle icon="book">{t.knowledge.title}</PageTitle>
          <button className="btn btn-primary" onClick={create}>
            <Icon name="plus" /> {t.knowledge.new}
          </button>
        </div>
        <p className="muted">{t.knowledge.intro}</p>
        {knowledge.length === 0 && <p className="muted">{t.knowledge.empty}</p>}
        {knowledge.map((kb) => (
          <button key={kb.id} className={"card card-btn" + (current?.id === kb.id ? " active" : "")} onClick={() => setSelected(kb.id)}>
            <strong>{kb.name}</strong>
            <span className="small muted">{t.knowledge.fileCount(kb.files.length)}</span>
          </button>
        ))}
      </section>

      {current && <KnowledgeDetail kb={current} scrollKey={selected} />}
    </div>
  );
}
