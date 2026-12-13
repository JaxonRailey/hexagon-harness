import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, Chat, ChatLoop, Skill } from "../types";

const exits: number[] = [];
vi.mock("./commands", async orig => ({
  ...(await orig<typeof import("./commands")>()),
  runCommand: async () => ({ code: exits.shift() ?? 0, output: "test output", timedOut: false, aborted: false }),
}));
vi.mock("./backend", () => ({
  backend: async () => ({ desktop: true, findAgentsMd: async () => [],
    readBytes: async () => new Uint8Array([1, 2, 3]),
    read: async (_root: string, path: string) => path === "package.json" ? '{"scripts":{"test":"vitest run"}}' : null,
    write: async () => {}, list: async () => [] }),
}));

// Modello finto: ogni passaggio esegue il prossimo elemento del copione.
type Step = { tool: string; args: Record<string, unknown> } | { text: string } | { fail: Error };
const steps: Step[] = [];
const systems: string[] = [];
const toolNames: string[][] = [];
const reviews: (string | Error)[] = [];
const requests: string[] = [];
const visual: string[] = [];
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat(_p: unknown, body: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }) {
    if (body.messages[0].content === t.prompt.goalReview) {
      expect(body.tools).toBeUndefined();
      requests.push(String(body.messages[1].content));
      visual.push(JSON.stringify(body.messages.slice(2)));
      const response = reviews.shift() ?? '{"outcome":"verified","detail":"Riscontro"}';
      if (response instanceof Error) throw response;
      return void (yield { content: response, usage: { input: 800, output: 100 } });
    }
    systems.push(String(body.messages[0].content));
    toolNames.push((body.tools ?? []).map((t) => t.function.name));
    const step = steps.shift() ?? { text: "Lavoro." };
    if ("fail" in step) throw step.fail;
    if ("text" in step) return void (yield { content: step.text });
    yield { toolCalls: [{ index: 0, id: `c${systems.length}`, name: step.tool, arguments: JSON.stringify(step.args) }] };
  },
}));

const { t } = await import("../i18n");
const { ProviderError } = await import("./llm");
const { LOOP_RETRY_DELAYS, resumeLoop, sendMessage, sendMultiMessage } = await import("./runner");
const { parseSkill } = await import("./skills");
const { parseMcpServers, validateConfig } = await import("./storage");

const skill: Skill = { name: "tdd", description: "", body: "ISTRUZIONI-DELLA-SKILL", folder: "tdd", loop: true };
const provider = { id: "p", name: "p", baseUrl: "http://x", apiKey: "" };
const config: AppConfig = { providers: [], mcpServers: {} };
const running: ChatLoop = { skill: "tdd", goal: "Finire", turns: 1, limit: 10, status: "running" };
const chat = (patch: Partial<Chat> = {}): Chat => ({ id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0, workspace: "C:/p", ...patch });
const start = { tool: "loop_start", args: { skill: "tdd", goal: "Finire" } };
const finish = { tool: "loop_finish", args: { summary: "fatto" } };

function options(patch: Record<string, unknown> = {}) {
  return {
    chat: chat(), text: "vai", provider, model: "m", config, skills: [skill], mcpNames: [], confirm: async () => true,
    signal: new AbortController().signal, onUpdate() {}, save: async () => {}, ...patch,
  };
}

beforeEach(() => {
  reviews.length = requests.length = exits.length = visual.length = 0;
  steps.length = 0;
  systems.length = 0;
  toolNames.length = 0;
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
    steps.push(start, { tool: "loop_finish", args: { summary: "x" } });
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
