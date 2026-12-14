import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { locale, t } from "../i18n";
import { useApp } from "../state";
import type { Chat } from "../types";
import { activeBudget, finishAfterOperation, loopFinishing, loopPausing } from "../lib/budgetMeter";
import { accepted } from "../lib/loopPlan";
import { ask } from "../lib/ui";
import { LoopCheckpoints } from "./LoopCheckpoints";
import { LoopPlan } from "./LoopPlan";
import { LoopLimits } from "./LoopLimits";
import { Icon } from "./Icon";
import { Markdown } from "./Markdown";
import { Offcanvas } from "./Offcanvas";

const l = t.loop.dashboard;

function Elapsed({ chat }: { chat: Chat }) {
  const [, tick] = useState(0);
  const running = chat.loop?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick(v => v + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const budget = (running && activeBudget(chat.id)) || chat.loop?.budget;
  if (!budget) return <>—</>;
  const s = Math.floor(budget.elapsedMs / 1000);
  return <>{[Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, "0")).join(":")}</>;
}

export function LoopRing({ count, total }: { count: number; total: number }) {
  const percent = Math.round(count / total * 100);
  return <div className="loop-ring" role="progressbar" aria-label={l.plan} aria-valuenow={percent}>
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="44" />
      <circle cx="50" cy="50" r="44" pathLength="100" strokeDasharray={percent + " 100"} />
    </svg>
    {percent}%
  </div>;
}

export function LoopDashboard({ chat, workspace, resume, busy }: {
  chat: Chat; workspace?: string; resume?: () => void; busy: boolean;
}) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const dashboard = useRef<HTMLDivElement>(null);
  const [history, setHistory] = useState(false);
  const loop = chat.loop!;
  const tasks = loop.plan ?? [];
  const count = tasks.filter(accepted).length;
  const running = loop.status === "running";
  const pausing = loopPausing(chat.id);
  const status = running ? loopFinishing(chat.id) ? l.stopping : pausing ? t.loop.pausing : loop.planningAttempts !== undefined ? t.loop.planning : l.active
    : loop.status === "done" ? loop.review ? t.loop.verdict[loop.review.outcome] : l.ended
    : loop.error ?? (loop.reason ? t.loop.reason[loop.reason] : l.restored);
  const stats = [
    ["clock", l.time, <Elapsed chat={chat} />],
    ["refresh", l.rounds, loop.turns + " / " + loop.limit],
    ["shieldCheck", l.resolved, tasks.flatMap(task => task.notes?.issues ?? []).filter(i => i.solution).length.toLocaleString(locale)],
  ] as const;
  const showHistory = history || !tasks.length;
  return <>
    <button className="btn btn-small" aria-expanded={open} aria-label={l.title} title={l.title} onClick={() => setOpen(true)}>
      <Icon name="layers" size={15} /><span>{l.title}</span>
    </button>
    {open && !app.pendingConfirm && createPortal(<Offcanvas title={l.title} icon="refresh" onClose={() => setOpen(false)}>
      <div className="loop-dashboard" ref={dashboard}>
        <section className="loop-overview">
          <div className="loop-summary">
            <div className="loop-objective">
              <strong className="loop-status" data-state={pausing ? "paused" : loop.status} role="status">{status}</strong>
              <Markdown text={loop.goal} compact />
              {tasks.length > 0 && <span>{l.completed(count, tasks.length)}</span>}
            </div>
            {tasks.length > 0 && <LoopRing count={count} total={tasks.length} />}
          </div>
          {loop.watch?.warning && running && <span className="warn-text">{t.loop.stallWarning}</span>}
          {loop.status !== "done" && <div className="row">
            {running && <>
              <button className="btn btn-small" disabled={pausing || !busy} title={t.loop.pause} onClick={() => app.stop(chat.id)}><Icon name="pause" size={15} />{l.pause}</button>
              <button className="btn btn-small" disabled={pausing || !busy} onClick={async () => {
                if (await ask(l.stopConfirm, { confirmLabel: l.stop })) finishAfterOperation(chat.id);
              }}><Icon name="stop" size={15} />{l.stop}</button>
            </>}
            {loop.status === "paused" && <button className="btn btn-small" disabled={busy || !resume} onClick={resume}><Icon name="play" size={15} />{t.loop.resume}</button>}
          </div>}
        </section>
        <section className="loop-metrics">
          <div className="loop-stats">
            {stats.map(([icon, label, value]) => <div key={icon}>
              <span><Icon name={icon} size={14} />{label}</span>
              <strong>{value}</strong>
            </div>)}
          </div>
          {loop.budget && <LoopLimits id={chat.id} running={running} budget={loop.budget} />}
        </section>
        {tasks.length > 0 && <div className="loop-switch">
          <button aria-pressed={!history} onClick={() => setHistory(false)}><Icon name="layers" size={16} />{l.plan}</button>
          <button aria-pressed={history} onClick={() => setHistory(true)}>
            <Icon name="undo" size={16} />{l.points} <span>{loop.checkpoints?.length ?? 0}</span>
          </button>
        </div>}
        {!showHistory && count >= 3 && count < tasks.length && loop.status !== "done" &&
          <button className="loop-jump" onClick={() => {
            const task = dashboard.current?.querySelector<HTMLDetailsElement>(".task-active > details");
            if (!task) return;
            task.open = true;
            task.querySelector("summary")?.focus({ preventScroll: true });
            task.scrollIntoView({ block: "start" });
          }}>{l.jump}<Icon name="chevron" size={14} /></button>}
        {!showHistory && loop.checkpointIssue && <div className="warn-text">{l[loop.checkpointIssue]}</div>}
        {showHistory ? <LoopCheckpoints chat={chat} workspace={workspace} disabled={busy || running || app.running.size > 0} />
          : <LoopPlan tasks={tasks} expanded ended={loop.status === "done"} />}
      </div>
    </Offcanvas>, document.body)}
  </>;
}
