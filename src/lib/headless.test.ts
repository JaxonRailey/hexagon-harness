import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../types";
import type { TurnOptions } from "./agent";
import { errorText, EXIT, formatArgs, progressPrinter, redact, RETRY_DELAYS, runHeadless, type HeadlessDeps, type HeadlessJob } from "./headless";
import { ProviderError, StreamError } from "./llm";

const CONFIG = JSON.stringify({
  providers: [{ id: "mock", name: "Mock", baseUrl: "http://127.0.0.1:1/v1", apiKey: "sk-segretissima-123" }],
  defaultModel: "mock::m",
  mcpServers: {},
});

const job = (over: Partial<HeadlessJob> = {}): HeadlessJob => ({ prompt: "fai il compito", cwd: "C:\\progetto", yes: true, maxTurns: 100, ...over });

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) } };
}

function reply(over: Partial<ChatMessage> = {}): ChatMessage {
  return { id: Math.random().toString(36), role: "assistant", content: "", createdAt: 0, ...over };
}

/** runTurn finto: ogni chiamata usa il passo successivo dello scenario. */
function deps(steps: ((o: TurnOptions) => Promise<ChatMessage[]>)[], config: string | null = CONFIG) {
  const calls: TurnOptions[] = [];
  const sleeps: number[] = [];
  const d: HeadlessDeps = {
    readConfig: async () => config,
    findAgents: async () => [],
    runTurn: async (o) => {
      calls.push(o);
      const step = steps[calls.length - 1];
      if (!step) throw new Error("runTurn chiamato troppe volte");
      return step(o);
    },
    sleep: async (ms) => void sleeps.push(ms),
  };
  return { d, calls, sleeps };
}

describe("runHeadless", () => {
  it("esce con 0 e stampa la risposta finale su stdout", async () => {
    const { d, calls } = deps([async (o) => [...o.history, reply({ content: "Fatto: test verdi.\n\n" })]]);
    const { out, io: x } = io();
    expect(await runHeadless(job(), x, d)).toBe(EXIT.ok);
    expect(out.join("")).toBe("Fatto: test verdi.\n");
    expect(calls[0].history[0].content).toBe("fai il compito");
    expect(calls[0].system).toContain("Modalità non interattiva");
    expect(calls[0].system).toContain("C:\\progetto");
    expect(calls[0].maxSteps).toBe(100);
    expect(calls[0].toolbox.names()).toEqual(expect.arrayContaining(["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command"]));
    expect(calls[0].toolbox.names()).not.toContain("remember");
  });

  it("con --yes approva da solo le scritture, senza fermarsi", async () => {
    const { d } = deps([
      async (o) => {
        const res = await o.toolbox.run("write_file", JSON.stringify({ path: "nuovo.txt", content: "ciao" }));
        expect(res).toEqual({ output: "File creato: nuovo.txt", error: false });
        expect(o.signal.aborted).toBe(false);
        return [...o.history, reply({ content: "scritto" })];
      },
    ]);
    const { err, io: x } = io();
    expect(await runHeadless(job({ yes: true }), x, d)).toBe(EXIT.ok);
    expect(err.join("")).not.toContain("conferma");
  });

  it("senza --yes una conferma termina con 4 invece di aspettare", async () => {
    const { d } = deps([
      async (o) => {
        const res = await o.toolbox.run("write_file", JSON.stringify({ path: "a.txt", content: "x" }));
        expect(res.output).toContain("rifiutato");
        expect(o.signal.aborted).toBe(true);
        return [...o.history, reply({ error: "Generazione interrotta." })];
      },
    ]);
    const { err, io: x } = io();
    expect(await runHeadless(job({ yes: false }), x, d)).toBe(EXIT.needsHuman);
    expect(err.join("")).toContain("serve una conferma per modificare «a.txt»");
    expect(err.join("")).toContain("--yes");
  });

  it("un comando distruttivo termina con 4 anche con --yes, senza essere eseguito", async () => {
    const { d } = deps([
      async (o) => {
        const res = await o.toolbox.run("run_command", JSON.stringify({ command: "git reset --hard" }));
        expect(res.output).toContain("rifiutato");
        expect(o.signal.aborted).toBe(true);
        return [...o.history, reply({ error: "Generazione interrotta." })];
      },
    ]);
    const { err, io: x } = io();
    expect(await runHeadless(job({ yes: true }), x, d)).toBe(EXIT.needsHuman);
    expect(err.join("")).toContain("«git reset --hard»");
    expect(err.join("")).toContain("--yes non lo approva");
  });

  it("riprova al massimo 3 volte un 429 e poi stampa la risposta originale del provider", async () => {
    const body = '{"error":{"message":"Rate limit reached for requests","type":"rate_limit_exceeded","code":"429"}}';
    const fail = async (o: TurnOptions) => {
      o.onError?.(new ProviderError("Errore 429: Rate limit reached for requests.", 429, body));
      return [...o.history, reply({ error: "Errore 429", errorKind: "retry" })];
    };
    const { d, calls, sleeps } = deps([fail, fail, fail, fail]);
    const { out, err, io: x } = io();
    expect(await runHeadless(job(), x, d)).toBe(EXIT.error);
    expect(calls).toHaveLength(4);
    expect(sleeps).toEqual(RETRY_DELAYS);
    expect(out).toEqual([]);
    const log = err.join("");
    expect(log).toContain("HTTP 429");
    expect(log.trimEnd().endsWith(body)).toBe(true);
  });

  it("dopo un errore temporaneo riparte dal punto raggiunto, senza la risposta fallita", async () => {
    const done = reply({ toolCalls: [{ id: "c1", name: "list_files", arguments: "{}" }] });
    const result: ChatMessage = { id: "r1", role: "tool", toolCallId: "c1", toolName: "list_files", content: "a.txt", createdAt: 0 };
    const { d, calls } = deps([
      async (o) => {
        o.onError?.(new Error("error sending request"));
        return [...o.history, done, result, reply({ error: "rete", errorKind: "retry" })];
      },
      async (o) => [...o.history, reply({ content: "finito" })],
    ]);
    const { out, io: x } = io();
    expect(await runHeadless(job({ maxTurns: 10 }), x, d)).toBe(EXIT.ok);
    expect(calls[1].history.map((m) => m.id)).toEqual([calls[0].history[0].id, done.id, "r1"]);
    expect(calls[1].maxSteps).toBe(9);
    expect(out.join("")).toBe("finito\n");
  });

  it("un errore non temporaneo (chiave sbagliata) esce subito con 1", async () => {
    const { d, calls } = deps([
      async (o) => {
        o.onError?.(new ProviderError("Errore 401", 401, '{"error":{"message":"Incorrect API key provided: sk-segretissima-123"}}'));
        return [...o.history, reply({ error: "Errore 401" })];
      },
    ]);
    const { err, io: x } = io();
    expect(await runHeadless(job(), x, d)).toBe(EXIT.error);
    expect(calls).toHaveLength(1);
    expect(err.join("")).toContain("Incorrect API key provided: ***");
    expect(err.join("")).not.toContain("sk-segretissima-123");
  });

  it("al limite di passaggi esce con 3", async () => {
    const { d, calls } = deps([async (o) => [...o.history, reply({ error: "limite", errorKind: "limit" })]]);
    const { err, io: x } = io();
    expect(await runHeadless(job({ maxTurns: 7 }), x, d)).toBe(EXIT.limit);
    expect(calls[0].maxSteps).toBe(7);
    expect(err.join("")).toContain("limite di 7 passaggi");
  });

  it("senza configurazione o modello esce con 1", async () => {
    expect(await runHeadless(job(), io().io, deps([], null).d)).toBe(EXIT.error);
    expect(await runHeadless(job(), io().io, deps([], "{").d)).toBe(EXIT.error);
    const noModel = JSON.stringify({ providers: [], mcpServers: {} });
    const { err, io: x } = io();
    expect(await runHeadless(job(), x, deps([], noModel).d)).toBe(EXIT.error);
    expect(err.join("")).toContain("modello predefinito");
  });

  it("modello predefinito di un provider spento: lo dice ed esce con 1", async () => {
    const cfg = JSON.stringify({
      providers: [{ id: "p", name: "Spento", baseUrl: "http://127.0.0.1:1/v1", apiKey: "k", disabled: true }],
      defaultModel: "p::m",
      mcpServers: {},
    });
    const { err, io: x } = io();
    expect(await runHeadless(job(), x, deps([], cfg).d)).toBe(EXIT.error);
    expect(err.join("")).toContain("«Spento» del modello predefinito è disattivato");
  });
});

