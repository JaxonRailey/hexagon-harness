import type { ChatLoop, GoalReview, Skill } from "../../types";
import { t, pick } from "../../i18n";
import { DEFAULT_LOOP_TURNS } from "../storage";
import { MAX_REVISIONS, reviewGoal } from "../goalReview";
import { accepted, extendPlan, planContext, taskEvidence } from "../loopPlan";
import { notesContext, recordNote } from "../loopNotes";
import { captureCheckpoint } from "../checkpoints";
import { promptBudget } from "../budget";
import { type LoopTools } from "../tools";
import { loopAllowed, type SendOptions, type Turn } from "./turn";

interface LoopContext {
  cyclic: Skill[];
  workspace?: string;
  contextWindow: number;
  useMemory: boolean;
  verify: boolean;
}

export function prepareLoop(o: SendOptions, turn: Turn, allowLoop: boolean, context: LoopContext) {
  const { cyclic, workspace, contextWindow, useMemory, verify } = context;
  const notebook = (plan: NonNullable<ChatLoop["plan"]>) =>
    useMemory ? notesContext(plan, Math.min(4800, Math.floor(contextWindow / 2))) : "";
  const loopRun = turn.chat.loop?.status === "running" ? turn.chat.loop : undefined;
  const loopSkill = loopRun && cyclic.find((s) => s.folder === loopRun.skill);
  const loopTools: LoopTools | undefined = allowLoop && loopAllowed(o) && (cyclic.length || loopRun) ? {
    planning: () => turn.chat.loop?.status === "running" && turn.chat.loop.planningAttempts !== undefined,
    notes: useMemory ? {
      record(args) {
        const loop = turn.chat.loop;
        if (loop?.status !== "running") throw new Error(pick("Nessun loop attivo.", "No active loop."));
        const updated = recordNote(loop, args);
        turn.set({ ...turn.chat, loop: updated });
        return t.prompt.noteSaved;
      },
      recall(task) {
        const loop = turn.chat.loop;
        if (loop?.status !== "running" || typeof task !== "number" || !Number.isInteger(task) || !loop.plan?.[task - 1]) {
          throw new Error(pick("Compito del loop attivo non trovato.", "Active loop task not found."));
        }
        const item = loop.plan[task - 1];
        return t.prompt.notesData + JSON.stringify({ task, title: item.title, dependsOn: item.dependsOn, notes: item.notes ?? {} });
      },
    } : undefined,
    start(name, goal, tasks) {
      const active = turn.chat.loop;
      if (active?.status === "running" && active.planningAttempts !== undefined) {
        const plan = extendPlan(tasks);
        const skill = name ? cyclic.find(s => s.folder === name || s.name === name) : undefined;
        if (name && !skill) throw new Error(t.loop.skillMissing);
        turn.set({ ...turn.chat, loop: { ...active, planningAttempts: undefined, plan, skill: skill?.folder ?? "" } });
        return [planContext(plan), skill?.body].filter(Boolean).join("\n");
      }
      if (!goal.trim()) throw new Error(pick("Specifica l'obiettivo del loop.", "Provide a loop goal."));
      if (turn.chat.loop?.status === "running") return pick("Un loop è già attivo in questa chat.", "A loop is already active in this chat.");
      const skill = cyclic.find((s) => s.name === name || s.folder === name);
      if (!skill) throw new Error(pick(`Skill ciclica non trovata: ${name}. Disponibili: ${cyclic.map((s) => s.name).join(", ")}`, `Cyclic skill not found: ${name}. Available: ${cyclic.map((s) => s.name).join(", ")}`));
      const limit = o.config.maxLoopTurns ?? DEFAULT_LOOP_TURNS;
      const plan = extendPlan(tasks);
      o.meter?.start(promptBudget(turn.user.content));
      turn.set({ ...turn.chat, loop: { plan, startId: turn.user.id, skill: skill.folder, goal: goal.trim(), turns: 1, limit, status: "running" } });
      return planContext(plan);
    },
    extend(tasks) {
      const loop = turn.chat.loop;
      if (loop?.status !== "running") throw new Error(pick("Nessun loop attivo.", "No active loop."));
      const plan = extendPlan(tasks, loop.plan);
      turn.set({ ...turn.chat, loop: { ...loop, plan } });
      return planContext(plan);
    },
    async submit(summary, outcome, opts, rawEvidence, taskNumber) {
      const loop = turn.chat.loop;
      if (loop?.status !== "running") throw new Error(pick("Nessun loop attivo.", "No active loop."));
      const intermediate = taskNumber !== undefined;
      if (!intermediate && !summary.trim()) throw new Error(pick("Specifica l'esito del loop.", "Provide a loop summary."));
      const index = loop.plan?.findIndex(task => !accepted(task)) ?? -1;
      const current = loop.plan?.[index];
      if (intermediate && !current) throw new Error(t.prompt.planExtend);
      if (current && loop.plan && outcome === "completed") {
        const last = index === loop.plan.length - 1;
        if (intermediate ? taskNumber !== index + 1 || last : !last) throw new Error(planContext(loop.plan));
      }
      const evidence = current && outcome === "completed" ? taskEvidence(current, rawEvidence) : undefined;
      if (intermediate) summary = evidence!.join("\n");
      const check = outcome === "completed" && verify;
      if (check) opts.onProgress?.(t.loop.checking);
      const { review, usage } = check
        ? await reviewGoal({ chat: turn.chat, provider: o.provider, model: o.model, signal: o.signal, meter: o.meter,
            workspace, contextWindow, summary, intermediate, evidence })
        : { review: { outcome: outcome === "completed" ? "unchecked" as const : outcome, detail: summary.trim() }, usage: undefined };
      // Se la pausa arriva durante la verifica, conserviamo il verdetto già ottenuto.
      if (o.signal.aborted && (!check || review.outcome === "unavailable")) throw new DOMException(t.prompt.aborted, "AbortError");
      const { advance, updated } = applyReview(loop, index, evidence, review, intermediate);
      const { plan, status } = updated;
      const text = advance ? [planContext(plan!), notebook(plan!)].filter(Boolean).join("\n") : `${t.loop.verdict[review.outcome]} — ${review.detail}`;
      const completed = current && (review.outcome === "verified" || review.outcome === "unchecked");
      const next = completed && workspace
        ? await captureCheckpoint(turn.chat.id, updated, workspace, index + 1)
        : updated;
      turn.set({ ...turn.chat, loop: next });
      return { text, goalReview: advance ? undefined : review, reviewUsage: usage, finalPlan: status === "done" ? plan : undefined };
    },
  } : undefined;

  // Le istruzioni della skill stanno nel system prompt: restano anche dopo una compattazione.
  return { loopTools, notebook, loopRun, loopSkill };
}

/** Transizione del piano dopo la verifica, senza chiamate al provider o aggiornamenti della chat. */
function applyReview(loop: ChatLoop, index: number, evidence: string[] | undefined, review: GoalReview, intermediate: boolean) {
  const advance = intermediate && (review.outcome === "verified" || review.outcome === "unchecked");
  const revisions = advance ? 0 : (loop.revisions ?? 0) + (review.outcome === "revise" ? 1 : 0);
  const pause = review.outcome === "unavailable" || (review.outcome === "revise" && revisions >= MAX_REVISIONS);
  const plan = loop.plan?.map((task, i) => i === index ? { ...task, evidence, review } : task);
  const status = pause ? "paused" : advance || review.outcome === "revise" ? "running" : "done";
  const updated: ChatLoop = {
    ...loop,
    plan,
    review: advance ? undefined : review,
    revisions,
    status,
    reason: pause ? "error" : undefined,
    error: pause ? (review.outcome === "revise" ? t.loop.revisionLimit : t.loop.unavailableReview) : undefined,
  };
  return { advance, updated };
}
