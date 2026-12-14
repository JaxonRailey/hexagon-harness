import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, Chat, ChatLoop, Skill } from "../types";

const exits: number[] = [];
const files = new Map<string, string>();
const snapshotCreate = vi.fn(async () => ({ complete: true, files: 1, bytes: 42, skipped: 0 }));
const snapshotDelete = vi.fn(async () => {});
let duringCommand: ((signal: AbortSignal) => Promise<void>) | undefined;
let duringWrite: (() => Promise<void>) | undefined;
vi.mock("./commands", async orig => ({
  ...(await orig<typeof import("./commands")>()),
  runCommand: async (_root: string, _command: string, _timeout: number, opts: { signal: AbortSignal }) => {
    await duringCommand?.(opts.signal);
    return { code: exits.shift() ?? 0, output: "test output", timedOut: false, aborted: opts.signal.aborted };
  },
}));
vi.mock("./backend", () => ({
  backend: async () => ({ desktop: true, findAgentsMd: async () => [],
    snapshotCreate, snapshotDelete,
    readBytes: async () => new Uint8Array([1, 2, 3]),
    read: async (_root: string, path: string) => path === "package.json" ? '{"scripts":{"test":"vitest run"}}' : files.get(path) ?? null,
    write: async (_root: string, path: string, content: string) => { await duringWrite?.(); files.set(path, content); }, list: async () => [] }),
}));

// Modello finto: ogni passaggio esegue il prossimo elemento del copione.
type Action = { tool: string; args: Record<string, unknown> };
type Step = Action | { batch: Action[] } | { text: string; tokens?: number } | { fail: Error };
const steps: Step[] = [];
const systems: string[] = [];
const toolNames: string[][] = [];
const reviews: (string | Error)[] = [];
const requests: string[] = [];
const visual: string[] = [];
const prompts: string[] = [];
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat(_p: unknown, body: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }) {
    if (body.messages[0].content === t.prompt.goalReview || body.messages[0].content === t.prompt.taskReview) {
      expect(body.tools).toBeUndefined();
      requests.push(String(body.messages[1].content));
      visual.push(JSON.stringify(body.messages.slice(2)));
      const criteria: string[] = JSON.parse(requests.at(-1)!).current?.criteria ?? [];
      const response = reviews.shift() ?? JSON.stringify({ outcome: "verified", detail: "Riscontro", findings: criteria.map(c => "Verificato: " + c) });
      if (response instanceof Error) throw response;
      return void (yield { content: response, usage: { input: 800, output: 100 } });
    }
    systems.push(String(body.messages[0].content));
    prompts.push(JSON.stringify(body.messages));
    toolNames.push((body.tools ?? []).map((t) => t.function.name));
    const step = steps.shift() ?? { text: "Lavoro." };
    if ("fail" in step) throw step.fail;
    if ("text" in step) return void (yield { content: step.text, usage: step.tokens ? { input: step.tokens, output: 0 } : undefined });
    if ("batch" in step) return void (yield { toolCalls: step.batch.map((a, index) => ({
      index, id: `c${systems.length}-${index}`, name: a.tool, arguments: JSON.stringify(a.args),
    })) });
    yield { toolCalls: [{ index: 0, id: `c${systems.length}`, name: step.tool, arguments: JSON.stringify(step.args) }] };
  },
}));

const { t } = await import("../i18n");
const { loopPausing, finishAfterOperation } = await import("./budgetMeter");
const { restoredChat } = await import("./checkpoints");
const { commandControl } = await import("./commands");
const { ProviderError } = await import("./llm");
const { LOOP_RETRY_DELAYS, resumeLoop, sendMessage, sendMultiMessage } = await import("./runner");
const { parseSkill } = await import("./skills");
const { parseMcpServers, validateConfig } = await import("./storage");

const skill: Skill = { name: "tdd", description: "", body: "ISTRUZIONI-DELLA-SKILL", folder: "tdd", loop: true };
const provider = { id: "p", name: "p", baseUrl: "http://x", apiKey: "" };
const config: AppConfig = { providers: [], mcpServers: {} };
const running: ChatLoop = { skill: "tdd", goal: "Finire", turns: 1, limit: 10, status: "running" };
const chat = (patch: Partial<Chat> = {}): Chat => ({ id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0, workspace: "C:/p", ...patch });
const lastTask = { title: "Consegna", criteria: ["Tutti i test passano"] };
const start = { tool: "loop_start", args: { skill: "tdd", goal: "Finire", tasks: [lastTask] } };
const finish = { tool: "loop_finish", args: { summary: "fatto", evidence: ["npm test superato"] } };

function options(patch: Record<string, unknown> = {}) {
  return {
    chat: chat(), text: "vai", provider, model: "m", config, skills: [skill], mcpNames: [], confirm: async () => true,
    signal: new AbortController().signal, onUpdate() {}, save: async () => {}, ...patch,
  };
}

beforeEach(() => {
  snapshotCreate.mockClear();
  snapshotDelete.mockClear();
  duringCommand = duringWrite = undefined;
  files.clear();
  reviews.length = requests.length = exits.length = visual.length = 0;
  steps.length = 0;
  prompts.length = 0;
  systems.length = 0;
  toolNames.length = 0;
});

