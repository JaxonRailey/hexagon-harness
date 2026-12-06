import { useState } from "react";
import { t } from "../i18n";
import { isFinal } from "../lib/multiagent";
import { plainText } from "../lib/text";
import type { AgentStatus, AgentTrace, MultiRun, SubTask } from "../types";
import { Elapsed } from "./Elapsed";
import { Icon } from "./Icon";
import { useFollow } from "./LiveText";
import { Markdown } from "./Markdown";

export interface MultiControls {
  /** Testo della richiesta dell'utente. */
  prompt: string;
  /** La chat ha un turno in corso: senza, uno stato non finale vuol dire che l'operazione si è interrotta. */
  running: boolean;
  /** Presenti solo mentre la proposta attende la scelta dell'utente. */
  onAccept?(): void;
  onDecline?(): void;
  onCancel(): void;
}

function Badge({ status }: { status: AgentStatus }) {
  return (
    <span className={`multi-badge multi-badge-${status}`}>
      {status === "running" && <span className="spinner" />}
      {t.multi.agentStatus[status]}
    </span>
  );
}

/** Riga di attività di un agente: si apre sui passaggi fatti e sul testo che sta producendo. */
function TraceView({ activity, trace, live }: { activity?: string; trace?: AgentTrace; live: boolean }) {
  const [open, setOpen] = useState(false);
  const follow = useFollow<HTMLDivElement>(open && live ? trace?.text ?? "" : "");
  const steps = trace?.steps ?? [];
  if (!live && !steps.length) return null;
  return (
    <div className="multi-trace">
      <button className="multi-trace-head small muted" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="multi-activity">{activity ?? (live ? t.multi.working : t.multi.traceDone(steps.length))}</span>
        <span className="tool-toggle">{open ? "▾" : "▸"}</span>
      </button>
      {open && steps.length > 0 && <ol className="multi-steps small">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
      {open && trace?.text && (
        <div className="reasoning-text" {...follow}>
          <Markdown text={trace.text} streaming={live} compact />
        </div>
      )}
    </div>
  );
}

function TaskRow({ task, proposal }: { task: SubTask; proposal: boolean }) {
  const [open, setOpen] = useState(false);
  const long = (task.result?.length ?? 0) > 160 || (task.result?.split("\n").length ?? 0) > 2;
  return (
    <li className={`multi-task multi-task-${task.status}`}>
      <div className="multi-task-head">
        {!proposal && <Badge status={task.status} />}
        <strong className="multi-task-title">{task.title}</strong>
        <span className="spacer" />
        {task.startedAt && <Elapsed since={task.startedAt} until={task.endedAt ?? (task.status === "running" ? undefined : task.startedAt)} />}
      </div>
      {proposal && <p className="multi-instructions">{task.instructions}</p>}
      <div className="multi-area">
        {task.area.length
          ? task.area.map((a) => <span key={a} className="multi-chip mono">{a}</span>)
          : <span className="multi-chip multi-chip-muted">{t.multi.readOnly}</span>}
      </div>
      <TraceView activity={task.activity} trace={task.trace} live={task.status === "running"} />
      {task.error && <div className="multi-err small">{task.error}</div>}
      {task.result && (
        <div className={"multi-result" + (open ? "" : " multi-clamp")}>
          {open ? <Markdown text={task.result} compact /> : <span className="small">{plainText(task.result)}</span>}
        </div>
      )}
      {task.result && long && (
        <button className="link-btn small" onClick={() => setOpen(!open)}>{open ? t.multi.showLess : t.multi.showMore}</button>
      )}
    </li>
  );
}

/** Vista compatta di un'operazione con più agenti: richiesta, sotto-task con stato e risultato, revisore. */
export function MultiRunView({ run, controls }: { run: MultiRun; controls: MultiControls }) {
  const [showPrompt, setShowPrompt] = useState(false);

  if (run.status === "single") {
    return (
      <div className="multi-note small muted">
        <Icon name="agent" size={13} /> {t.multi.single[run.singleReason ?? "notParallel"]}
      </div>
    );
  }

  // Dopo un riavvio dell'app un'operazione rimasta a metà non prosegue più.
  const stale = !isFinal(run.status) && !controls.running;
  const done = run.tasks.filter((x) => x.status === "done").length;
  const s = t.multi.status;
  const label = stale
    ? s.interrupted
    : run.status === "running"
      ? s.running(done, run.tasks.length)
      : s[run.status as Exclude<MultiRun["status"], "running" | "single">];
  const proposal = run.status === "proposal" && !stale;
  const working = !isFinal(run.status) && !stale && !proposal;
  const tone = stale || run.status === "cancelled" ? "muted" : run.status === "error" ? "error" : run.status === "partial" ? "warn" : run.status === "done" ? "ok" : "active";

  return (
    <div className={`multi multi-tone-${tone}`}>
      <div className="multi-head">
        <Icon name="agents" size={15} />
        <strong>{t.multi.title}</strong>
        <span className="multi-status">
          {working && <span className="spinner" />} {label}
        </span>
        <span className="spacer" />
        <Elapsed since={run.startedAt} until={run.endedAt ?? (stale ? run.startedAt : undefined)} />
      </div>

      <button className={"multi-prompt" + (showPrompt ? " open" : "")} onClick={() => setShowPrompt(!showPrompt)} title={t.multi.prompt}>
        <span className="muted small">{t.multi.prompt}:</span> <span className="small">{controls.prompt}</span>
      </button>

      {run.status === "analyzing" && !stale && <TraceView activity={run.activity} trace={run.trace} live />}
      {run.error && <div className="multi-err small">{run.error}</div>}

      {proposal && <p className="small muted multi-hint">{t.multi.proposalHint(run.tasks.length)}</p>}

      {run.tasks.length > 0 && (
        <ul className="multi-tasks">
          {run.tasks.map((task) => <TaskRow key={task.id} task={task} proposal={proposal} />)}
        </ul>
      )}

      {proposal && run.contracts && (
        <details className="multi-contracts">
          <summary className="small">{t.multi.contracts}</summary>
          <Markdown text={run.contracts} compact />
        </details>
      )}

      {run.reviewer && (
        <div className={`multi-task multi-reviewer multi-task-${run.reviewer.status}`} title={t.multi.reviewerHint}>
          <div className="multi-task-head">
            <Badge status={stale && run.reviewer.status === "running" ? "cancelled" : run.reviewer.status} />
            <strong className="multi-task-title">{t.multi.reviewer}</strong>
            <span className="spacer" />
            {run.reviewer.startedAt && <Elapsed since={run.reviewer.startedAt} until={run.reviewer.endedAt ?? (stale ? run.reviewer.startedAt : undefined)} />}
          </div>
          {run.reviewer.activity && !stale && <div className="multi-activity small muted">{run.reviewer.activity}</div>}
        </div>
      )}

      {(proposal || working) && (
        <div className="multi-actions">
          {proposal && controls.onAccept && (
            <>
              <button className="btn btn-primary btn-small" onClick={controls.onAccept}>
                <Icon name="agents" size={14} /> {t.multi.accept}
              </button>
              <button className="btn btn-small" onClick={controls.onDecline}>
                <Icon name="agent" size={14} /> {t.multi.decline}
              </button>
            </>
          )}
          {working && (
            <button className="btn btn-small btn-danger-outline" onClick={controls.onCancel}>
              <Icon name="stop" size={13} /> {t.multi.cancelAll}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
