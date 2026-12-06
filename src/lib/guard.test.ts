import { beforeEach, expect, it, vi } from "vitest";

// Il divieto di riscrivere un file non letto, nei turni interi (il meccanismo è provato in files.test.ts).
let files: Record<string, string> = {};
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    findAgentsMd: async () => [],
    read: async (_r: unknown, p: string) => files[p] ?? null,
    write: async (_r: unknown, p: string, t: string) => void (files[p] = t),
  }),
}));
type Step = [string, object] | string;
let steps: Step[] = [];
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat() {
    const s = steps.shift() ?? "Fine.";
    if (typeof s === "string") yield { content: s };
    else yield { toolCalls: [{ index: 0, id: `c${steps.length}`, name: s[0], arguments: JSON.stringify(s[1]) }] };
  },
}));

const { sendMessage, sendMultiMessage } = await import("./runner");
const options = (patch: object = {}) => ({
  chat: { id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0, workspace: "C:/p" }, text: "vai",
  provider: { id: "p", name: "p", baseUrl: "http://x", apiKey: "" }, model: "m", config: { providers: [], mcpServers: {}, contextWindow: 8000 },
  skills: [], mcpNames: [], confirm: async () => true, signal: new AbortController().signal, onUpdate() {}, ...patch,
});
const read = (path: string): Step => ["read_file", { path }];
const write = (path: string): Step => ["write_file", { path, content: "nuovo" }];

beforeEach(() => {
  files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.ts`, "x".repeat(6000)]));
});

it("con il contesto quasi pieno un file letto molti passaggi fa, accorciato, va riletto prima di riscriverlo", async () => {
  const reads = Array.from({ length: 12 }, (_, i) => read(`f${i}.ts`));
  steps = [...reads, write("f0.ts"), write("f11.ts")];
  await sendMessage(options());
  expect(files["f0.ts"]).not.toBe("nuovo");
  expect(files["f11.ts"]).toBe("nuovo");
  steps = [...reads, read("f0.ts"), write("f0.ts")];
  await sendMessage(options());
  expect(files["f0.ts"]).toBe("nuovo");
});

it("un allegato del messaggio si può riscrivere subito, ma non dal revisore, che non lo riceve", async () => {
  const attachments = [{ path: "f0.ts", content: files["f0.ts"] }];
  steps = [write("f0.ts")];
  await sendMessage(options({ attachments }));
  expect(files["f0.ts"]).toBe("nuovo");

  files["f0.ts"] = "x".repeat(6000);
  const task = (f: string) => ({ title: f, instructions: f, area: [f] });
  steps = [JSON.stringify({ parallel: true, tasks: [task("a.ts"), task("b.ts")] })];
  await sendMultiMessage({
    ...options({ attachments }),
    propose: async () => {
      steps = ["Fatto a.", "Fatto b.", write("f0.ts"), "Fine."];
      return true;
    },
  });
  expect(files["f0.ts"]).not.toBe("nuovo");
});
