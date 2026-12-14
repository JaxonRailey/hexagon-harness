import { describe, expect, it } from "vitest";
import type { Chat, ChatMessage, FileChange, Snapshot } from "../types";
import { buildSystemPrompt, estimateRequest, toApiMessages } from "./agent";
import { formatResult, tail, timeoutSeconds } from "./commands";
import { activeToken, applyTemplate, fuzzyFilter, insertToken, parseMentions, parseSlash, parseSwitch } from "./composer";
import { compactBoundary, contextFill } from "./context";
import { parseModels } from "./llm";
import { validateConfig } from "./storage";
import { parseAsk, Toolbox, type AskQuestion } from "./tools";
import { formatPageReport, pageUrl } from "./inspect";
import { planUndo, turnSnapshot, turnsFrom, undoableCount } from "./undo";

const msg = (m: Partial<ChatMessage>): ChatMessage => ({ id: Math.random().toString(36), role: "user", content: "", createdAt: 0, ...m });
const confirm = async () => true;

describe("immagini", () => {
  const images = new Map([["images/c/a.png", "data:image/png;base64,AAAA"], ["images/c/shot.png", "data:image/png;base64,BBBB"]]);
  const img = (file: string) => ({ file, name: file, mime: "image/png" });

  it("le immagini dell'utente diventano parti image_url", () => {
    const api = toApiMessages("S", [msg({ role: "user", content: "Cosa vedi?", images: [img("images/c/a.png")] })], undefined, images);
    expect(api[1]).toEqual({
      role: "user",
      content: [{ type: "text", text: "Cosa vedi?" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
    });
    // Immagine non caricata (file mancante): resta solo il testo.
    expect(toApiMessages("S", [msg({ role: "user", content: "x", images: [img("images/c/manca.png")] })], undefined, images)[1].content).toBe("x");
  });

  it("le immagini degli strumenti arrivano dopo tutti i risultati, in un messaggio dell'utente", () => {
    const history = [
      msg({ role: "user", content: "Controlla la pagina" }),
      msg({ role: "assistant", content: "", toolCalls: [{ id: "a", name: "inspect_page", arguments: "{}" }, { id: "b", name: "read_file", arguments: "{}" }] }),
      msg({ role: "tool", toolCallId: "a", toolName: "inspect_page", content: "ok", images: [img("images/c/shot.png")] }),
      msg({ role: "tool", toolCallId: "b", toolName: "read_file", content: "testo" }),
    ];
    const roles = toApiMessages("S", history, undefined, images).map((m) => m.role);
    expect(roles).toEqual(["system", "user", "assistant", "tool", "tool", "user"]);
  });

  it("nella stima dei token un'immagine vale un numero fisso, non la lunghezza del base64", () => {
    const big = "data:image/png;base64," + "A".repeat(400_000);
    const n = estimateRequest([{ role: "user", content: [{ type: "image_url", image_url: { url: big } }] }]);
    expect(n).toBeLessThan(1100);
  });
});

describe("inspect_page", () => {
  const base = { workspace: "C:\\progetto", skills: [], mcpServers: [], knowledge: [], confirm: async () => true };

  it("c'è solo con una cartella e quando l'app lo permette, anche in Plan", async () => {
    const inspectPage = async (path: string, screenshot: boolean) => ({ text: `${path}|${screenshot}` });
    expect(new Toolbox({ ...base, inspectPage }).names()).toContain("inspect_page");
    expect(new Toolbox({ ...base, mode: "plan", inspectPage }).names()).toContain("inspect_page");
    expect(new Toolbox({ ...base }).names()).not.toContain("inspect_page");
    expect(new Toolbox({ ...base, workspace: undefined, inspectPage }).names()).not.toContain("inspect_page");
    const tb = new Toolbox({ ...base, inspectPage });
    expect((await tb.run("inspect_page", JSON.stringify({ path: "docs/a.html", screenshot: false }))).output).toBe("docs/a.html|false");
    expect((await tb.run("inspect_page", "{}")).output).toBe("|true");
    expect((await tb.run("inspect_page", JSON.stringify({ path: "../fuori.html" }))).error).toBe(true);
  });

  it("il rapporto mette in evidenza errori e risorse mancanti", () => {
    const text = formatPageReport(JSON.stringify({
      url: "http://127.0.0.1:5500/", title: "Prova", text: "Ciao", viewport: [1280, 800], pageHeight: 900,
      logs: [{ level: "error", text: "x is not defined (app.js:3:1)" }, { level: "warn", text: "deprecato" }, { level: "log", text: "pronto" }],
      failed: ["http://127.0.0.1:5500/logo.png (404)"],
    }));
    expect(text).toContain("Errori della console (1):\n- x is not defined");
    expect(text).toContain("Risorse non caricate (1):\n- http://127.0.0.1:5500/logo.png (404)");
    expect(text).toContain("Avvisi della console (1)");
    expect(text).toContain("Testo visibile:\nCiao");
    expect(formatPageReport(null)).toContain("non ha finito di caricarsi");
    expect(pageUrl(5500, "/le mie pagine/caffè.html")).toBe("http://127.0.0.1:5500/le%20mie%20pagine/caff%C3%A8.html");
    expect(pageUrl(5501, "")).toBe("http://127.0.0.1:5501/");
  });
});

describe("modalità Plan / Build", () => {
  const base = { workspace: "C:\\progetto", skills: [], mcpServers: [], knowledge: [], confirm };

  it("in Plan il modello può solo leggere", () => {
    const names = new Toolbox({ ...base, mode: "plan", allowCommands: true }).names();
    expect(names).toEqual(expect.arrayContaining(["list_files", "read_file", "search_files"]));
    expect(names).not.toContain("write_file");
    expect(names).not.toContain("edit_file");
    expect(names).not.toContain("run_command");
  });

  it("in Build ci sono scritture e comandi, se abilitati", () => {
    expect(new Toolbox({ ...base, allowCommands: true }).names()).toEqual(expect.arrayContaining(["write_file", "edit_file", "run_command"]));
    expect(new Toolbox({ ...base, allowCommands: false }).names()).not.toContain("run_command");
    expect(new Toolbox({ ...base, workspace: undefined, allowCommands: true }).names()).toEqual([]);
  });

  it("in Plan il modello fa domande con risposte suggerite, solo se qualcuno può rispondere", async () => {
    let asked: AskQuestion | undefined;
    const askUser = async (q: AskQuestion) => {
      asked = q;
      return "Desktop";
    };
    const plan = new Toolbox({ ...base, mode: "plan", askUser });
    expect(plan.names()).toContain("ask_user");
    expect(new Toolbox({ ...base, askUser }).names()).toContain("ask_user");
    expect(new Toolbox({ ...base, mode: "loop", askUser }).names()).toContain("ask_user");
    // Attività pianificate: nessuno risponde, quindi niente domande.
    expect(new Toolbox({ ...base, mode: "plan" }).names()).not.toContain("ask_user");

    const res = await plan.run("ask_user", JSON.stringify({ question: "Piattaforma?", options: ["Web", "Desktop", "Web", ""] }));
    expect(res).toEqual({ output: "Risposta dell'utente: Desktop", error: false });
    expect(asked).toEqual({ question: "Piattaforma?", options: ["Web", "Desktop"] });
    expect(parseAsk({ question: "Q", options: [{ label: "A" }, "B"] }).options).toEqual(["A", "B"]);
    expect((await plan.run("ask_user", "{}")).error).toBe(true);

    const prompt = buildSystemPrompt({ agentsFiles: [], mode: "plan", canAsk: true, ctx: { skills: [] } });
    expect(prompt).toContain("una sola domanda alla volta");
    expect(buildSystemPrompt({ agentsFiles: [], mode: "plan", ctx: { skills: [] } })).not.toContain("ask_user");
  });

  it("il system prompt mette prima le istruzioni globali e spiega la modalità", () => {
    const prompt = buildSystemPrompt({
      globalPrompt: "Rispondi sempre in italiano.",
      systemPrompt: "Sei un revisore.",
      agentsFiles: [],
      workspace: "C:\\p",
      mode: "plan",
      canRunCommands: true,
      ctx: { skills: [] },
    });
    expect(prompt.indexOf("Rispondi sempre")).toBeLessThan(prompt.indexOf("Sei un revisore"));
    expect(prompt).toContain("Modalità Plan");
    expect(prompt).not.toContain("run_command");
    expect(prompt).not.toContain("write_file");
    const build = buildSystemPrompt({ agentsFiles: [], workspace: "C:\\p", canRunCommands: true, ctx: { skills: [] } });
    expect(build).toContain("run_command");
    expect(build.startsWith("Sei un assistente AI")).toBe(true);
  });
});

describe("annulla modifiche", () => {
  const change = (c: Partial<FileChange>): FileChange => ({ turnId: "t", root: "C:\\p", path: "a.txt", before: "v0", after: "v1", at: 1, ...c });
  const key = (path: string) => `C:\\p\u0000${path}`;

  it("torna al contenuto precedente alla prima modifica del turno", () => {
    const steps = planUndo(
      [change({ before: "v0", after: "v1", at: 1 }), change({ before: "v1", after: "v2", at: 2 }), change({ path: "nuovo.md", before: null, after: "x", at: 3 })],
      new Map([[key("a.txt"), "v2"], [key("nuovo.md"), "x"]]),
    );
    expect(steps).toEqual([
      { root: "C:\\p", path: "a.txt", restore: "v0", conflict: false },
      { root: "C:\\p", path: "nuovo.md", restore: null, conflict: false },
    ]);
  });

  it("segnala i file cambiati dopo la modifica", () => {
    const [step] = planUndo([change({})], new Map([[key("a.txt"), "modificato a mano"]]));
    expect(step.conflict).toBe(true);
    const [gone] = planUndo([change({})], new Map([[key("a.txt"), null]]));
    expect(gone.conflict).toBe(true);
  });

  it("con un'istantanea il turno si annulla anche senza scritture, insieme ai turni successivi", () => {
    const snap = (s: Partial<Snapshot>): Snapshot => ({ id: "s", turnId: "u1", root: "C:\\p", at: 5, command: "npm install", files: 3, complete: true, ...s });
    const chat: Chat = {
      id: "c", title: "", createdAt: 0, updatedAt: 0,
      messages: [msg({ id: "u1" }), msg({ id: "a1", role: "assistant" }), msg({ id: "u2" }), msg({ id: "u3" })],
      changes: [change({ turnId: "u2" })],
      snapshots: [snap({}), snap({ id: "grande", turnId: "u3", complete: false })],
    };
    expect(undoableCount(chat, "u1")).toBe(1);
    expect(undoableCount(chat, "u2")).toBe(1);
    // Cartella troppo grande: niente istantanea utilizzabile.
    expect(turnSnapshot(chat, "u3")).toBeUndefined();
    expect(undoableCount(chat, "u3")).toBe(0);
    expect(turnsFrom(chat, "u2")).toEqual(["u2", "u3"]);
    expect(turnsFrom(chat, "manca")).toEqual(["manca"]);
  });
});

describe("composer: @file e /comandi", () => {
  it("riconosce la parola sotto il cursore", () => {
    expect(activeToken("guarda @src/ma", 14)).toEqual({ kind: "@", query: "src/ma", start: 7 });
    expect(activeToken("/comp", 5)).toEqual({ kind: "/", query: "comp", start: 0 });
    expect(activeToken("testo /non", 10)).toBeNull();
    expect(activeToken("email@esempio", 13)).toBeNull();
  });

  it("inserisce il suggerimento al posto della parola", () => {
    expect(insertToken("leggi @sr e poi", 9, 6, "@src/main.ts")).toEqual({ text: "leggi @src/main.ts e poi", caret: 19 });
    expect(insertToken("/co", 3, 0, "/compact")).toEqual({ text: "/compact ", caret: 9 });
  });

  it("estrae menzioni e comandi", () => {
    expect(parseMentions("confronta @a.ts e @src/b.ts, poi @a.ts")).toEqual(["a.ts", "src/b.ts"]);
    expect(parseMentions("scrivi a mario@esempio.it")).toEqual([]);
    expect(parseSlash("/model gpt-4o mini")).toEqual({ name: "model", args: "gpt-4o mini" });
    expect(parseSlash("  /Plan ")).toEqual({ name: "plan", args: "" });
    expect(parseSlash("ciao /plan")).toBeNull();
    // /autoapprove, /memory, /multiagent: on, off o niente (inverte); altro non vale.
    expect(parseSwitch("on", false)).toBe(true);
    expect(parseSwitch(" OFF ", true)).toBe(false);
    expect(parseSwitch("", true)).toBe(false);
    expect(parseSwitch("", false)).toBe(true);
    expect(parseSwitch("forse", false)).toBeNull();
  });

  it("applica gli argomenti ai comandi personalizzati", () => {
    expect(applyTemplate("Scrivi i test per $ARGUMENTS.", "utils.ts")).toBe("Scrivi i test per utils.ts.");
    expect(applyTemplate("Rivedi il codice.", "src/")).toBe("Rivedi il codice.\n\nsrc/");
    expect(applyTemplate("Rivedi il codice.", "")).toBe("Rivedi il codice.");
  });

  it("filtra i suggerimenti mettendo prima le corrispondenze migliori", () => {
    const files = ["src/lib/agent.ts", "src/App.tsx", "README.md", "src/lib/storage.ts"];
    expect(fuzzyFilter(files, "agent", (f) => f)[0]).toBe("src/lib/agent.ts");
    expect(fuzzyFilter(files, "slst", (f) => f)).toEqual(["src/lib/storage.ts"]);
    expect(fuzzyFilter(files, "", (f) => f, 2)).toHaveLength(2);
  });
});

describe("contesto e compattazione", () => {
  it("invia il riassunto al posto dei messaggi che copre e allega i file", () => {
    const history = [
      msg({ id: "u1", content: "vecchio" }),
      msg({ id: "a1", role: "assistant", content: "risposta vecchia" }),
      msg({ id: "u2", content: "nuovo", attachments: [{ path: "a.ts", content: "codice" }] }),
    ];
    const api = toApiMessages("sys", history, { text: "Riassunto.", upToId: "a1", at: 0 });
    expect(api.map((m) => m.role)).toEqual(["system", "system", "user"]);
    expect(api[1].content).toContain("Riassunto.");
    expect(api[2].content).toBe('nuovo\n\n<file path="a.ts">\ncodice\n</file>');
  });

  it("taglia prima di un messaggio dell'utente, lasciando interi i più recenti", () => {
    const messages = ["user", "assistant", "tool", "assistant", "user", "assistant", "user", "assistant", "user", "assistant"]
      .map((role) => msg({ role: role as ChatMessage["role"] }));
    expect(compactBoundary(messages, 6)).toBe(3);
    expect(compactBoundary(messages.slice(0, 4), 6)).toBe(-1);
  });

  it("calcola il riempimento dal dato dell'ultima risposta", () => {
    const chat: Chat = {
      id: "c", title: "", createdAt: 0, updatedAt: 0,
      messages: [msg({}), msg({ role: "assistant", createdAt: 10, usage: { input: 900, output: 10, context: 500 } })],
    };
    expect(contextFill(chat, 1000)).toEqual({ used: 500, ratio: 0.5 });
    expect(contextFill({ ...chat, summary: { text: "", upToId: "x", at: 20 } }, 1000)).toBeNull();
    expect(contextFill({ ...chat, messages: [] }, 1000)).toBeNull();
  });

  it("legge la finestra di contesto dei modelli quando il provider la comunica", () => {
    expect(parseModels({ data: [{ id: "b", context_length: 200000 }, { id: "a" }, "c"] })).toEqual([
      { id: "a", context: undefined },
      { id: "b", context: 200000 },
      { id: "c" },
    ]);
  });
});

describe("comandi da terminale", () => {
  it("limita il timeout", () => {
    expect(timeoutSeconds(undefined)).toBe(120);
    expect(timeoutSeconds(30)).toBe(30);
    expect(timeoutSeconds(5000)).toBe(600);
    expect(timeoutSeconds(-1)).toBe(120);
  });

  it("riporta codice di uscita, timeout e output finale", () => {
    expect(formatResult({ output: "ok\n", code: 0, timedOut: false, aborted: false }, 120)).toBe("Codice di uscita: 0\n\nok\n");
    expect(formatResult({ output: "", code: null, timedOut: true, aborted: false }, 5)).toContain("dopo 5 s (timeout)");
    expect(tail("abcdef", 3)).toBe("[… 3 caratteri iniziali omessi]\ndef");
  });
});

describe("configurazione", () => {
  it("valida i nuovi campi", () => {
    const { config, errors } = validateConfig({ systemPrompt: "Ciao", allowCommands: false, contextWindow: 32000.4 });
    expect(errors).toEqual([]);
    expect([config.systemPrompt, config.allowCommands, config.contextWindow]).toEqual(["Ciao", false, 32000]);
    expect(validateConfig({ allowCommands: "sì", contextWindow: -5 }).errors).toHaveLength(2);
  });
});
