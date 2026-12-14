import type { Chat, ChatLoop, LoopCheckpoint } from "../types";
import { backend, type CheckpointDifference } from "./backend";
import { newId } from "./storage";
import { accepted } from "./loopPlan";

export async function captureCheckpoint(chat: string, loop: ChatLoop, root: string, task: number): Promise<ChatLoop> {
  const b = await backend();
  if (!b.desktop) return loop;
  const id = newId();
  try {
    const { complete, bytes, files, skipped } = await b.snapshotCreate(root, chat, id);
    if (!complete) return { ...loop, checkpointIssue: "large" };
    const point = { id, root, task, at: Date.now(), bytes, files, skipped };
    const checkpoints = [...(loop.checkpoints ?? []).filter(p => p.task < task), point].slice(-10);
    return { ...loop, checkpoints };
  } catch {
    await b.snapshotDelete?.(chat, id).catch(() => {});
    return { ...loop, checkpointIssue: "failed" };
  }
}

/** L'ultimo piano resta nella cronologia. Riprendendo, si usano solo prove successive al ripristino. */
export function restoredChat(chat: Chat, point: LoopCheckpoint, selected: CheckpointDifference[], partial: boolean): Chat {
  const loop = chat.loop!;
  const paths = new Set(selected.map(f => f.path));
  const through = partial ? 0 : Math.min(point.task, loop.plan!.filter(accepted).length);
  const plan = loop.plan!.map((task, index) => index < through ? task :
    { title: task.title, criteria: task.criteria, dependsOn: task.dependsOn });
  const done = through === plan.length;
  return {
    ...chat, updatedAt: Date.now(),
    changes: chat.changes?.filter(c => c.root !== point.root || !paths.has(c.path)),
    snapshots: chat.snapshots?.filter(s => s.root !== point.root || s.at < point.at),
    loop: {
      ...loop, plan, status: done ? "done" : "paused", reason: undefined, error: undefined,
      restoredTask: point.task, restoredAfter: chat.messages.at(-1)?.id,
      review: done ? plan.at(-1)?.review : undefined, watch: undefined, revisions: 0,
      checkpoints: loop.checkpoints?.filter(c => c.task <= point.task),
      checkpointIssue: undefined,
    },
  };
}
