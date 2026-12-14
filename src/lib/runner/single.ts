import { t } from "../../i18n";
import { runTurn } from "../agent";
import { searchDocs } from "../knowledge";
import { planContext } from "../loopPlan";
import { recordObservation } from "../loopNotes";
import { observeTool } from "../loopStall";
import type { SendOptions, Turn } from "./turn";
import type { Context } from "./context";
import { saveLoop, stopLoop } from "./session";
import { backend } from "../backend";

/** Turno normale con un solo agente sulla conversazione intera. */
export async function singleTurn(o: SendOptions, turn: Turn, ctx: Context) {
  const sources = searchDocs(ctx.docs, turn.user.loop ? turn.chat.loop!.goal : o.text);
  const toolbox = ctx.toolbox();
  let retained = turn.chat.loop?.checkpoints;
  const messages = await runTurn({
    ...ctx.request,
    responseFormat: ctx.responseFormat,
    system: ctx.system(),
    history: turn.chat.messages,
    toolbox,
    verify: ctx.verifier(toolbox),
    meter: o.meter,
    planContext: turn.user.loop && turn.chat.loop ? [
      turn.chat.loop.restoredTask !== undefined && t.prompt.restoredTask(turn.chat.loop.restoredTask),
      turn.chat.loop.plan && planContext(turn.chat.loop.plan),
      turn.chat.loop.plan && ctx.notebook(turn.chat.loop.plan),
      turn.chat.loop.watch?.warning && t.prompt.stallStrategy[turn.chat.loop.watch.warning],
    ].filter(Boolean).join("\n") : undefined,
    observeTool(event) {
      const loop = turn.chat.loop;
      if (loop?.status !== "running") return;
      const observed = ctx.useMemory ? recordObservation(loop, event) : loop;
      const persist = observed !== loop;
      if (o.signal.aborted) {
        turn.chat = { ...turn.chat, loop: observed };
        return;
      }
      const { watch, warn, pause } = observeTool(loop.watch, event, turn.chat.changes?.at(-1));
      turn.chat = { ...turn.chat, loop: { ...observed, watch } };
      if (pause) turn.chat = stopLoop(o, turn.chat, "stalled", t.loop.stall[pause]);
      const cause = pause ?? warn;
      return { note: cause && t.prompt.stallStrategy[cause], pause: !!pause, persist };
    },
    loopPaused: () => turn.chat.loop?.status === "paused",
    sources,
    summary: turn.chat.summary,
    signal: o.signal,
    async onLoopChange() {
      try {
        await saveLoop(o, turn.chat);
        const next = turn.chat.loop?.checkpoints;
        if (retained && retained !== next) {
          for (const point of retained) {
            if (!next?.some(p => p.id === point.id)) await (await backend()).snapshotDelete(turn.chat.id, point.id).catch(() => {});
          }
        }
        retained = next;
      } catch (e) {
        // Un errore locale non deve avviare i tentativi automatici del provider.
        if (turn.chat.loop?.status === "running") {
          turn.chat = stopLoop(o, turn.chat, "error", e instanceof Error ? e.message : String(e));
        }
        throw e;
      }
    },
    onUpdate(messages) {
      turn.set({ ...turn.chat, messages, updatedAt: Date.now() });
    },
  });
  turn.chat = { ...turn.chat, messages, updatedAt: Date.now() };
}
