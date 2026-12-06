import { useRef, useState, type CSSProperties, type DragEvent } from "react";
import { t } from "../i18n";
import { clampSidebar, SIDEBAR_MAX, SIDEBAR_MIN } from "../lib/layout";
import { features } from "../lib/storage";
import { useApp } from "../state";
import type { ChatSummary, Space } from "../types";
import { Elapsed } from "./Elapsed";
import { Icon } from "./Icon";
import { HoldButton } from "./HoldButton";

/** Tipo di dato trascinato: l'id di una chat. */
const DRAG_TYPE = "application/x-hexagon-chat";

export function Sidebar() {
  const {
    view, chats, current, newChat, openChat, removeChat, renameChat, running, runningSince, assistants, config,
    spaces, createSpace, saveSpace, deleteSpace, moveChat, openSpace, toggleSidebar, saveConfig,
  } = useApp();
  const on = features(config);
  // Larghezza mentre si trascina il bordo: si salva quando lo si lascia.
  const [width, setWidth] = useState<number | null>(null);
  const resized = useRef(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [editingSpace, setEditingSpace] = useState<string | null>(null);
  const [spaceDraft, setSpaceDraft] = useState("");
  const [dragging, setDragging] = useState<string | null>(null);
  // Zona sotto la chat trascinata: id del workspace, oppure "" per l'elenco generale.
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const commit = async () => {
    if (editing) await renameChat(editing, draft);
    setEditing(null);
  };

  const commitSpace = async (space: Space) => {
    const name = spaceDraft.trim();
    if (name && name !== space.name) await saveSpace({ ...space, name });
    setEditingSpace(null);
  };

  const addSpace = async () => {
    const space = await createSpace(t.spaces.newName);
    setSpaceDraft(space.name);
    setEditingSpace(space.id);
  };

  // Con i workspace spenti tutte le chat stanno nell'elenco generale.
  const known = new Set(spaces.map((s) => s.id));
  const inSpace = (c: ChatSummary) => on.spaces && !!c.spaceId && known.has(c.spaceId);
  const free = chats.filter((c) => !inSpace(c));

  const dropZone = (target: string) => ({
    onDragOver(e: DragEvent) {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dropTarget !== target) setDropTarget(target);
    },
    onDragLeave(e: DragEvent<HTMLElement>) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget((d) => (d === target ? null : d));
    },
    onDrop(e: DragEvent) {
      const id = e.dataTransfer.getData(DRAG_TYPE);
      if (!id) return;
      e.preventDefault();
      setDropTarget(null);
      setDragging(null);
      void moveChat(id, target || undefined);
    },
  });

  const chatRow = (c: ChatSummary) => {
    const assistant = on.assistants ? assistants.find((a) => a.id === c.assistantId) : undefined;
    if (editing === c.id) {
      return (
        <div key={c.id} className="chat-item active">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              if (e.key === "Escape") setEditing(null);
            }}
          />
        </div>
      );
    }
    return (
      <div
        key={c.id}
        className={"chat-item" + (view === "chat" && current.id === c.id ? " active" : "") + (dragging === c.id ? " dragging" : "")}
        onClick={() => openChat(c.id)}
        onDoubleClick={() => {
          setDraft(c.title);
          setEditing(c.id);
        }}
        title={t.nav.renameHint}
        // Una chat al lavoro non si sposta: il turno in corso la risalverebbe senza il workspace.
        draggable={on.spaces && !running.has(c.id)}
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, c.id);
          e.dataTransfer.effectAllowed = "move";
          setDragging(c.id);
        }}
        onDragEnd={() => {
          setDragging(null);
          setDropTarget(null);
        }}
      >
        <div className="chat-item-text">
          <span className="chat-item-title">
            {running.has(c.id) && <span className="dot" />}
            {c.taskId && <span className="chat-item-icon"><Icon name="clock" size={13} /></span>}
            {c.title || t.chat.untitled}
          </span>
          {assistant && <span className="chat-item-sub">{assistant.name}</span>}
        </div>
        {runningSince[c.id] && <Elapsed since={runningSince[c.id]} />}
        {/* Si elimina tenendo premuto 1,5 s: la pressione fa da conferma, niente finestra. */}
        <HoldButton title={t.nav.deleteChat} onHold={() => void removeChat(c.id)}>
          <Icon name="trash" size={15} />
        </HoldButton>
      </div>
    );
  };

  const spaceGroup = (space: Space) => {
    const list = chats.filter((c) => c.spaceId === space.id);
    const open = !space.collapsed;
    return (
      <div key={space.id} className={"space-group" + (dropTarget === space.id ? " drop-on" : "")} {...dropZone(space.id)}>
        {editingSpace === space.id ? (
          <div className="space-head">
            <Icon name="layers" size={14} />
            <input
              autoFocus
              value={spaceDraft}
              onChange={(e) => setSpaceDraft(e.target.value)}
              onFocus={(e) => e.target.select()}
              onBlur={() => void commitSpace(space)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitSpace(space);
                if (e.key === "Escape") setEditingSpace(null);
              }}
            />
          </div>
        ) : (
          <div
            className="space-head"
            role="button"
            aria-expanded={open}
            title={t.spaces.renameHint}
            onClick={() => void saveSpace({ ...space, collapsed: open || undefined })}
            onDoubleClick={() => {
              setSpaceDraft(space.name);
              setEditingSpace(space.id);
            }}
          >
            <Icon name="chevron" size={12} className={"space-chevron" + (open ? " open" : "")} />
            <Icon name="layers" size={14} />
            <span className="space-name">{space.name}</span>
            <span className="space-count">{list.length}</span>
            <span className="space-actions" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <button className="icon-btn" title={t.spaces.newChat} aria-label={t.spaces.newChat} onClick={() => newChat({ spaceId: space.id })}>
                <Icon name="plus" size={14} />
              </button>
              <button className="icon-btn" title={t.spaces.settings} aria-label={t.spaces.settings} onClick={() => openSpace(space.id)}>
                <Icon name="gear" size={14} />
              </button>
              <HoldButton title={t.common.hold(t.spaces.remove)} onHold={() => void deleteSpace(space.id)}>
                <Icon name="trash" size={14} />
              </HoldButton>
            </span>
          </div>
        )}
        {open && (
          <div className="space-chats">
            {list.length ? list.map(chatRow) : <p className="space-empty">{t.spaces.dropHere}</p>}
          </div>
        )}
      </div>
    );
  };

  const draggingFromSpace = !!dragging && chats.some((c) => c.id === dragging && inSpace(c));
  const shownWidth = width ?? config.sidebarWidth;

  return (
    <aside className="sidebar" style={shownWidth ? ({ "--sidebar-width": `${shownWidth}px` } as CSSProperties) : undefined}>
      <div
        className={"sidebar-resize" + (width !== null ? " active" : "")}
        role="separator"
        aria-orientation="vertical"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={shownWidth}
        tabIndex={0}
        title={t.nav.resizeChats}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setWidth(e.currentTarget.parentElement!.getBoundingClientRect().width);
        }}
        onPointerMove={(e) => {
          if (width === null) return;
          resized.current = true;
          setWidth(clampSidebar(e.clientX - e.currentTarget.parentElement!.getBoundingClientRect().left));
        }}
        onPointerUp={() => {
          if (width === null) return;
          // Un semplice clic non salva nulla; finché non è salvata resta la larghezza appena scelta.
          if (!resized.current) return setWidth(null);
          resized.current = false;
          void saveConfig({ ...config, sidebarWidth: width }).finally(() => setWidth(null));
        }}
        onDoubleClick={() => void saveConfig({ ...config, sidebarWidth: undefined })}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const from = e.currentTarget.parentElement!.getBoundingClientRect().width;
          void saveConfig({ ...config, sidebarWidth: clampSidebar(from + (e.key === "ArrowLeft" ? -16 : 16)) });
        }}
      />
      <div className="sidebar-section">
        {/* A elenco nascosto si riapre con l'icona Chat della barra di icone o con Ctrl+B. */}
        <button className="icon-btn sidebar-toggle" title={t.nav.hideChats} aria-label={t.nav.hideChats} onClick={toggleSidebar}>
          <Icon name="sidebar" size={18} />
        </button>
        {t.nav.chats}
      </div>
      <nav className="chat-list">
        {on.spaces && spaces.map(spaceGroup)}
        <div className={"free-chats" + (dropTarget === "" ? " drop-on" : "")} {...dropZone("")}>
          {draggingFromSpace && <p className="space-empty">{t.spaces.dropOut}</p>}
          {chats.length === 0 && (
            <div className="chat-empty" role="img" aria-label={t.nav.noChats} title={t.nav.noChats}>
              <Icon name="chat" size={36} />
            </div>
          )}
          {free.map(chatRow)}
        </div>
      </nav>
      {on.spaces && (
        <button className="add-space" title={t.spaces.addHint} onClick={() => void addSpace()}>
          <Icon name="plus" size={14} /> {t.spaces.add}
        </button>
      )}
    </aside>
  );
}
