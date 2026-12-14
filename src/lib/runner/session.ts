import type { Chat, ChatLoop } from "../../types";
import { t } from "../../i18n";
import { saveChat } from "../storage";
import { BudgetMeter } from "../budgetMeter";
import type { SendOptions } from "./turn";

/** In Loop si conta anche la pianificazione. In Build si parte dalla chiamata a loop_start. */
export async function budgetSession(o: SendOptions, resume: boolean, run: (options: SendOptions) => Promise<Chat>) {
  let latest = o.chat;
  const snapshot = (chat: Chat): Chat => {
    const budget = meter.snapshot();
    return budget && chat.loop ? { ...chat, loop: { ...chat.loop, budget } } : chat;
  };
  const meter = new BudgetMeter(o.chat.id, o.signal, o.config.loopBudget, async persist => {
    const chat = snapshot(latest);
    o.onUpdate(chat);
    if (persist) await saveLoop(o, chat);
  });
  if (resume) meter.start(o.chat.loop?.budget?.limits ?? {}, o.chat.loop?.budget);
  const options: SendOptions = {
    ...o, meter, signal: meter.signal,
    async confirm(req) {
      if (meter.signal.aborted) return false;
      const approved = await o.confirm(req, meter.signal);
      return approved && !meter.signal.aborted;
    },
    onUpdate(chat) {
      latest = chat;
      o.onUpdate(snapshot(chat));
    },
    save(chat) {
      latest = chat;
      return saveLoop(o, snapshot(chat));
    },
  };
  try {
    const final = snapshot(await run(options));
    if (meter.finishing && final.loop && final.loop.status !== "done") {
      const ended: Chat = { ...final, loop: { ...final.loop, status: "done", reason: "user", review: undefined } };
      o.onUpdate(ended);
      await saveLoop(o, ended);
      return ended;
    }
    if (meter.stopped && final.loop && final.loop.status !== "done" && final.loop.reason !== "budget") {
      const paused = stopLoop(o, final, "budget", t.budget.stop[meter.stopped]);
      await saveLoop(o, paused);
      return paused;
    }
    return final;
  } finally {
    meter.close();
  }
}

export function saveLoop(o: SendOptions, chat: Chat): Promise<void> {
  return (o.save ?? saveChat)(chat);
}

export function stopLoop(o: SendOptions, chat: Chat, reason: NonNullable<ChatLoop["reason"]>, error?: string): Chat {
  const stopped: Chat = { ...chat, loop: { ...chat.loop!, status: "paused", reason, error } };
  o.onUpdate(stopped);
  return stopped;
}
