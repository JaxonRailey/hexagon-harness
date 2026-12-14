import { t } from "../i18n";
import type { BudgetLimits, Chat } from "../types";
import { loopFinishing, loopPausing } from "../lib/budgetMeter";
import { accepted } from "../lib/loopPlan";
import { Icon } from "./Icon";
import { LoopDashboard, LoopRing } from "./LoopDashboard";
import { LoopLimits } from "./LoopLimits";
import { LoopPlan } from "./LoopPlan";
import { Markdown } from "./Markdown";

export function LoopBar({ chat, workspace, busy, resume, ceiling, save }: {
  chat: Chat; workspace?: string; busy: boolean; resume?: () => void;
  ceiling?: BudgetLimits; save: (limits: BudgetLimits) => void;
}) {
  const loop = chat.loop!;
  const tasks = loop.plan ?? [];
  const count = tasks.filter(accepted).length;
  const running = loop.status === "running";
  const done = loop.status === "done";
  const pausing = running && loopPausing(chat.id);
  const review = loop.review?.outcome;
  const verified = done && review === "verified";
  const l = t.loop.dashboard;
  const status = done ? review ? t.loop.verdict[review] : l.ended
    : running ? t.loop.running(loop.turns, loop.limit) : t.loop.stopped(loop.turns);
  const notice = pausing ? loopFinishing(chat.id) ? l.stopping : t.loop.pausing
    : running && loop.watch?.warning ? t.loop.stallWarning
    : loop.status === "paused" ? loop.error ?? (loop.reason ? t.loop.reason[loop.reason] : l.restored) : undefined;
  const warning = !!notice || (done && review && !verified && review !== "unchecked");
  const title = done ? loop.goal : tasks[count]?.title || loop.goal;

  return <section className="loop-bar" data-tone={warning ? "warn" : verified ? "ok" : "active"}>
    <div className="loop-bar-head">
      {tasks.length ? <LoopRing count={count} total={tasks.length} /> :
        <span className="loop-symbol"><Icon name={verified ? "check" : running ? "refresh" : done ? "stop" : "pause"} /></span>}
      <div className="loop-bar-copy">
        <strong role="status">{status}{running && loop.planningAttempts !== undefined && " · " + t.loop.planning}</strong>
        <div className="loop-focus" title={title}><Markdown text={title} compact /></div>
      </div>
      <div className="loop-actions">
        {loop.status === "paused" && <button className="btn btn-small btn-primary" disabled={busy || !resume} onClick={resume}>
          <Icon name="play" size={14} />{t.loop.resume}
        </button>}
        <LoopDashboard chat={chat} workspace={workspace} busy={busy} resume={resume} />
      </div>
    </div>
    {notice && <div role="status" className="loop-alert">{notice}</div>}
    {loop.checkpointIssue && <div className="loop-alert">{l[loop.checkpointIssue]}</div>}
    {(!done && tasks.length > 0 || loop.budget) && <div className="loop-bar-tools">
      {!done && tasks.length > 0 && <LoopPlan tasks={tasks} />}
      {loop.budget && <LoopLimits compact id={chat.id} budget={loop.budget} running={running}
        ceiling={ceiling} save={pausing || done ? undefined : save} />}
    </div>}
  </section>;
}