describe("appunti dei compiti", () => {
  const note = { tool: "loop_note", args: { task: 1, decision: "Cache locale", reason: "Disponibile offline", next: "Verificare sincronizzazione" } };
  const recall = { tool: "loop_recall", args: { task: 1 } };

  it("salva subito e ripristina gli appunti dopo compattazione e riavvio", async () => {
    const saved: Chat[] = [];
    steps.push(start, note, { text: "Pausa" });
    const paused = await sendMessage(options({ config: { ...config, maxLoopTurns: 1 }, save: async (c: Chat) => void saved.push(c) }));
    expect(saved[1].messages.at(-1)?.toolName).toBe("loop_note");
    expect(saved[1].loop?.plan?.[0].notes?.next).toBe(note.args.next);
    const restored: Chat = JSON.parse(JSON.stringify(paused));
    restored.summary = { text: "Riassunto senza appunti", upToId: restored.messages.at(-1)!.id, at: 1 };
    prompts.length = 0;
    steps.push(recall, finish, { text: "Fine" });
    const final = await resumeLoop(options({ chat: restored }));
    expect(prompts[0]).toContain(note.args.next);
    expect(prompts[0]).toContain(note.args.reason);
    expect(systems.at(-1)).not.toContain(note.args.reason);
    expect(final.messages.find(m => m.toolName === "loop_recall")?.content).toContain(note.args.decision);
    expect(final.messages.at(-2)?.finalPlan?.[0].notes?.decisions?.[0].choice).toBe(note.args.decision);
    expect(requests[0]).not.toContain(note.args.decision);
    expect(final.memoryChanges).toBeUndefined();
    expect(files.size).toBe(0);
  });

  it("registra automaticamente scritture e controlli, separando i loop nella stessa chat", async () => {
    steps.push(start, { tool: "write_file", args: { path: "a.ts", content: "x" } },
      { tool: "run_command", args: { command: "npm test" } }, finish, { text: "Fine" });
    const first = await sendMessage(options());
    expect(first.loop?.plan?.[0].notes).toEqual({ written: ["a.ts"], checks: [{ round: 1, status: "passed" }] });
    steps.push(start, recall, finish, { text: "Fine" });
    const second = await sendMessage(options({ chat: first }));
    expect(second.loop?.plan?.[0].notes).toBeUndefined();
    expect(second.messages.find(m => m.toolName === "loop_recall")?.content).not.toContain("a.ts");
  });

  it("rispetta la memoria disattivata per chat o nelle impostazioni", async () => {
    for (const patch of [{ chat: chat({ memory: false }) }, { config: { ...config, features: { memory: false } } }]) {
      steps.push(start, { tool: "run_command", args: { command: "npm test" } }, finish, { text: "Fine" });
      const final = await sendMessage(options(patch));
      expect(final.loop?.plan?.[0].notes).toBeUndefined();
      expect(toolNames.flat()).not.toContain("loop_note");
      expect(toolNames.flat()).not.toContain("loop_recall");
    }
  });

  it("non permette appunti prima dell'avvio e non li offre in Plan", async () => {
    steps.push(note, { text: "Fine" });
    const final = await sendMessage(options());
    expect(final.messages.at(-2)?.error).toBeTruthy();
    await sendMessage(options({ chat: chat({ mode: "plan" }) }));
    expect(toolNames.at(-1)).not.toContain("loop_note");
  });
});

