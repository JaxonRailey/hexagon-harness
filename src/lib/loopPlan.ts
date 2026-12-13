import type { LoopTask } from "../types";
import { pick, t } from "../i18n";

const TITLE = 160;
const CRITERION = 300;
const PROOF = 600;
const MAX_TASKS = 20;
const MAX_CRITERIA = 6;

const line = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
export const tasksSchema = {
  type: "array", minItems: 1, maxItems: MAX_TASKS,
  items: {
    type: "object", required: ["title", "criteria"], additionalProperties: false,
    properties: {
      title: line(TITLE),
      dependsOn: { type: "array", items: { type: "integer", minimum: 1 }, uniqueItems: true, maxItems: MAX_TASKS },
      criteria: { type: "array", minItems: 1, maxItems: MAX_CRITERIA, items: line(CRITERION) },
    },
  },
};
export const evidenceSchema = { type: "array", minItems: 1, maxItems: MAX_CRITERIA, items: line(PROOF) };

function clean(value: unknown, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new Error(pick(`Testo obbligatorio, massimo ${limit} caratteri.`, `Text required, at most ${limit} characters.`));
  }
  return value.trim();
}

function unique(items: string[]) {
  const keys = items.map(s => s.toLowerCase().replace(/\s+/g, " "));
  if (new Set(keys).size !== items.length) throw new Error(pick("Elimina titoli o criteri duplicati.", "Remove duplicate titles or criteria."));
}

// Non copiare dal modello stati, prove o verdetti già compilati.
export function extendPlan(raw: unknown, existing: LoopTask[] = []): LoopTask[] {
  if (!Array.isArray(raw) || !raw.length || existing.length + raw.length > MAX_TASKS) {
    throw new Error(pick("Fornisci tasks con almeno un compito e al massimo 20 in totale.", "Provide tasks with at least one task and at most 20 in total."));
  }
  const plan = [...existing];
  for (const item of raw) {
    const title = clean(item?.title, TITLE);
    if (!Array.isArray(item.criteria) || !item.criteria.length || item.criteria.length > MAX_CRITERIA) {
      throw new Error(pick("Servono da 1 a 6 criteri di accettazione per compito.", "Each task needs 1 to 6 acceptance criteria."));
    }
    const criteria = item.criteria.map((s: unknown) => clean(s, CRITERION));
    unique(criteria);
    const deps: unknown = item.dependsOn;
    if (deps !== undefined && (!Array.isArray(deps) || new Set(deps).size !== deps.length ||
        deps.some(n => !Number.isInteger(n) || n < 1 || n > plan.length))) {
      throw new Error(pick("dependsOn accetta solo numeri distinti di compiti precedenti.", "dependsOn accepts only distinct numbers of earlier tasks."));
    }
    plan.push({ title, criteria, ...(deps?.length ? { dependsOn: [...deps] } : {}) });
  }
  unique(plan.map(task => task.title));
  return plan;
}

export function taskEvidence(task: LoopTask, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length !== task.criteria.length) {
    throw new Error(pick("Fornisci in evidence una prova per ciascun criterio, nello stesso ordine.", "Provide one entry in evidence per criterion, in order."));
  }
  return raw.map(value => clean(value, PROOF));
}

export function accepted(task: LoopTask) {
  return task.review?.outcome === "verified" || task.review?.outcome === "unchecked";
}

export function planContext(plan: LoopTask[]) {
  const index = plan.findIndex(task => !accepted(task));
  const task = plan[index];
  if (!task) return "";
  return t.prompt.planState + JSON.stringify({
    tasks: plan.map(task => task.title), current: index + 1, criteria: task.criteria, dependsOn: task.dependsOn,
    feedback: task.review?.detail, submit: index === plan.length - 1 ? "loop_finish" : "loop_task",
  });
}
