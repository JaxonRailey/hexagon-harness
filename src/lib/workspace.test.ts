import { describe, expect, it } from "vitest";
import type { Assistant, Chat, Skill, Space } from "../types";
import { buildSystemPrompt } from "./agent";
import { dialog } from "./dialog";
import { mergeParams } from "./params";
import { chatAssistantId, effective } from "./runner";
import { assistantPreview } from "./ui";

const chat: Chat = { id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0 };
const skills: Skill[] = [
  { folder: "a", name: "a", description: "", body: "" },
  { folder: "b", name: "b", description: "", body: "" },
];
const space: Space = {
  id: "s", name: "Cliente", createdAt: 0, updatedAt: 0,
  assistantId: "as", workspace: "C:/space", knowledgeId: "k-space", mcpServers: ["m1"], skills: ["b"],
};
const assistant: Assistant = {
  id: "as", name: "A", systemPrompt: "", skills: ["a"], mcpServers: ["m2"], workspace: "C:/assistant", knowledgeId: "k-assistant",
  createdAt: 0, updatedAt: 0,
};

describe("workspace: contesto comune", () => {
  it("senza assistente valgono le scelte del workspace", () => {
    const eff = effective(chat, undefined, skills, ["m1", "m2"], space);
    expect(eff.workspace).toBe("C:/space");
    expect(eff.knowledgeId).toBe("k-space");
    expect(eff.mcpServers).toEqual(["m1"]);
    expect(eff.skills.map((s) => s.folder)).toEqual(["b"]);
  });

  it("l'assistente prevale sul workspace, la chat su entrambi", () => {
    const eff = effective(chat, assistant, skills, ["m1", "m2"], space);
    expect(eff.workspace).toBe("C:/assistant");
    expect(eff.knowledgeId).toBe("k-assistant");
    expect(eff.mcpServers).toEqual(["m2"]);
    expect(eff.skills.map((s) => s.folder)).toEqual(["a"]);
    const own = effective({ ...chat, workspace: "C:/chat", knowledgeId: "" }, assistant, skills, [], space);
    expect(own.workspace).toBe("C:/chat");
    expect(own.knowledgeId).toBeUndefined(); // "" = nessuna knowledge, scelta della chat
  });

  it("workspace senza scelte di MCP e skill: tutti", () => {
    const bare: Space = { id: "s", name: "x", createdAt: 0, updatedAt: 0 };
    const eff = effective(chat, undefined, skills, ["m1", "m2"], bare);
    expect(eff.mcpServers).toEqual(["m1", "m2"]);
    expect(eff.skills).toHaveLength(2);
  });

  it("assistente: quello della chat, altrimenti quello del workspace", () => {
    expect(chatAssistantId(chat, space)).toBe("as");
    expect(chatAssistantId({ ...chat, assistantId: "mio" }, space)).toBe("mio");
    expect(chatAssistantId(chat)).toBeUndefined();
  });

  it("parametri: globali → workspace → chat", () => {
    expect(mergeParams({ temperature: 0.1, topK: 10, seed: 1 }, { temperature: 0.5, topK: 20 }, { temperature: 0.9 }))
      .toEqual({ temperature: 0.9, topK: 20, seed: 1 });
  });

  it("system prompt: globale, workspace, file del workspace, poi assistente", () => {
    const text = buildSystemPrompt({
      globalPrompt: "GLOBALE", spacePrompt: "WORKSPACE", systemPrompt: "ASSISTENTE",
      spaceFiles: [{ path: "brief.md", content: "CONTENUTO" }],
      agentsFiles: [], ctx: { skills: [] },
    });
    const at = (s: string) => text.indexOf(s);
    expect(at("GLOBALE")).toBeLessThan(at("WORKSPACE"));
    expect(at("WORKSPACE")).toBeLessThan(at("ASSISTENTE"));
    expect(text).toContain('<file path="brief.md">\nCONTENUTO\n</file>');
  });
});

describe("finestra di dialogo dell'app", () => {
  it("mostra una domanda alla volta e risponde nell'ordine", async () => {
    const first = dialog.ask("Prima?");
    const second = dialog.ask("Seconda?", { danger: true });
    expect(dialog.current()?.message).toBe("Prima?");
    dialog.current()!.resolve(true);
    expect(dialog.current()?.message).toBe("Seconda?");
    expect(dialog.current()?.danger).toBe(true);
    dialog.current()!.resolve(false);
    expect(dialog.current()).toBeNull();
    expect(await first).toBe(true);
    expect(await second).toBe(false);
  });
});

describe("descrizione degli assistenti", () => {
  it("l'anteprima usa la descrizione, altrimenti il system prompt", () => {
    expect(assistantPreview({ description: "Corregge testi", systemPrompt: "Sei un revisore" })).toBe("Corregge testi");
    expect(assistantPreview({ description: "  ", systemPrompt: "Sei un revisore" })).toBe("Sei un revisore");
  });
});
