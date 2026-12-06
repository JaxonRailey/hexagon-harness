import { describe, expect, it, vi } from "vitest";
import type { AppConfig, Chat, KnowledgeDoc, Skill } from "../types";

// Turno finto: nessun file, nessuna rete; si registra solo cosa arriva al modello.
vi.mock("./backend", () => ({ backend: async () => ({ desktop: true, findAgentsMd: async () => [] }) }));
type Request = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  params?: Record<string, number>;
  responseFormat?: Record<string, unknown>;
};
const requests: Request[] = [];
// Il coordinatore propone due agenti; agenti e revisore rispondono con un testo.
const PLAN = JSON.stringify({
  parallel: true,
  tasks: [
    { title: "Uno", instructions: "Scrivi a.txt", area: ["a.txt"] },
    { title: "Due", instructions: "Scrivi b.txt", area: ["b.txt"] },
  ],
});
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat(_provider: unknown, body: Request) {
    requests.push(body);
    const system = String(body.messages[0].content);
    yield { content: system.includes("## Coordinatore") ? PLAN : '{"titolo":"ok"}', finishReason: "stop" };
  },
}));
const doc: KnowledgeDoc = {
  id: "d1", name: "ricette.md", size: 1, addedAt: 0,
  chunks: [{ i: 0, text: "La carbonara si prepara con guanciale, uova e pecorino." }],
};
vi.mock("./storage", async (orig) => ({ ...(await orig<typeof import("./storage")>()), loadKnowledgeDocs: async () => [doc] }));

const { features, validateConfig } = await import("./storage");
const { chatMode, sendMessage, sendMultiMessage } = await import("./runner");

const skill: Skill = { folder: "ricette", name: "ricette-skill", description: "Scrive ricette", body: "" };
const chat: Chat = { id: "c1", title: "", workspace: "C:/progetto", knowledgeId: "kb", mode: "plan", messages: [], createdAt: 0, updatedAt: 0 };

const schema = { name: "risposta", text: '{"type":"object","properties":{"titolo":{"type":"string"}}}' };

function options(config: AppConfig, c: Chat = chat) {
  return {
    chat: c,
    text: "come si fa la carbonara?",
    provider: { id: "p", name: "p", baseUrl: "http://x", apiKey: "" },
    model: "m",
    config,
    skills: [skill],
    mcpNames: [],
    confirm: async () => false,
    signal: new AbortController().signal,
    onUpdate() {},
    onLiveStarted() {},
  };
}

async function send(config: AppConfig) {
  requests.length = 0;
  await sendMessage(options(config));
  const system = String(requests[0].messages[0].content);
  const tools = (requests[0].tools ?? []).map((t) => t.function.name);
  return { system, tools, all: JSON.stringify(requests[0].messages) };
}