describe("pausa al termine dell'operazione", () => {
  const command = { tool: "run_command", args: { command: "npm test" } };
  const write = { tool: "write_file", args: { path: "a.ts", content: "const a = 1;" } };

  it("stop graduale termina dopo la scrittura senza segnare l'obiettivo come verificato", async () => {
    const saved: Chat[] = [];
    duringWrite = async () => finishAfterOperation("c");
    steps.push(start, { batch: [write, command] });
    const final = await sendMessage(options({ save: async (chat: Chat) => void saved.push(chat) }));
    expect(final.loop).toMatchObject({ status: "done", reason: "user" });
    expect(final.loop?.review).toBeUndefined();
    expect(saved.at(-1)).toEqual(final);
    expect(files.get("a.ts")).toBe(write.args.content);
    expect(final.messages.at(-1)?.writtenPath).toBe("a.ts");
  });

  it.each(["user", "budget"])("aspetta il comando e salva l'esito prima di fermarsi (%s)", async reason => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const saved: Chat[] = [];
      let commandSignal: AbortSignal | undefined;
      duringCommand = async signal => {
        commandSignal = signal;
        await new Promise(resolve => setTimeout(resolve, 3000));
      };
      steps.push(start, { batch: [command, write] }, finish);
      const job = sendMessage(options({ signal: controller.signal, save: async (chat: Chat) => void saved.push(chat),
        config: { ...config, loopBudget: { minutes: 0.02 } } }));
      await vi.advanceTimersByTimeAsync(500);
      if (reason === "user") controller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      expect(loopPausing("c")).toBe(true);
      expect(commandSignal?.aborted).toBe(false);
      expect(saved.at(-1)?.loop?.status).toBe("running");
      await vi.advanceTimersByTimeAsync(1500);
      const paused = await job;
      expect(paused.loop).toMatchObject({ status: "paused", reason });
      expect(paused.messages.at(-1)).toMatchObject({ toolName: "run_command", commandStatus: "passed" });
      expect(paused.messages.at(-1)?.content).toContain("test output");
      expect(paused.messages.some(m => m.running || m.error)).toBe(false);
      expect(paused.messages.flatMap(m => m.toolCalls ?? []).map(call => call.name)).toEqual(["loop_start", "run_command"]);
      expect(saved.at(-1)?.messages).toEqual(paused.messages);
      expect(files.size).toBe(0);
      expect(steps).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("completa la scrittura in corso, la registra per Annulla e salta il comando in coda", async () => {
    const controller = new AbortController();
    const confirm = vi.fn(async () => true);
    duringWrite = async () => { controller.abort(); };
    steps.push(start, { batch: [write, command] });
    const paused = await sendMessage(options({ confirm, signal: controller.signal }));
    expect(paused.loop?.reason).toBe("user");
    expect(files.get("a.ts")).toBe(write.args.content);
    expect(paused.changes).toMatchObject([{ before: null, after: write.args.content }]);
    expect(paused.messages.at(-1)?.writtenPath).toBe("a.ts");
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("una conferma ancora pendente non avvia il processo durante la pausa", async () => {
    const controller = new AbortController();
    const run = vi.fn(async () => {});
    duringCommand = run;
    steps.push(start, command);
    const paused = await sendMessage(options({ signal: controller.signal, confirm: async () => {
      controller.abort();
      return true;
    } }));
    expect(paused.loop?.reason).toBe("user");
    expect(paused.messages.at(-1)?.commandStatus).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it("una chiamata API al limite non avvia le scritture proposte dal modello", async () => {
    const confirm = vi.fn(async () => true);
    steps.push(start, write, finish);
    const paused = await sendMessage(options({ confirm, config: { ...config, loopBudget: { calls: 1 } } }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "budget", budget: { calls: 1 } });
    expect(paused.messages.at(-1)?.toolCalls).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
    expect(steps).toHaveLength(1);
  });

  it("Ferma comando rimane disponibile durante la pausa richiesta", async () => {
    const controller = new AbortController();
    duringCommand = async () => { controller.abort(); commandControl.stopAll(); };
    steps.push(start, command);
    const paused = await sendMessage(options({ signal: controller.signal }));
    expect(paused.messages.at(-1)?.commandStatus).toBe("failed");
    expect(paused.loop?.reason).toBe("user");
  });
});

describe("modalità Loop", () => {
  const plan = { tool: "loop_start", args: { tasks: [lastTask] } };
  const generic = () => options({ chat: chat({ mode: "loop" }), skills: [] });

  it("attende una risposta anche prima del piano senza aggiungere turni", async () => {
    const askUser = vi.fn(async () => "Su misura");
    steps.push({ text: "Quale tema?\n1. Chiaro\n2. Scuro" }, plan, finish, { text: "Fine" });
    const result = await sendMessage({ ...generic(), askUser });
    expect(toolNames[0]).toContain("ask_user");
    expect(askUser).toHaveBeenCalledWith({ question: "Quale tema?", options: ["Chiaro", "Scuro"] }, expect.any(AbortSignal));
    expect(prompts[1]).toContain("Su misura");
    expect(result.loop).toMatchObject({ status: "done", turns: 1 });
    expect(result.messages.filter(m => m.role === "user")).toHaveLength(1);
  });

  it.each(["plan", "build"])("in %s passa la risposta al modello senza eseguire comandi", async mode => {
    const askUser = vi.fn(async () => "/autoapprove");
    steps.push({ tool: "ask_user", args: { question: "Quale?", options: ["A", "B"] } }, { text: "Fine" });
    const result = await sendMessage(options({ chat: chat({ mode: mode as "plan" | "build" }), askUser }));
    expect(askUser).toHaveBeenCalledOnce();
    expect(result.approval).toBeUndefined();
    expect(prompts[1]).toContain("/autoapprove");
  });

  it("avvia il piano senza skill o cartella e conserva l'obiettivo per i giri successivi", async () => {
    const saved: Chat[] = [];
    steps.push(plan, { text: "Pronto" }, finish, { text: "Fine" });
    const goal = "Scrivi un racconto";
    const result = await sendMessage(options({ chat: chat({ mode: "loop", workspace: undefined }), text: goal,
      config: { ...config, features: { skills: false, planMode: false } }, save: async (c: Chat) => void saved.push(c) }));
    expect(saved[0].loop).toMatchObject({ status: "running", planningAttempts: 0, skill: "", goal });
    expect(systems[0]).toContain(t.prompt.loopPlanning(goal));
    expect(systems.at(-1)).toContain(t.prompt.genericLoop(goal));
    expect(result.loop).toMatchObject({ status: "done", turns: 2, skill: "", goal, review: { outcome: "verified" } });
    expect(result.loop?.checkpoints).toBeUndefined();
    expect(result.messages.filter(m => m.role === "user" && !m.loop)).toHaveLength(1);
  });

  it("rifiuta modifiche e chiusure prima del piano e riabilita gli strumenti dopo", async () => {
    const write = { tool: "write_file", args: { path: "note.txt", content: "ok" } };
    const confirm = vi.fn(async () => true);
    steps.push(write, finish, { tool: "loop_start", args: { tasks: [] } }, plan, write, finish, { text: "Fine" });
    const result = await sendMessage({ ...generic(), confirm });
    expect(toolNames[0]).toContain("loop_start");
    expect(toolNames[0]).not.toContain("write_file");
    expect(toolNames[4]).toContain("write_file");
    expect(result.messages.filter(m => m.role === "tool" && m.error)).toHaveLength(3);
    expect(confirm).toHaveBeenCalledOnce();
    expect(result.loop?.checkpoints).toHaveLength(1);
  });

  it("usa la skill ciclica richiesta senza sostituire l'obiettivo originale", async () => {
    steps.push(start, { text: "Avanti" }, finish, { text: "Fine" });
    const result = await sendMessage(options({ chat: chat({ mode: "loop" }), text: "Usa tdd per il login" }));
    expect(result.loop).toMatchObject({ skill: "tdd", goal: "Usa tdd per il login", status: "done" });
    expect(systems.at(-1)).toContain(skill.body);
    expect(result.messages.find(m => m.toolName === "loop_start")?.content).toContain(skill.body);
  });

  it("non carica una skill disabilitata e accetta un piano generico", async () => {
    steps.push(start, plan, finish, { text: "Fine" });
    const result = await sendMessage(options({ chat: chat({ mode: "loop" }), config: { ...config, disabledSkills: ["tdd"] } }));
    expect(result.messages.find(m => m.toolName === "loop_start")?.error).toBeTruthy();
    expect(result.loop?.skill).toBe("");
    expect(prompts.join("")).not.toContain(skill.body);
  });

  it("dopo tre risposte senza piano si ferma e permette la ripresa senza skill", async () => {
    steps.push({ text: "a" }, { text: "b" }, { text: "c" });
    const paused = await sendMessage(generic());
    expect(paused.loop).toMatchObject({ status: "paused", error: t.loop.noPlan, turns: 3 });
    steps.push(plan, finish, { text: "Fine" });
    const result = await resumeLoop({ ...generic(), chat: paused });
    expect(result.loop?.status).toBe("done");
    expect(result.loop?.planningAttempts).toBeUndefined();
  });

  it("applica i limiti dalla prima chiamata, senza azzerarli quando arriva il piano", async () => {
    steps.push(plan, { text: "Proseguo" }, finish);
    const result = await sendMessage({ ...generic(), text: "Massimo 2 chiamate API" });
    expect(result.loop).toMatchObject({ reason: "budget", budget: { calls: 2 }, plan: [lastTask] });
    expect(steps).toHaveLength(1);
  });

  it("non avvia loop nelle attività pianificate", async () => {
    steps.push({ text: "Fine" });
    const result = await sendMessage({ ...generic(), task: { id: "1", name: "test" }, askUser: async () => "B" });
    expect(result.loop).toBeUndefined();
    expect(toolNames[0]).not.toContain("loop_start");
    expect(toolNames[0]).not.toContain("ask_user");
  });

  it("una pianificazione in pausa non limita gli strumenti di Build", async () => {
    const loop = { ...running, status: "paused" as const, planningAttempts: 1, skill: "" };
    steps.push({ text: "Fine" });
    const result = await sendMessage(options({ chat: chat({ loop, mode: "build" }) }));
    expect(toolNames[0]).toContain("write_file");
    expect(result.loop).toEqual(loop);
  });

  it("mette in pausa se fallisce il salvataggio prima della pianificazione", async () => {
    const save = vi.fn(async (_chat: Chat) => {}).mockRejectedValueOnce(new Error("disk full"));
    const result = await sendMessage({ ...generic(), save });
    expect(result.loop).toMatchObject({ status: "paused", reason: "error", error: "disk full" });
    expect(systems).toHaveLength(0);
    expect(save.mock.calls.at(-1)?.[0].loop?.status).toBe("paused");
  });
});

describe("limiti del loop", () => {
  it("applica il prompt alla sola esecuzione e non rinnova le chiamate con Riprendi", async () => {
    steps.push(start, { text: "Ok", tokens: 110 }, { text: "Nuovo", tokens: 100 });
    const paused = await sendMessage(options({ text: "Massimo 2 chiamate API", config: { ...config, loopBudget: { calls: 10 } } }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "budget", budget: { calls: 2, tokens: 210, limits: { calls: 2 } } });
    const count = systems.length;
    const again = await resumeLoop(options({ chat: paused }));
    expect(again.loop?.reason).toBe("budget");
    expect(systems).toHaveLength(count);
  });

  it("blocca richieste troppo grandi prima di inviarle", async () => {
    steps.push(start, { text: "Non deve partire" });
    const final = await sendMessage(options({ config: { ...config, loopBudget: { tokens: 5 } } }));
    expect(final.loop).toMatchObject({ status: "paused", reason: "budget", error: t.budget.stop.tokens, budget: { calls: 0 } });
    expect(steps).toHaveLength(1);
  });

  it("conta anche il verificatore e non chiede altro se la verifica usa l'ultima chiamata", async () => {
    steps.push(start, finish, { text: "Non deve partire" });
    const final = await sendMessage(options({ config: { ...config, loopBudget: { calls: 2 } } }));
    expect(final.loop).toMatchObject({ status: "done", budget: { calls: 2, estimated: true } });
    expect(final.loop!.budget!.tokens).toBeGreaterThan(900);
    expect(steps).toHaveLength(1);
  });

  it("interrompe l'attesa dopo un errore temporaneo quando finisce il tempo", async () => {
    vi.useFakeTimers();
    try {
      steps.push(start, { fail: new TypeError("offline") }, { text: "Non deve partire" });
      const job = sendMessage(options({ config: { ...config, loopBudget: { minutes: 0.1 } } }));
      await vi.advanceTimersByTimeAsync(6000);
      expect((await job).loop).toMatchObject({ status: "paused", reason: "budget", error: t.budget.stop.minutes });
      expect(steps).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});

describe("stallo e ripresa del loop", () => {
  const read = { tool: "read_file", args: { path: "package.json" } };
  const check = { tool: "run_command", args: { command: "npm test" } };

  it("ferma le modifiche inverse su disco lasciando tutti i cambiamenti annullabili", async () => {
    files.set("a.ts", "A");
    steps.push(start);
    for (const old of "ABABA") {
      steps.push({ tool: "edit_file", args: { path: "a.ts", old_text: old, new_text: old === "A" ? "B" : "A" } });
    }
    const paused = await sendMessage(options());
    expect(paused.loop).toMatchObject({ status: "paused", reason: "stalled", error: t.loop.stall.reversal });
    expect(paused.changes?.map(c => c.after)).toEqual(["B", "A", "B", "A", "B"]);
    expect(files.get("a.ts")).toBe("B");
    expect(paused.messages.filter(m => m.toolName === "edit_file")[2].content).toContain(t.prompt.stallStrategy.reversal);
  });

  it("avvisa nel risultato e mette in pausa prima di eseguire le azioni successive dello stesso gruppo", async () => {
    const saved: Chat[] = [];
    const confirm = vi.fn(async () => true);
    exits.push(1, 1, 1, 1, 1, 1);
    steps.push(start, check, check, check, check, check, { batch: [check, { tool: "write_file", args: { path: "x", content: "x" } }] });
    const paused = await sendMessage(options({ confirm, save: async (c: Chat) => void saved.push(c) }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "stalled", error: t.loop.stall.failure, turns: 1 });
    expect(paused.messages.filter(m => m.role === "user")).toHaveLength(1);
    expect(paused.messages.filter(m => m.toolName === "run_command")[2].content).toContain(t.prompt.stallStrategy.failure);
    expect(confirm).toHaveBeenCalledTimes(6);
    expect(saved.at(-1)?.loop).toEqual(paused.loop);
    expect(saved.at(-1)?.messages.findLast(m => m.role === "assistant")?.usage?.input).toBeGreaterThan(0);
    expect(saved.at(-1)?.messages.at(-1)?.running).toBeFalsy();
  });

  it("conserva i contatori tra giri e riavvio, Riprendi dopo lo stallo li azzera", async () => {
    const saved: Chat[] = [];
    steps.push(start);
    for (let i = 0; i < 6; i++) steps.push(read, { text: "Controllo" });
    const paused = await sendMessage(options({ save: async (c: Chat) => void saved.push(c) }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "stalled", error: t.loop.stall.repeat, turns: 6 });
    const running = saved.find(c => c.loop?.status === "running" && c.loop.watch?.reads?.length === 5);
    expect(running).toBeDefined();
    steps.length = 0;
    steps.push(read);
    const restored = await resumeLoop(options({ chat: JSON.parse(JSON.stringify(running)) }));
    expect(restored.loop?.reason).toBe("stalled");
    steps.push(read, finish, { text: "Fine" });
    const final = await resumeLoop(options({ chat: restored }));
    expect(final.loop?.status).toBe("done");
    expect(final.loop?.plan?.[0].review?.outcome).toBe("verified");
  });

  it("un compito accettato consente di ripetere i controlli in quello successivo", async () => {
    const tasks = [{ title: "Lettura", criteria: ["File presente"] }, lastTask];
    steps.push({ ...start, args: { ...start.args, tasks } }, read, read, read, read, read,
      { tool: "loop_task", args: { task: 1, evidence: ["Letto package.json"] } }, read, read, finish, { text: "Fine" });
    const final = await sendMessage(options());
    expect(final.loop?.plan?.map(task => task.review?.outcome)).toEqual(["verified", "verified"]);
  });

  it("avvisa prima di fermare i giri costosi con soli aggiornamenti brevi", async () => {
    steps.push(start, { text: "Inizio" });
    for (let i = 0; i < 5; i++) steps.push({ text: "Avanzamento " + i, tokens: 15000 });
    const paused = await sendMessage(options({ contextWindow: 100000 }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "stalled", error: t.loop.stall.tokens });
    expect(prompts.at(-1)).toContain(t.prompt.stallStrategy.tokens);
    expect(paused.messages.filter(m => m.role === "user")).toHaveLength(6);
  });
});

describe("piano del loop", () => {
  const first = { title: "Accesso", criteria: ["Accetta credenziali valide", "Rifiuta credenziali errate"] };
  const multi = { ...start, args: { ...start.args, tasks: [first, lastTask] } };
  const submit = { tool: "loop_task", args: { task: 1, evidence: ["Accesso riuscito", "Errore 401"] } };

  it("salva un checkpoint per ogni compito accettato, incluso l'ultimo, e riparte dal successivo", async () => {
    const saved: Chat[] = [];
    steps.push(multi, submit, finish, { text: "Fine" });
    const result = await sendMessage(options({ save: async (c: Chat) => void saved.push(c) }));
    const points = result.loop!.checkpoints!;
    expect(points.map(p => p.task)).toEqual([1, 2]);
    expect(saved.at(-1)?.loop?.checkpoints).toEqual(points);
    const restored = restoredChat(result, points[0], [], false);
    expect(restored.loop?.status).toBe("paused");
    expect(restored.loop?.plan?.map(p => p.review?.outcome)).toEqual(["verified", undefined]);
    expect(restored.loop?.budget).toEqual(result.loop?.budget);
    expect(restored.loop?.checkpoints).toEqual([points[0]]);
    expect(restoredChat(result, points[0], [], true).loop?.plan?.every(p => !p.review)).toBe(true);
    steps.push(finish, { text: "Fine" });
    const resumed = await resumeLoop(options({ chat: restored }));
    expect(prompts.some(p => p.includes(t.prompt.restoredTask(1)))).toBe(true);
    expect(resumed.loop?.status).toBe("done");
    expect(resumed.loop?.checkpoints?.map(p => p.task)).toEqual([1, 2]);
  });

  it("un checkpoint fallito non invalida la verifica", async () => {
    snapshotCreate.mockRejectedValueOnce(new Error("disk full"));
    steps.push(start, finish, { text: "Fine" });
    const result = await sendMessage(options());
    expect(result.loop).toMatchObject({ status: "done", checkpointIssue: "failed" });
    expect(result.loop?.checkpoints).toBeUndefined();
    expect(snapshotDelete).toHaveBeenCalledOnce();
  });

  it("limita le copie a dieci e libera quelle del loop precedente solo dopo il salvataggio", async () => {
    const tasks = Array.from({ length: 11 }, (_, i) => ({ title: "Test " + i, criteria: ["ok"] }));
    steps.push({ ...start, args: { ...start.args, tasks } });
    for (let task = 1; task <= 10; task++) steps.push({ tool: "loop_task", args: { task, evidence: ["ok"] } });
    steps.push(finish, { text: "Fine" });
    const result = await sendMessage(options({ config: { ...config, features: { verify: false } } }));
    expect(result.loop?.checkpoints?.map(p => p.task)).toEqual([2,3,4,5,6,7,8,9,10,11]);
    expect(snapshotDelete).toHaveBeenCalledOnce();
    steps.push(start, finish, { text: "Fine" });
    const next = await sendMessage(options({ chat: result, save: async (c: Chat) => {
      if (!c.loop?.checkpoints) expect(snapshotDelete).toHaveBeenCalledOnce();
    } }));
    expect(next.loop?.checkpoints).toHaveLength(1);
    expect(snapshotDelete).toHaveBeenCalledTimes(11);
  });

  it("una verifica incompleta non fa avanzare il piano", async () => {
    reviews.push('{"outcome":"verified","detail":"ok","findings":["Solo il primo"]}');
    steps.push(multi, submit);
    const final = await sendMessage(options());
    expect(final.loop?.status).toBe("paused");
    expect(final.loop?.plan?.[0].review?.outcome).toBe("unavailable");
    expect(snapshotCreate).not.toHaveBeenCalled();
    expect(final.loop?.plan?.[1].review).toBeUndefined();
  });

  it("verifica ogni compito e conserva il piano nella cronologia finale", async () => {
    steps.push(multi, submit, finish, { text: "Ok" });
    const final = await sendMessage(options());
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests[0]).current).toEqual({ ...first, evidence: submit.args.evidence });
    expect(JSON.parse(requests[1]).previous).toEqual([{ ...first, evidence: submit.args.evidence, verdict: "verified" }]);
    expect(final.loop?.plan?.map(task => task.review?.outcome)).toEqual(["verified", "verified"]);
    expect(final.messages.at(-2)?.finalPlan).toEqual(final.loop?.plan);
    expect(final.messages.at(-1)?.usage?.input).toBeGreaterThanOrEqual(1600);
  });

  it("impedisce i salti, le chiusure anticipate e le prove mancanti", async () => {
    steps.push(multi, finish, { ...submit, args: { ...submit.args, task: 2 } },
      { ...submit, args: { task: 1, evidence: ["una"] } }, submit, submit,
      { ...finish, args: { summary: "ok" } }, finish, { text: "Ok" });
    const final = await sendMessage(options());
    expect(final.messages.filter(m => m.role === "tool" && m.error)).toHaveLength(5);
    expect(requests).toHaveLength(2);
    expect(final.loop?.review?.outcome).toBe("verified");
  });

  it("rifiuta piani vuoti, duplicati o privi di criteri e ignora stati inventati", async () => {
    for (const tasks of [[], [first, first], [{ ...first, criteria: [] }], [{ ...first, criteria: [" "] }]]) {
      steps.push({ ...start, args: { ...start.args, tasks } });
    }
    const forged = { ...lastTask, review: { outcome: "verified" }, evidence: ["falso"] };
    steps.push({ ...start, args: { ...start.args, tasks: [forged] } }, { text: "Ok" });
    const final = await sendMessage(options({ config: { ...config, maxLoopTurns: 1 } }));
    expect(final.messages.filter(m => m.role === "tool" && m.error)).toHaveLength(4);
    expect(final.loop?.plan).toEqual([lastTask]);
  });

  it("riprende dal compito corretto dopo una correzione e un salvataggio", async () => {
    const saved: Chat[] = [];
    reviews.push('{"outcome":"revise","detail":"Verificare il rifiuto"}');
    steps.push(multi, submit, submit, { text: "Avanti" });
    const paused = await sendMessage(options({ config: { ...config, maxLoopTurns: 1 }, save: async (c: Chat) => void saved.push(c) }));
    expect(saved[1].loop?.plan?.[0].review?.outcome).toBe("revise");
    expect(saved[2].loop?.plan?.[0].review?.outcome).toBe("verified");
    expect(paused.loop).toMatchObject({ status: "paused", revisions: 0 });
    prompts.length = 0;
    steps.push(finish, { text: "Fine" });
    const final = await resumeLoop(options({ chat: JSON.parse(JSON.stringify(paused)) }));
    expect(prompts[0]).toContain(t.prompt.planState);
    expect(final.loop?.plan?.[0].evidence).toEqual(submit.args.evidence);
    expect(final.loop?.status).toBe("done");
  });

  it("aggiunge compiti senza modificare quelli accettati", async () => {
    const extra = { title: "Manuale", criteria: ["Istruzioni aggiornate"] };
    steps.push(multi, submit, { tool: "loop_extend", args: { tasks: [extra] } },
      { tool: "loop_task", args: { task: 2, evidence: ["Test verdi"] } },
      { ...finish, args: { summary: "Fine", evidence: ["README aggiornato"] } }, { text: "Fine" });
    const final = await sendMessage(options({ config: { ...config, features: { verify: false } } }));
    expect(final.loop?.plan?.map(task => task.title)).toEqual([first.title, lastTask.title, extra.title]);
    expect(final.loop?.plan?.map(task => task.review?.outcome)).toEqual(["unchecked", "unchecked", "unchecked"]);
    expect(requests).toHaveLength(0);
  });

  it("un blocco chiude senza dichiarare accettati i compiti rimanenti", async () => {
    steps.push(multi, { tool: "loop_finish", args: { outcome: "blocked", summary: "Permesso negato" } }, { text: "Stop" });
    const final = await sendMessage(options());
    expect(final.loop?.plan?.map(task => task.review?.outcome)).toEqual(["blocked", undefined]);
    expect(requests).toHaveLength(0);
  });

  it("un vecchio loop salvato può ancora chiudersi senza piano", async () => {
    steps.push({ tool: "loop_finish", args: { summary: "Fine" } }, { text: "Fine" });
    const final = await resumeLoop(options({ chat: chat({ loop: running }) }));
    expect(final.loop?.review?.outcome).toBe("verified");
  });
});

describe("verifica dell'obiettivo", () => {
  const revise = '{"outcome":"revise","detail":"Manca il secondo requisito"}';
  const write = { tool: "write_file", args: { path: "a.ts", content: "const a = 1;" } };
  const check = { tool: "run_command", args: { command: "npm test" } };

  it("include gli allegati e gli ultimi due screenshot anche dopo la ripresa", async () => {
    const image = (name: string) => ({ name, file: name, mime: "image/png" });
    const saved = chat({ loop: { ...running, startId: "a" }, messages: [
      { id: "a", role: "user", createdAt: 0, content: "Controlla", attachments: [{ path: "spec.md", content: "Requisiti" }], images: [image("originale.png")] },
      ...["prima.png", "seconda.png", "terza.png"].map(name => ({
        id: name, role: "tool" as const, toolName: "inspect_page", createdAt: 1, content: "Pagina", images: [image(name)],
      })),
    ] });
    steps.push(finish, { text: "Fine" });
    await resumeLoop(options({ chat: saved }));
    expect(requests[0]).toContain("Requisiti");
    expect(visual[0]).toContain("originale.png");
    expect(visual[0]).not.toContain("prima.png");
    expect(visual[0]).toContain("seconda.png");
    expect(visual[0]).toContain("terza.png");
  });

  it("Ferma durante la verifica prevale sulla chiusura", async () => {
    const controller = new AbortController();
    steps.push(start, finish);
    const final = await sendMessage(options({ signal: controller.signal, onUpdate: (c: Chat) => {
      if (c.messages.at(-1)?.content === t.loop.checking) controller.abort();
    } }));
    expect(final.loop).toMatchObject({ status: "paused", reason: "user" });
    expect(final.loop?.review).toBeUndefined();
    expect(requests).toHaveLength(0);
  });

  it("non esegue scritture dopo una chiusura verificata", async () => {
    const confirm = vi.fn(async () => true);
    steps.push(start, finish, write, { text: "Fine" });
    const final = await sendMessage(options({ confirm }));
    expect(confirm).not.toHaveBeenCalled();
    expect(final.messages.at(-2)?.error).toBeTruthy();
  });

  it("verifica anche il primo giro, conta i token e mantiene la richiesta originale dopo le correzioni", async () => {
    reviews.push(revise);
    steps.push(start, finish, { text: "Correggo" }, finish, { text: "Fine" });
    const final = await sendMessage(options({ text: "Richiesta originale" }));
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests[1])).toMatchObject({ request: "Richiesta originale", goal: "Finire" });
    expect(final.messages.filter(m => m.goalReview).map(m => m.goalReview?.outcome)).toEqual(["revise", "verified"]);
    expect(final.loop).toMatchObject({ status: "done", revisions: 1, review: { outcome: "verified" } });
    expect(final.messages.at(-1)?.usage?.input).toBeGreaterThanOrEqual(800);
    expect(toolNames.at(-1)).toEqual([]);
  });

  it("si ferma dopo tre richieste di correzione", async () => {
    reviews.push(revise, revise, revise);
    steps.push(start, finish, finish, finish);
    const final = await sendMessage(options());
    expect(final.loop).toMatchObject({ status: "paused", revisions: 3 });
    expect(requests).toHaveLength(3);
    steps.push(finish, { text: "Ok" });
    expect((await resumeLoop(options({ chat: final }))).loop?.status).toBe("done");
  });

  it.each(["{}", "non JSON", '{"outcome":"verified","detail":""}', new Error("offline")])("non accetta una verifica non valida %s", async response => {
    reviews.push(response);
    steps.push(start, finish);
    expect((await sendMessage(options())).loop).toMatchObject({ status: "paused", review: { outcome: "unavailable" } });
  });

  it.each(["blocked", "failed"])("registra %s senza chiamare il verificatore", async outcome => {
    steps.push(start, { tool: "loop_finish", args: { summary: "Stop", outcome } }, { text: "Fine" });
    expect((await sendMessage(options())).loop?.review?.outcome).toBe(outcome);
    expect(requests).toHaveLength(0);
  });

  it("rispetta la funzionalità disattivata", async () => {
    steps.push(start, finish, { text: "Fine" });
    const final = await sendMessage(options({ config: { ...config, features: { verify: false } } }));
    expect(final.loop?.review?.outcome).toBe("unchecked");
    expect(requests).toHaveLength(0);
  });

  it("rifiuta test precedenti alla scrittura e test falliti, accetta la nuova esecuzione", async () => {
    exits.push(0, 1, 0);
    steps.push(start, check, write, finish, check, finish, check, finish, { text: "Fine" });
    const final = await sendMessage(options());
    expect(final.messages.filter(m => m.goalReview).map(m => m.goalReview?.outcome)).toEqual(["revise", "revise", "verified"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("test output");
  });

  it("rispetta un rifiuto senza chiedere nuovamente il comando", async () => {
    const confirm = vi.fn(async (r: { kind: string }) => r.kind !== "command");
    steps.push(start, write, check, finish, { text: "Fine" });
    expect((await sendMessage(options({ confirm }))).loop?.review?.outcome).toBe("blocked");
    expect(requests).toHaveLength(0);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});

describe("configurazione del loop", () => {
  it("riconosce le skill cicliche", () => {
    expect(parseSkill("---\nname: a\nloop: true\n---\nCorpo", "a").loop).toBe(true);
    expect(parseSkill("---\nname: a\n---\nCorpo", "a")).not.toHaveProperty("loop");
  });

  it("controlla i due limiti", () => {
    expect(validateConfig({ maxSteps: 200, maxLoopTurns: 3 }).config).toMatchObject({ maxSteps: 200, maxLoopTurns: 3 });
    for (const value of [0, 1001, 1.5, "10"]) expect(validateConfig({ maxSteps: value, maxLoopTurns: value }).errors).toHaveLength(2);
    expect(parseMcpServers("{}")).toEqual({ servers: {} });
  });
});

describe("loop agentico", () => {
  it("non continua se non può salvare l'avvio", async () => {
    steps.push(start, { text: "Non deve partire" });
    const final = await sendMessage(options({ save: async () => { throw new Error("Disco pieno"); } }));
    expect(final.loop).toMatchObject({ status: "paused", reason: "error", error: "Disco pieno" });
    expect(systems).toHaveLength(1);
  });

  it("al riavvio rispetta il limite salvato e non riapre un loop chiuso", async () => {
    const saved = chat({ loop: { ...running, turns: 10 } });
    expect((await resumeLoop(options({ chat: saved }))).loop).toMatchObject({ status: "paused", reason: "limit", limit: 10 });
    const done = chat({ loop: { ...running, status: "done" } });
    expect(await resumeLoop(options({ chat: done }))).toBe(done);
    expect(systems).toHaveLength(0);
  });

  it.each([{ mode: "plan" as const }, { multi: true }])("non riparte in modalità incompatibile %o", async (mode) => {
    const final = await resumeLoop(options({ chat: chat({ ...mode, loop: running }) }));
    expect(final.loop).toMatchObject({ status: "paused", reason: "error", turns: 1 });
    expect(systems).toHaveLength(0);
  });

  it("salva i risultati degli strumenti e impedisce il riavvio nello stesso turno", async () => {
    const saved: Chat[] = [];
    steps.push(start, finish, start, { text: "Fine." });
    const final = await sendMessage(options({ save: async (c: Chat) => void saved.push(c) }));
    expect(saved[0].messages.at(-1)).toMatchObject({ toolName: "loop_start" });
    expect(saved[0].messages.at(-1)?.running).toBeFalsy();
    expect(saved[1].messages.at(-1)).toMatchObject({ toolName: "loop_finish" });
    expect(saved[1].loop?.status).toBe("done");
    expect(final.loop?.status).toBe("done");
    expect(final.messages.at(-2)?.error).toBeTruthy();
  });

  it("dopo tre risposte identiche senza strumenti va in pausa e si può riprendere", async () => {
    steps.push(start, { text: "Via" }, { text: "Ci lavoro" }, { text: "Ci  lavoro" }, { text: "Ci lavoro" });
    const paused = await sendMessage(options());
    expect(paused.loop).toMatchObject({ status: "paused", reason: "stalled", turns: 4 });
    steps.push(finish, { text: "Fine." });
    expect((await resumeLoop(options({ chat: paused }))).loop?.status).toBe("done");
  });

  it("una risposta diversa interrompe la sequenza", async () => {
    steps.push(start, ...["Via", "A", "A", "B", "A", "A"].map(text => ({ text })), finish, { text: "Fine." });
    expect((await sendMessage(options())).loop?.status).toBe("done");
  });

  it("offre gli strumenti solo con una skill ciclica, in Build e con un solo agente", async () => {
    steps.push({ text: "Ciao" }, { text: "Ciao" }, { text: "Ciao" }, { text: "Ciao" });
    await sendMessage(options());
    expect(toolNames.pop()).toContain("loop_start");
    await sendMessage(options({ skills: [{ ...skill, loop: undefined }] }));
    expect(toolNames.pop()).not.toContain("loop_start");
    await sendMessage(options({ chat: chat({ mode: "plan" }) }));
    expect(toolNames.pop()).not.toContain("loop_start");
    await sendMessage(options({ task: { id: "t", name: "Attività" } }));
    expect(toolNames.pop()).not.toContain("loop_start");
  });

  it("non è disponibile in Più agenti", async () => {
    steps.push({ text: '{"parallel": false}' }, { text: "Ciao" });
    await sendMultiMessage({ ...options(), propose: async () => false });
    expect(toolNames.flat()).not.toContain("loop_start");
  });

  it("rilancia il modello fino a loop_finish, con le istruzioni della skill a ogni giro", async () => {
    steps.push(start, { text: "Primo giro." }, { text: "Secondo giro." }, finish, { text: "Finito." });
    const final = await sendMessage(options());
    expect(final.loop).toMatchObject({ status: "done", turns: 3 });
    expect(final.messages.filter((m) => m.loop).map((m) => m.loop)).toEqual([2, 3]);
    expect(systems.at(-1)).toContain("ISTRUZIONI-DELLA-SKILL");
    expect(systems[0]).not.toContain("ISTRUZIONI-DELLA-SKILL");
  });

  it("salva la chat con il loop appena parte, per sopravvivere a una chiusura", async () => {
    const saved: (string | undefined)[] = [];
    steps.push(start, { text: "Ok." }, finish, { text: "Fine." });
    await sendMessage(options({ save: async (c: Chat) => void saved.push(c.loop?.status) }));
    expect(saved[0]).toBe("running");
    expect(saved.at(-1)).toBe("done");
  });

  it("si ferma al limite di giri e Riprendi ne concede altrettanti", async () => {
    const small = { ...config, maxLoopTurns: 2 };
    steps.push(start, { text: "Uno." });
    const paused = await sendMessage(options({ config: small }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "limit", turns: 2 });
    steps.push(finish, { text: "Fine." });
    const final = await resumeLoop(options({ chat: paused, config: small }));
    expect(final.loop).toMatchObject({ status: "done", turns: 3, limit: 4 });
  });

  it("il limite di passaggi di un turno fa partire il giro successivo", async () => {
    steps.push(start, finish);
    const final = await sendMessage(options({ config: { ...config, maxSteps: 1 } }));
    expect(final.messages.find((m) => m.errorKind === "limit")).toBeDefined();
    expect(final.loop?.status).toBe("done");
  });

  it("riprova dopo un errore temporaneo senza contare un giro", async () => {
    vi.useFakeTimers();
    try {
      steps.push(start, { fail: new TypeError("rete assente") }, finish, { text: "Fine." });
      const phases: string[] = [];
      const job = sendMessage(options({ onPhase: (text: string) => phases.push(text) }));
      await vi.advanceTimersByTimeAsync(LOOP_RETRY_DELAYS[0] * 1000);
      const final = await job;
      expect(phases.join()).toContain("riprova");
      expect(final.loop).toMatchObject({ status: "done", turns: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("dopo troppi errori temporanei si ferma", async () => {
    vi.useFakeTimers();
    try {
      steps.push(start, ...Array.from({ length: LOOP_RETRY_DELAYS.length + 1 }, () => ({ fail: new ProviderError("Errore 503", 503) })));
      const job = sendMessage(options());
      await vi.advanceTimersByTimeAsync(LOOP_RETRY_DELAYS.reduce((a, b) => a + b, 0) * 1000);
      expect((await job).loop).toMatchObject({ status: "paused", reason: "error", error: "Errore 503" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("con una chiave sbagliata si ferma subito", async () => {
    steps.push(start, { fail: new ProviderError("Errore 401", 401) });
    expect((await sendMessage(options())).loop).toMatchObject({ status: "paused", reason: "error", error: "Errore 401" });
  });

  it("Ferma non fa ripartire il loop, Riprendi sì", async () => {
    const stop = new AbortController();
    steps.push(start, { text: "Ok." });
    const paused = await sendMessage(options({
      signal: stop.signal,
      onUpdate: (c: Chat) => { if (c.loop?.status === "running") stop.abort(); },
    }));
    expect(paused.loop).toMatchObject({ status: "paused", reason: "user" });
    steps.push(finish, { text: "Fine." });
    expect((await resumeLoop(options({ chat: paused }))).loop?.status).toBe("done");
  });

  it("riparte da una chat salvata, senza rivalutare l'ultimo errore", async () => {
    const saved = chat({ loop: running, messages: [{ id: "a", role: "assistant", content: "", error: "Errore 401", createdAt: 0 }] });
    steps.push(finish, { text: "Fine." });
    expect((await resumeLoop(options({ chat: saved }))).loop?.status).toBe("done");
  });

  it("se la skill non c'è più si ferma", async () => {
    const final = await resumeLoop(options({ chat: chat({ loop: running }), skills: [] }));
    expect(final.loop).toMatchObject({ status: "paused", reason: "error" });
    expect(final.loop?.turns).toBe(1);
    expect(final.messages).toHaveLength(0);
    expect(systems).toHaveLength(0);
  });
});
