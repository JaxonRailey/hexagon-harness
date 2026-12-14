import type { Chat, ChatMessage } from "../../types";
import { t } from "../../i18n";
import { AUTO_COMPACT_AT, compactBoundary, compactChat, contextFill, DEFAULT_CONTEXT_WINDOW } from "../context";
import { DEFAULT_LOOP_TURNS } from "../storage";
import { observeReply } from "../loopStall";
import { startTurn, loopAllowed, type SendOptions, type Turn } from "./turn";
import { promptBudget } from "../budget";
import { dropSnapshots } from "../rewind";
import { prepare } from "./context";
import { singleTurn } from "./single";
import { budgetSession, saveLoop, stopLoop } from "./session";

/** Attese prima di ritentare un giro fallito per un errore temporaneo (secondi). */
export const LOOP_RETRY_DELAYS = [30, 60, 120, 300, 600];

/** In modalità Loop il primo invio avvia già la sessione, anche senza skill. */
export async function beginLoop(o: SendOptions, turn: Turn) {
  const previous = turn.chat;
  o.meter!.start(promptBudget(turn.user.content));
  turn.set({ ...previous, loop: {
    status: "running", planningAttempts: 0, skill: "",
    startId: turn.user.id, goal: turn.user.content.trim() || t.loop.attachmentGoal,
    turns: 1, limit: o.config.maxLoopTurns ?? DEFAULT_LOOP_TURNS,
  } });
  await saveLoop(o, turn.chat);
  if (previous.loop?.checkpoints?.length) await dropSnapshots(previous, turn.chat);
}

/** Attesa interrompibile; alla fine si controlla `signal`. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Riassume i messaggi vecchi quando il contesto è quasi pieno; se non riesce, il giro parte comunque. */
async function compactLoop(o: SendOptions, chat: Chat): Promise<Chat> {
  const fill = contextFill(chat, o.contextWindow ?? o.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW);
  if (!fill || fill.ratio < AUTO_COMPACT_AT || compactBoundary(chat.messages) < 0) return chat;
  return compactChat(chat, o.provider, o.model, o.signal, o.meter).catch(() => chat);
}

/** Un errore interrompe la serie di risposte ripetute. I giri con strumenti sono già osservati in singleTurn. */
function trackReply(o: SendOptions, chat: Chat, reply: ChatMessage, failed: boolean): Chat {
  const loop = chat.loop!;
  if (failed) return { ...chat, loop: { ...loop, watch: { ...loop.watch, text: undefined } } };
  const lastUser = chat.messages.findLastIndex(m => m.role === "user");
  if (!chat.messages[lastUser]?.loop || chat.messages.slice(lastUser).some(m => m.toolCalls?.length)) return chat;

  const tokens = (reply.usage?.input ?? 0) + (reply.usage?.output ?? 0);
  const { watch, pause } = observeReply(loop.watch, reply.content, tokens);
  const updated = { ...chat, loop: { ...loop, watch } };
  return pause ? stopLoop(o, updated, "stalled", t.loop.stall[pause]) : updated;
}

function checkStop(o: SendOptions, chat: Chat): Chat | undefined {
  if (o.signal.aborted && !o.meter?.stopped) return stopLoop(o, chat, "user");
  const exhausted = o.meter?.stopped ?? o.meter?.exhausted();
  if (exhausted) return stopLoop(o, chat, "budget", t.budget.stop[exhausted]);
}

/** Un tentativo dopo un errore temporaneo riusa il numero del giro. */
async function nextRound(o: SendOptions, chat: Chat, retry: boolean): Promise<Chat> {
  const loop = chat.loop!;
  const turns = loop.turns + (retry ? 0 : 1);
  const turn = startTurn({
    ...o,
    chat: { ...chat, loop: { ...loop, turns } },
    text: t.loop.next(turns),
    attachments: undefined,
    images: undefined,
  }, turns);
  const ctx = await prepare(o, turn, true);
  if (o.signal.aborted) return stopLoop(o, chat, "user");
  if (!ctx.loopReady) return stopLoop(o, chat, "error", t.loop.skillMissing);
  await singleTurn(o, turn, ctx);
  return turn.chat;
}

/** Alla ripresa l'ultimo giro è già stato valutato. Salva sempre prima di avviare un altro giro. */
export async function driveLoop(o: SendOptions, start: Chat, resumed = false): Promise<Chat> {
  if (start.loop?.status !== "running") return start;
  let chat = start;
  let failures = 0;
  let judge = !resumed;
  while (chat.loop?.status === "running") {
    const stopped = checkStop(o, chat);
    if (stopped) {
      chat = stopped;
      break;
    }
    if (!loopAllowed(o)) {
      chat = stopLoop(o, chat, "error", t.loop.unavailable);
      break;
    }
    const { turns, limit } = chat.loop;
    const reply = judge ? chat.messages.findLast(m => m.role === "assistant") : undefined;
    judge = true;
    const failed = !!reply?.error && reply.errorKind !== "limit";
    if (reply) chat = trackReply(o, chat, reply, failed);
    if (chat.loop?.status !== "running") break;
    if (reply && !failed && chat.loop.planningAttempts !== undefined) {
      const attempts = chat.loop.planningAttempts + 1;
      chat = { ...chat, loop: { ...chat.loop, planningAttempts: attempts } };
      if (attempts >= 3) {
        chat = stopLoop(o, chat, "error", t.loop.noPlan);
        break;
      }
    }

    try {
      await saveLoop(o, chat);
      if (o.signal.aborted) {
        chat = stopLoop(o, chat, "user");
        break;
      }
      if (failed) {
        if (reply.errorKind !== "retry" || failures >= LOOP_RETRY_DELAYS.length) {
          chat = stopLoop(o, chat, "error", reply.error);
          break;
        }
        const seconds = LOOP_RETRY_DELAYS[failures++];
        o.onPhase?.(t.loop.retrying(seconds));
        await pause(seconds * 1000, o.signal);
        if (o.signal.aborted) continue;
      } else {
        failures = 0;
        if (turns >= limit) {
          chat = stopLoop(o, chat, "limit");
          break;
        }
      }
      chat = await compactLoop(o, chat);
      chat = checkStop(o, chat) ?? await nextRound(o, chat, failed);
    } catch (e) {
      chat = stopLoop(o, chat, "error", e instanceof Error ? e.message : String(e));
      break;
    }
  }
  await saveLoop(o, chat);
  return chat;
}

/** Fa ripartire un loop: Riprendi dell'utente o ripresa all'avvio. Raggiunto il limite, concede altri giri. */
export function resumeLoop(o: Omit<SendOptions, "text">): Promise<Chat> {
  const loop = o.chat.loop!;
  if (loop.status === "done") return Promise.resolve(o.chat);
  const limit = loopAllowed(o) && loop.status === "paused" && loop.turns >= loop.limit
    ? loop.turns + (o.config.maxLoopTurns ?? DEFAULT_LOOP_TURNS) : loop.limit;
  const chat: Chat = { ...o.chat, loop: { ...loop, limit, watch: loop.status === "paused" ? undefined : loop.watch,
    planningAttempts: loop.status === "paused" && loop.planningAttempts !== undefined ? 0 : loop.planningAttempts,
    revisions: loop.status === "paused" ? 0 : loop.revisions, status: "running", reason: undefined, error: undefined } };
  return budgetSession({ ...o, chat, text: "" }, true, options => {
    options.onUpdate(chat);
    return driveLoop(options, chat, true);
  });
}
