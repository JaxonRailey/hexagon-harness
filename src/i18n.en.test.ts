import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Le stesse funzioni con la lingua impostata su inglese: i moduli si ricaricano con HEXAGON_LANG=en.
// La suite normale (italiano) resta com'è; qui si controlla che l'inglese sia completo e coerente.
type Mods = {
  i18n: typeof import("./i18n");
  agent: typeof import("./lib/agent");
  tools: typeof import("./lib/tools");
  storage: typeof import("./lib/storage");
  multiagent: typeof import("./lib/multiagent");
  verify: typeof import("./lib/verify");
  inspect: typeof import("./lib/inspect");
  stall: typeof import("./lib/stall");
  skills: typeof import("./lib/skills");
  knowledge: typeof import("./lib/knowledge");
  context: typeof import("./lib/context");
};
let m: Mods;

beforeAll(async () => {
  vi.stubEnv("HEXAGON_LANG", "en");
  vi.resetModules();
  m = {
    i18n: await import("./i18n"),
    agent: await import("./lib/agent"),
    tools: await import("./lib/tools"),
    storage: await import("./lib/storage"),
    multiagent: await import("./lib/multiagent"),
    verify: await import("./lib/verify"),
    inspect: await import("./lib/inspect"),
    stall: await import("./lib/stall"),
    skills: await import("./lib/skills"),
    knowledge: await import("./lib/knowledge"),
    context: await import("./lib/context"),
  };
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Parole italiane che non devono comparire in un testo inglese. */
const ITALIAN = /\b(della|dello|nella|nelle|questo|questa|sono|puoi|devi|deve|nessun|nessuna|errore|cartella|utente|modalità|risposta|prima|dopo|perché|quando|ogni|oppure)\b/i;
const notItalian = (text: string) => expect(text.replace(/«[^»]*»/g, "")).not.toMatch(ITALIAN);

describe("inglese", () => {
  it("la lingua attiva è l'inglese", () => {
    expect(m.i18n.lang).toBe("en");
    expect(m.i18n.locale).toBe("en-US");
    expect(m.i18n.t.nav.newChat).toBe("New chat");
    expect(m.i18n.pick("it", "en")).toBe("en");
  });

  it("l'interfaccia non contiene testo italiano rimasto per sbaglio", () => {
    const walk = (o: unknown, path: string): string[] =>
      typeof o === "string" ? [`${path}: ${o}`] : o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => walk(v, `${path}.${k}`)) : [];
    const leftovers = walk(m.i18n.t, "t").filter((s) => ITALIAN.test(s.split(": ").slice(1).join(": ")));
    expect(leftovers).toEqual([]);
  });

  it("il system prompt è in inglese in ogni modalità", () => {
    const base = { agentsFiles: [], ctx: { skills: [] }, now: new Date(2026, 9, 16) };
    const plan = m.agent.buildSystemPrompt({ ...base, mode: "plan", workspace: "C:\\p", canAsk: true });
    expect(plan).toContain("Plan mode");
    expect(plan).toContain("ask_user");
    expect(plan).toContain("Today's date");
    expect(plan).toContain("Friday");
    notItalian(plan);
    const build = m.agent.buildSystemPrompt({ ...base, workspace: "C:\\p", canRunCommands: true, canInspect: true });
    expect(build).toContain("Working folder");
    expect(build).toContain("run_command");
    notItalian(build);
    notItalian(m.agent.buildSystemPrompt({ ...base, coordinator: true }));
    notItalian(m.agent.buildSystemPrompt({ ...base, reviewer: true }));
    notItalian(m.agent.buildSystemPrompt({ ...base, agent: { title: "A", area: ["src/a.ts"], contracts: "x" } }));
    notItalian(m.agent.buildSystemPrompt({ ...base, loop: { skill: "s", goal: "g", body: "b" } }));
    notItalian(m.agent.buildSystemPrompt({ ...base, memory: { global: ["a"], project: ["b"], canEdit: true } }));
    expect(m.agent.DEFAULT_SYSTEM_PROMPT).toContain("Reply in the user's language");
  });

  it("coordinatore, compiti, revisione, verifica e riassunto", () => {
    expect(m.multiagent.COORDINATOR_PROMPT).toContain("## Coordinator");
    expect(m.multiagent.COORDINATOR_PROMPT).toContain(`At most ${m.multiagent.MAX_TASKS} parts`);
    const task = { id: "1", title: "Part A", instructions: "do it", area: ["a.ts"], status: "done" as const, result: "ok" };
    const brief = m.multiagent.taskBrief(task, "request", "rules");
    expect(brief).toContain("## Your task: Part A");
    notItalian(brief);
    const review = m.multiagent.reviewBrief({ tasks: [task], contracts: "rules" } as never, "request", () => ["a.ts"]);
    expect(review).toContain("Modified files: a.ts");
    expect(review).toContain("completed");
    notItalian(review);
    const nudge = m.verify.nudgeText(["npm test"]);
    expect(nudge).toContain("Project checks: `npm test`");
    notItalian(nudge);
    expect(m.multiagent.activityOf("read_file", '{"path":"a.ts"}')).toBe("Reads a.ts");
    expect(m.multiagent.activityOf("write_file", '{"path":"src/a.ts"}')).toBe("Modifies src/a.ts");
  });

  it("errori degli strumenti", () => {
    expect(() => m.tools.applyEdit("abc", "x", "y")).toThrow(/not found/);
    expect(() => m.tools.applyEdit("a\na\n", "a", "b")).toThrow(/lines 1, 2/);
    expect(() => m.tools.applyEdit("abc", "", "y")).toThrow(/cannot be empty/);
    const out = m.tools.readRange(Array.from({ length: 3000 }, (_, i) => `line ${i} ${"x".repeat(80)}`).join("\n"), 1);
    expect(out).toMatch(/\[… lines 1-\d+ of 3000: to continue use start_line \d+\]$/);
    expect(() => m.tools.readRange("a\nb", 5)).toThrow(/does not exist/);
  });

  it("validazione di config.json in inglese", () => {
    const { errors } = m.storage.validateConfig({ providers: "x", notifications: 3, features: [], accent: "nope" });
    expect(errors).toContain('"providers" must be a list.');
    expect(errors).toContain('"notifications" must be true or false.');
    expect(errors).toContain('"features" must be an object.');
    expect(errors.some((e) => e.startsWith('"accent" must be one of:'))).toBe(true);
    for (const e of errors) notItalian(e);
    expect(m.storage.validateConfig("x").errors).toEqual(["The file must contain a JSON object."]);
    const mcp = m.storage.validateConfig({ mcpServers: { a: { url: "ftp://x" }, b: 3, c: { command: "x", url: "http://x" } } });
    expect(mcp.errors).toContain('"mcpServers.a.url" must be an http or https address.');
    expect(mcp.errors).toContain('"mcpServers.b" must be an object.');
    expect(mcp.errors).toContain('"mcpServers.c": use "command" or "url", not both.');
  });

  it("richiami contro i giri a vuoto", () => {
    const s = new m.stall.StallDetector();
    const call = { name: "run_command", arguments: '{"command":"npm test"}' };
    const notes = [1, 2, 3, 4, 5].map(() => s.check("run_command", call.arguments, "Exit code: 1", false));
    const note = notes.find(Boolean) ?? "";
    expect(note).toBeTruthy();
    notItalian(note);
  });

  it("skill, fonti, riassunto e rapporto della pagina", () => {
    const skills = m.skills.skillsPrompt([{ name: "pdf", description: "", body: "", folder: "pdf" }]);
    expect(skills).toContain("## Available skills");
    expect(skills).toContain("(no description)");
    const sources = m.knowledge.sourcesPrompt([{ n: 1, docName: "d.md", chunk: 2, text: "t" } as never]);
    expect(sources).toContain("## Sources from the knowledge");
    expect(sources).toContain("part 3");
    expect(m.inspect.formatPageReport(null)).toMatch(/did not finish loading/);
    const report = m.inspect.formatPageReport(JSON.stringify({ url: "http://x/", title: "T", logs: [{ level: "error", text: "boom" }], failed: ["x.js"], text: "hello" }));
    expect(report).toContain("Console errors (1)");
    expect(report).toContain("Resources that failed to load (1)");
    expect(report).toContain("Visible text:");
    notItalian(report);
  });

  it("messaggi dell'interfaccia con plurali e funzioni", () => {
    const t = m.i18n.t;
    expect(t.spaces.chats(1)).toBe("1 chat");
    expect(t.spaces.chats(3)).toBe("3 chats");
    expect(t.memory.count(2)).toBe("2 memories");
    expect(t.chat.changes(2)).toBe("2 files changed");
    expect(t.rewind.effects({ files: 2, commands: true, memory: 1 })).toBe(
      "The replies that will be replaced modified 2 files, run commands and changed 1 memory. Do you want to undo these changes too?",
    );
    expect(t.tasks.every(2, "hours", "09:00")).toBe("Every 2 hours");
    expect(t.tasks.every(1, "days", "09:00")).toBe("Every day at 09:00");
    expect(t.telegram.status({ chat: "c", working: true, model: "m", mode: "plan", others: 1 })).toContain("Status: working");
    expect(t.cli.limit(3)).toContain("limit of 3 steps");
  });
});