describe("output", () => {
  it("stampa testo intermedio, chiamate ed esiti una volta sola", () => {
    const { err, io: x } = io();
    const print = progressPrinter(x, 1);
    const user: ChatMessage = { id: "u", role: "user", content: "x", createdAt: 0 };
    const a = reply({ id: "a", content: "Leggo il file.", toolCalls: [{ id: "c", name: "read_file", arguments: '{"path":"a.txt"}' }] });
    const running: ChatMessage = { id: "t", role: "tool", toolCallId: "c", toolName: "read_file", content: "", running: true, createdAt: 0 };
    print([user, a, running]);
    print([user, a, { ...running, running: undefined, content: "contenuto" }]);
    print([user, a, { ...running, running: undefined, content: "contenuto" }]);
    expect(err).toEqual(["Leggo il file.\n", '[strumento] read_file {"path":"a.txt"}\n', "[esito] contenuto\n"]);
  });

  it("accorcia gli argomenti lunghi e nasconde la chiave", () => {
    expect(formatArgs(JSON.stringify({ path: "a", content: "x".repeat(500) }))).toContain("caratteri omessi");
    expect(formatArgs("non json")).toBe("non json");
    expect(redact("key sk-segretissima-123 qui", "sk-segretissima-123")).toBe("key *** qui");
    expect(redact("niente", "")).toBe("niente");
  });

  it("riporta l'errore del provider senza riscriverlo", () => {
    const raw = '{"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}';
    expect(errorText(new ProviderError("Errore 429: quota", 429, raw), "")).toBe(`hexagon: errore del provider (HTTP 429):\n${raw}`);
    const stream = '{"error":{"message":"Overloaded","code":529}}';
    expect(errorText(new StreamError("Overloaded", stream), "")).toContain(stream);
    expect(errorText(new Error("usage limit reached"), "")).toBe("usage limit reached");
  });
});
