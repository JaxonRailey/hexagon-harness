import { memo, useState } from "react";
import { t } from "../i18n";
import { accepted } from "../lib/loopPlan";
import type { LoopNotes, LoopTask } from "../types";
import { Markdown } from "./Markdown";

function TaskNotes({ notes, done }: { notes: LoopNotes; done: boolean }) {
  const [open, setOpen] = useState(false);
  const labels = t.loop.notes;
  return <details className="task-notes" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{labels.title}</summary>
    {open && <>
      {!done && notes.next && <div><strong>{labels.next}</strong><Markdown text={notes.next} compact /></div>}
      {notes.issues?.map(issue => <div key={issue.problem}>
        <strong className={issue.solution ? "" : "warn-text"}>{issue.solution ? labels.resolved : labels.open}</strong>
        <Markdown text={issue.problem} compact />
        {issue.solution && <Markdown text={issue.solution} compact />}
      </div>)}
      {notes.decisions?.map(item => <div key={item.choice}>
        <strong>{labels.decision}</strong>
        <Markdown text={item.choice} compact />
        <Markdown text={item.reason} compact />
      </div>)}
      {notes.attempts?.map((item, i) => <div key={i}>
        <strong>{item.failed ? labels.failure : labels.attempt}</strong>
        <Markdown text={item.approach} compact />
        <Markdown text={item.result} compact />
      </div>)}
      {(["files", "written"] as const).map(key => notes[key]?.length ? <div key={key}>
        <strong>{labels[key]}</strong>
        {notes[key].map(path => <Markdown key={path} text={path} compact />)}
      </div> : null)}
      {notes.checks?.length && <div>
        <strong>{labels.checks}</strong>
        {notes.checks.map((check, i) => <div key={i}>{labels.round(check.round)} · {labels[check.status]}</div>)}
      </div>}
    </>}
  </details>;
}

export const LoopPlan = memo(function LoopPlan({ tasks }: { tasks: LoopTask[] }) {
  const [open, setOpen] = useState(false);
  const done = tasks.filter(accepted).length;
  const label = t.loop.progress(done, tasks.length);
  return (
    <details className="loop-plan" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{label} <progress aria-label={label} max={tasks.length} value={done} /></summary>
      {open && <ol>
        {tasks.map((task, index) => {
          const outcome = task.review?.outcome;
          const status = outcome === "verified" ? t.loop.accepted : outcome ? t.loop.verdict[outcome]
            : index === done ? t.loop.current : t.loop.pending;
          return (
            <li key={index}>
              <strong>{status}</strong>
              <Markdown text={task.title} compact />
              {task.dependsOn && <p className="small muted">{t.loop.notes.dependencies} {task.dependsOn.join(", ")}</p>}
              {task.notes && <TaskNotes notes={task.notes} done={accepted(task)} />}
              <div className="muted">{t.loop.criteria}</div>
              <ul>
                {task.criteria.map((criterion, i) => (
                  <li key={i}>
                    <Markdown text={criterion} compact />
                    {task.evidence?.[i] && <div className="muted">
                      {t.loop.proof}
                      <Markdown text={task.evidence[i]} compact />
                    </div>}
                    {task.review?.findings?.[i] && <div>
                      <strong>{t.loop.accepted}</strong>
                      <Markdown text={task.review.findings[i]} compact />
                    </div>}
                  </li>
                ))}
              </ul>
              {task.review && outcome !== "unchecked" && <Markdown text={task.review.detail} compact />}
            </li>
          );
        })}
      </ol>}
    </details>
  );
});