describe("funzionalità", () => {
  it("dice quali passi di preparazione sta facendo", async () => {
    const phases: string[] = [];
    await sendMessage({ ...options({ providers: [], mcpServers: {} }), onPhase: (text) => phases.push(text) });
    expect(phases).toEqual(["Leggo le istruzioni di AGENTS.md…", "Carico la knowledge…", "Leggo la memoria…"]);
  });

  it("sono tutte attive se non indicate", () => {
    expect(Object.values(features({})).every(Boolean)).toBe(true);
    expect(features({ features: { knowledge: false } }).knowledge).toBe(false);
    expect(validateConfig({}).config.features).toBeUndefined();
  });

  it("validateConfig controlla i valori e ignora le chiavi sconosciute", () => {
    const { config, errors } = validateConfig({ features: { skills: false, mcp: "no", altro: true } });
    expect(config.features).toEqual({ skills: false });
    expect(errors).toEqual(["«features.mcp» deve essere true o false."]);
    expect(validateConfig({ features: [] }).errors).toEqual(["«features» deve essere un oggetto."]);
  });

  it("con la Modalità Plan spenta la chat lavora in Build", () => {
    const base = validateConfig({}).config;
    expect(chatMode(chat, base)).toBe("plan");
    expect(chatMode({ ...chat, mode: undefined }, base)).toBe("build");
    expect(chatMode(chat, { ...base, features: { planMode: false } })).toBe("build");
  });

  it("le funzionalità spente non arrivano al modello", async () => {
    const base = validateConfig({}).config;
    const on = await send(base);
    // Le fonti stanno nel messaggio: nel system prompt annullerebbero la cache del provider.
    expect(on.all).toContain("guanciale");
    expect(on.system).not.toContain("guanciale");
    expect(on.system).toContain("ricette-skill");
    expect(on.tools).toContain("inspect_page");
    expect(on.tools).not.toContain("write_file"); // la chat è in Plan

    const off = await send({ ...base, features: { knowledge: false, skills: false, goLive: false, planMode: false } });
    expect(off.all).not.toContain("guanciale");
    expect(off.system).not.toContain("ricette-skill");
    expect(off.tools).not.toContain("inspect_page");
    expect(off.tools).toContain("write_file"); // Plan spenta: Build
  });

  it("parametri (chat sopra globali) e JSON Schema arrivano al modello", async () => {
    const base = { ...validateConfig({}).config, modelParams: { temperature: 0.2, topK: 40 } };
    const withAll = { ...chat, params: { temperature: 0.9, repeatLastN: -1 }, schema };
    requests.length = 0;
    const final = await sendMessage(options(base, withAll));
    expect(requests[0].params).toEqual({ temperature: 0.9, top_k: 40, repeat_last_n: -1 });
    expect(requests[0].responseFormat).toEqual({
      type: "json_schema",
      json_schema: { name: "risposta", schema: { type: "object", properties: { titolo: { type: "string" } } }, strict: true },
    });
    expect(final.messages.at(-1)?.structured).toBe(true);

    requests.length = 0;
    await sendMessage(options({ ...base, features: { params: false, schema: false } }, withAll));
    expect(requests[0].params).toBeUndefined();
    expect(requests[0].responseFormat).toBeUndefined();
  });

  it("il workspace porta istruzioni, file e parametri; spento non conta", async () => {
    const base = { ...validateConfig({}).config, modelParams: { temperature: 0.2, topK: 40 } };
    const space = {
      id: "s", name: "Cliente", createdAt: 0, updatedAt: 0, systemPrompt: "Tono formale per il cliente Rossi",
      attachments: [{ path: "brief.md", content: "Brief del progetto" }], params: { topK: 10, seed: 7 },
    };
    const run = async (config: AppConfig) => {
      requests.length = 0;
      await sendMessage({ ...options(config, { ...chat, spaceId: "s", params: { seed: 9 } }), space });
      return { system: String(requests[0].messages[0].content), params: requests[0].params };
    };
    const on = await run(base);
    expect(on.system).toContain("Tono formale per il cliente Rossi");
    expect(on.system).toContain('<file path="brief.md">');
    expect(on.params).toEqual({ temperature: 0.2, top_k: 10, seed: 9 });

    const off = await run({ ...base, features: { spaces: false } });
    expect(off.system).not.toContain("Tono formale");
    expect(off.params).toEqual({ temperature: 0.2, top_k: 40, seed: 9 });
  });

  it("in Più agenti lo schema va solo al revisore, i parametri a tutti", async () => {
    const base = { ...validateConfig({}).config, modelParams: { temperature: 0.3 } };
    requests.length = 0;
    await sendMultiMessage({ ...options(base, { ...chat, mode: undefined, multi: true, schema }), propose: async () => true });
    const roles = requests.map((r) => {
      const system = String(r.messages[0].content);
      return system.includes("## Coordinatore") ? "coordinatore" : system.includes("## Revisore") ? "revisore" : "agente";
    });
    expect(roles).toEqual(["coordinatore", "agente", "agente", "revisore"]);
    expect(requests.map((r) => !!r.responseFormat)).toEqual([false, false, false, true]);
    expect(requests.every((r) => r.params?.temperature === 0.3)).toBe(true);
  });
});
