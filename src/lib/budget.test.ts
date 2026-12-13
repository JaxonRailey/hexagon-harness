import { beforeEach, describe, expect, it, vi } from "vitest";
import { promptBudget, restrictBudget } from "./budget";
import { BudgetMeter, changeActiveBudget } from "./budgetMeter";
import { validateConfig } from "./storage";
import { compactChat } from "./context";

const bodies: Record<string, unknown>[] = [];
let reject = false;
vi.mock("./backend", () => ({
  backend: async () => ({
    fetch: async (_: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      if (reject && bodies.length === 1) return new Response("bad", { status: 400 });
      return Response.json({ choices: [{ message: { content: "Ok" } }], usage: { prompt_tokens: 40, completion_tokens: 5 } });
    },
  }),
}));

const provider = { id: "p", name: "p", apiKey: "", baseUrl: "http://local" };
const request = async (m: BudgetMeter, max_tokens?: number) => {
  for await (const _ of m.stream(provider, { model: "m", messages: [{ role: "user", content: "ciao" }],
    params: max_tokens ? { max_tokens } : undefined })) { /* consuma lo stream */ }
};

beforeEach(() => {
  bodies.length = 0;
  reject = false;
});

describe("limiti di utilizzo del loop", () => {
  it("riconosce i limiti nel messaggio in entrambe le lingue", () => {
    const expected = { minutes: 30, tokens: 100000, calls: 20 };
    expect(promptBudget("Lavora per 30 minuti, massimo 100.000 token e 20 chiamate API.")).toEqual(expected);
    expect(promptBudget("Work for 30 minutes, maximum 100,000 tokens and 20 API calls.")).toEqual(expected);
    expect(promptBudget("Non superare 100.000 token. Usa al massimo 1 chiamata API. Lavora per 1,5 ore."))
      .toEqual({ tokens: 100000, calls: 1, minutes: 90 });
    expect(promptBudget("Crea un timer da 10 minuti e documenta 20 chiamate API.")).toEqual({});
    expect(promptBudget("Lavora autonomamente per 30 minuti e poi mostrami i risultati.")).toEqual({ minutes: 30 });
    expect(promptBudget("Lavora per 1 ora e 30 minuti, massimo 5 chiamate")).toEqual({ minutes: 90, calls: 5 });
  });

  it("applica il minimo tra i limiti del prompt e delle impostazioni", () => {
    expect(restrictBudget({ tokens: 50, calls: 3 }, { tokens: 100, minutes: 5, calls: 2 }))
      .toEqual({ tokens: 50, minutes: 5, calls: 2 });
    const loopBudget = { tokens: 50000, calls: 4, minutes: 0.5 };
    expect(validateConfig({ loopBudget }).config.loopBudget).toEqual(loopBudget);
    expect(validateConfig({ loopBudget: { tokens: -5, minutes: 0, calls: 1.2 } }).errors).toHaveLength(3);
  });

  it("conta il secondo tentativo HTTP senza troncare le risposte o cambiare max_tokens esplicito", async () => {
    const meter = new BudgetMeter("a", new AbortController().signal, {}, async () => {});
    meter.start({ calls: 3, tokens: 500 });
    try {
      reject = true;
      await request(meter);
      expect(bodies[0].max_tokens).toBeUndefined();
      expect(meter.snapshot()).toMatchObject({ calls: 2, tokens: 45 });
      await request(meter, 10);
      expect(bodies[2].max_tokens).toBe(10);
      await expect(request(meter)).rejects.toThrow();
      expect(bodies).toHaveLength(3);
    } finally { meter.close(); }
  });

  it("conserva l'ultima risposta e tutti i token anche oltre il limite, poi blocca la successiva", async () => {
    const meter = new BudgetMeter("a", new AbortController().signal, {}, async () => {});
    meter.start({ tokens: 30 });
    try {
      let text = "";
      for await (const delta of meter.stream(provider, { model: "m", messages: [{ role: "user", content: "ciao" }] })) {
        text += delta.content ?? "";
      }
      expect(text).toBe("Ok");
      expect(meter.snapshot()?.tokens).toBe(45);
      expect(meter.stopped).toBe("tokens");
      await expect(request(meter)).rejects.toThrow();
      expect(bodies).toHaveLength(1);
    } finally { meter.close(); }
  });

  it("una pausa durante lo stream lascia arrivare anche l'utilizzo finale del provider", async () => {
    const controller = new AbortController();
    const meter = new BudgetMeter("a", controller.signal, {}, async () => {});
    meter.start({});
    try {
      const stream = meter.stream(provider, { model: "m", messages: [{ role: "user", content: "ciao" }] });
      expect((await stream.next()).value).toMatchObject({ content: "Ok" });
      controller.abort();
      expect(meter.pausing).toBe(true);
      expect((await stream.next()).value).toMatchObject({ usage: { input: 40, output: 5 } });
      expect((await stream.next()).done).toBe(true);
      expect(meter.snapshot()?.tokens).toBe(45);
      await expect(request(meter)).rejects.toThrow();
      expect(bodies).toHaveLength(1);
    } finally { meter.close(); }
  });

  it("impedisce il secondo POST se non è rimasto credito di chiamate", async () => {
    const meter = new BudgetMeter("a", new AbortController().signal, {}, async () => {});
    meter.start({ calls: 1 });
    try {
      reject = true;
      await expect(request(meter)).rejects.toThrow();
      expect(bodies).toHaveLength(1);
      expect(meter.stopped).toBe("calls");
    } finally { meter.close(); }
  });

  it("conta la compattazione negli stessi limiti", async () => {
    const meter = new BudgetMeter("a", new AbortController().signal, {}, async () => {});
    meter.start({ calls: 1 });
    try {
      const messages = Array.from({ length: 20 }, (_, i) => ({ id: String(i), content: "a", createdAt: i,
        role: i % 2 ? "assistant" as const : "user" as const }));
      await compactChat({ id: "a", title: "", messages, createdAt: 0, updatedAt: 0 }, provider, "m", meter.signal, meter);
      expect(meter.snapshot()).toMatchObject({ calls: 1, tokens: 45 });
    } finally { meter.close(); }
  });

  it("aggiorna la durata in corsa, conserva il tempo speso e ignora quello in pausa", async () => {
    vi.useFakeTimers();
    const meter = new BudgetMeter("a", new AbortController().signal, { minutes: 3 }, async () => {});
    try {
      meter.start({ minutes: 10 });
      expect(meter.snapshot()?.limits.minutes).toBe(3);
      await vi.advanceTimersByTimeAsync(20000);
      const saved = meter.snapshot()!;
      meter.close();
      await vi.advanceTimersByTimeAsync(500000);
      meter.start(saved.limits, saved);
      changeActiveBudget("a", { minutes: 1 });
      await vi.advanceTimersByTimeAsync(39999);
      expect(meter.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(meter.stopped).toBe("minutes");
    } finally { meter.close(); vi.useRealTimers(); }
  });
});
