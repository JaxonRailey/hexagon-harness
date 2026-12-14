import type { Chat, GoalReview, ProviderConfig, TokenUsage } from "../types";
import { t } from "../i18n";
import { estimateRequest, estimateTokens, withAttachments } from "./agent";
import { loadImages } from "./images";
import { accepted } from "./loopPlan";
import type { ApiMessage, ProviderUsage } from "./llm";
import { budgetStream, type BudgetMeter } from "./budgetMeter";
import { detectChecks, isCheck, Unverified } from "./verify";

export const MAX_REVISIONS = 3;

interface ReviewOptions {
  meter?: BudgetMeter;
  chat: Chat;
  summary: string;
  intermediate: boolean;
  evidence?: string[];
  provider: ProviderConfig;
  model: string;
  signal: AbortSignal;
  workspace?: string;
  contextWindow: number;
}

function excerpt(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit / 2) + " […] " + text.slice(-limit / 2);
}

// Legge la cronologia originale anche dopo la compattazione. Gli id delle chiamate
// possono ripetersi fra risposte diverse, quindi si associano in ordine temporale.
function evidence(chat: Chat, budget: number) {
  const loop = chat.loop!;
  const start = chat.messages.findIndex(m => m.id === loop.startId);
  const fallback = chat.messages.findLastIndex(m => m.role === "user" && !m.loop);
  const originalIndex = start >= 0 ? start : fallback;
  const restored = chat.messages.findIndex(m => m.id === loop.restoredAfter);
  const history = chat.messages.slice(Math.max(0, originalIndex, restored + 1));
  const pending = new Unverified();
  const failures = new Set<string>();
  const calls = new Map<string, string>();
  const records: { tool?: string; args: string; status?: string; error: boolean; result: string }[] = [];
  let denied = false;
  for (const m of history) {
    for (const call of m.toolCalls ?? []) calls.set(call.id, call.arguments);
    if (m.role !== "tool" || m.running || m.toolName?.startsWith("loop_")) continue;
    const args = calls.get(m.toolCallId ?? "") ?? "";
    if (m.writtenPath) pending.wrote(m.writtenPath);
    if (m.toolName === "run_command") {
      let command: unknown;
      try { command = JSON.parse(args)?.command; } catch { /* parametri non validi */ }
      if (typeof command === "string" && isCheck(command)) {
        const key = command.trim();
        if (m.commandStatus === "passed") {
          failures.delete(key);
          pending.ran(command);
        } else if (m.commandStatus === "denied") denied = true;
        else if (m.commandStatus === "failed" || m.error) failures.add(key);
      }
    }
    records.push({ tool: m.toolName, args: excerpt(args, 1200), status: m.commandStatus,
      error: !!m.error, result: excerpt(m.content, 1800) });
  }
  const recent: typeof records = [];
  for (const record of records.reverse()) {
    budget -= JSON.stringify(record).length;
    if (budget < 0) break;
    recent.unshift(record);
  }
  const original = chat.messages[originalIndex];
  const screenshots = history.filter(m => m.toolName === "inspect_page").flatMap(m => m.images ?? []).slice(-2);
  return { request: original ? withAttachments(original) : "", images: [...(original?.images ?? []), ...screenshots],
    recent, omitted: records.length - recent.length, pending: pending.pending, failures, denied };
}

export function parseReview(raw: string, count = 0): GoalReview | undefined {
  try {
    const value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));
    if (!["verified", "revise", "blocked"].includes(value?.outcome) ||
        typeof value.detail !== "string" || !value.detail.trim()) return;
    const review: GoalReview = { outcome: value.outcome, detail: value.detail.trim().slice(0, 3000) };
    if (count && review.outcome === "verified") {
      const findings: unknown[] = value.findings;
      if (!Array.isArray(findings) || findings.length !== count ||
          findings.some(item => typeof item !== "string" || !item.trim())) return;
      review.findings = findings.map(item => String(item).trim().slice(0, 600));
    }
    return review;
  } catch { return; }
}

export async function reviewGoal(o: ReviewOptions): Promise<{ review: GoalReview; usage?: TokenUsage }> {
  const { request, images, recent, omitted, pending, failures, denied } = evidence(o.chat, Math.min(24000, o.contextWindow));
  const unavailable: GoalReview = { outcome: "unavailable", detail: t.loop.unavailableReview };
  if (denied) return { review: { outcome: "blocked", detail: t.loop.denied } };
  if (failures.size) return { review: { outcome: "revise", detail: t.loop.failedCheck([...failures].map(c => excerpt(c, 150)).slice(0, 5).join(", ")) } };
  if (pending && o.workspace) {
    const checks = await detectChecks(o.workspace);
    if (checks.length) return { review: { outcome: "revise", detail: t.loop.missingCheck(checks.join(", ")) } };
  }
  const plan = o.chat.loop!.plan;
  const current = plan?.find(task => !accepted(task));
  const messages: ApiMessage[] = [
    { role: "system", content: o.intermediate ? t.prompt.taskReview : t.prompt.goalReview },
    { role: "user", content: JSON.stringify({ request, goal: o.chat.loop!.goal, proposal: o.summary,
      current: current && { title: current.title, criteria: current.criteria, evidence: o.evidence },
      previous: o.intermediate ? undefined : plan?.filter(accepted).map(({ title, criteria, evidence, review }) =>
        ({ title, criteria, evidence, verdict: review?.outcome })),
      uncheckedCode: pending, omitted, observations: recent }) },
  ];
  if (images.length) {
    const urls = await loadImages(images);
    if (images.some(image => !urls.has(image.file))) return { review: unavailable };
    for (const image of images) {
      messages.push({ role: "user", content: [
        { type: "text", text: JSON.stringify({ image: image.name }) },
        { type: "image_url", image_url: { url: urls.get(image.file)! } },
      ] });
    }
  }
  const input = estimateRequest(messages);
  if (o.signal.aborted || input > o.contextWindow * 0.85) return { review: unavailable };
  let raw = "";
  let reported: ProviderUsage | undefined;
  let invalid = false;
  try {
    for await (const delta of budgetStream(o.provider, { model: o.model, messages }, o.signal, o.meter)) {
      if (delta.toolCalls?.length || delta.finishReason === "length" || delta.finishReason === "content_filter") invalid = true;
      if (delta.usage) reported = delta.usage;
      raw += delta.content ?? "";
      if (raw.length > 12000) { invalid = true; break; }
    }
  } catch {
    invalid = true;
  }
  const usage = reported ?? { input, output: estimateTokens(raw), estimated: true };
  return { review: (!invalid && parseReview(raw, current?.criteria.length)) || unavailable, usage };
}
