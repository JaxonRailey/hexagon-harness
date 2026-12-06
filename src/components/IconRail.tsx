import { useRef, useState, type HTMLAttributes, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "../i18n";
import { backend } from "../lib/backend";
import { moveTo, ordered } from "../lib/layout";
import { features } from "../lib/storage";
import { useApp, VIEW_FEATURE, type View } from "../state";
import { Icon, type IconName } from "./Icon";

const NAV: { view: View; label: string; icon: IconName }[] = [
  { view: "assistants", label: t.nav.assistants, icon: "bot" },
  { view: "knowledge", label: t.nav.knowledge, icon: "book" },
  { view: "skills", label: t.nav.skills, icon: "puzzle" },
  { view: "tasks", label: t.nav.tasks, icon: "clock" },
  { view: "memory", label: t.nav.memory, icon: "brain" },
  { view: "mcp", label: t.nav.mcp, icon: "server" },
  { view: "providers", label: t.nav.providers, icon: "plug" },
];
const NAV_VIEWS = NAV.map((n) => n.view);

/** Movimento minimo perché un clic diventi un trascinamento. */
const DRAG_THRESHOLD = 6;

/** Sito di Hexagon, aperto cliccando il logo. */
const SITE_URL = "https://hexagon-harness.app/";

function RailButton({ icon, label, active, onClick, ...rest }: {
  icon: IconName;
  label: string;
  active?: boolean;
  onClick(): void;
} & Omit<HTMLAttributes<HTMLButtonElement>, "onClick">) {
  return (
    <button className={"rail-btn" + (active ? " active" : "")} data-tip={label} aria-label={label} onClick={onClick} {...rest}>
      <Icon name={icon} size={20} />
    </button>
  );
}

/** Barra di icone ancorata al bordo: nuova chat e pagine, che si riordinano trascinandole; il nome è nel tooltip. */
export function IconRail() {
  const { view, setView, newChat, config, saveConfig, toggleSidebar } = useApp();
  const on = features(config);
  const list = useRef<HTMLDivElement>(null);
  // Ordine durante il trascinamento: si salva quando si lascia l'icona.
  const [draft, setDraft] = useState<View[] | null>(null);
  const press = useRef<{ view: View; y: number } | null>(null);
  const dragged = useRef(false);

  const order = draft ?? ordered(config.railOrder, NAV_VIEWS);
  const nav = order.flatMap((v) => NAV.filter((n) => n.view === v)).filter((n) => {
    const feature = VIEW_FEATURE[n.view];
    return !feature || on[feature];
  });

  const dragEvents = (item: View) => ({
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0) return;
      press.current = { view: item, y: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent) {
      if (!press.current || (!draft && Math.abs(e.clientY - press.current.y) < DRAG_THRESHOLD)) return;
      const over = [...(list.current?.querySelectorAll<HTMLElement>("[data-view]") ?? [])]
        .find((el) => e.clientY < el.getBoundingClientRect().bottom + 2)?.dataset.view as View | undefined;
      const last = nav[nav.length - 1].view;
      setDraft(moveTo(order, item, over ?? last));
    },
    onPointerUp() {
      press.current = null;
      if (!draft) return;
      dragged.current = true;
      void saveConfig({ ...config, railOrder: draft }).finally(() => setDraft(null));
    },
    onPointerCancel() {
      press.current = null;
      setDraft(null);
    },
    onKeyDown(e: KeyboardEvent) {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const at = nav.findIndex((n) => n.view === item) + (e.key === "ArrowUp" ? -1 : 1);
      if (nav[at]) void saveConfig({ ...config, railOrder: moveTo(order, item, nav[at].view) });
    },
  });

  return (
    <aside className="rail">
      <a className="rail-logo" href={SITE_URL} data-tip={t.app.site} aria-label={t.app.site}
        onClick={(e) => {
          e.preventDefault();
          void backend().then((b) => b.openUrl(SITE_URL));
        }}>
        <img src="/icon.png" alt="" />
      </a>
      <RailButton icon="plus" label={t.nav.newChat} onClick={() => newChat()} />
      <RailButton icon="chat" label={t.nav.chats} active={view === "chat"}
        onClick={() => {
          setView("chat");
          if (config.sidebarHidden) toggleSidebar();
        }} />
      <div className="rail-sep" />
      <div ref={list} className={"rail-nav" + (draft ? " dragging" : "")}>
        {nav.map((n) => (
          <RailButton key={n.view} data-view={n.view} icon={n.icon} label={n.label} active={view === n.view} {...dragEvents(n.view)}
            onClick={() => {
              // Il clic che chiude un trascinamento non apre la pagina.
              if (!dragged.current) setView(n.view);
              dragged.current = false;
            }} />
        ))}
      </div>
      <div className="rail-end">
        <RailButton icon="gear" label={t.nav.settings} active={view === "settings"} onClick={() => setView("settings")} />
      </div>
    </aside>
  );
}
