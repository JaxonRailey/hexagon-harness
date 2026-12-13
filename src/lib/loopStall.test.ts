import { describe, expect, it } from "vitest";
import type { FileChange, LoopWatch } from "../types";
import { IDLE_TOKENS, observeReply, observeTool, type ToolObservation } from "./loopStall";

function event(name: string, args: object, output: string, extra: Partial<ToolObservation> = {}): ToolObservation {
  return { call: { id: "c", name, arguments: JSON.stringify(args) }, output, error: false, tokens: 100, ...extra };
}
const run = (command: string, output: string, commandStatus: ToolObservation["commandStatus"] = "failed") =>
  event("run_command", { command }, output, { commandStatus });
const change = (before: string, after: string, path = "a.ts"): FileChange =>
  ({ before, after, path, root: "C:/p", turnId: "u", at: 1 });

function series() {
  let state: LoopWatch = {};
  return {
    tool(e: ToolObservation, edit?: FileChange) {
      const observed = observeTool(state, e, edit);
      state = observed.watch;
      return observed;
    },
    write(c: FileChange) {
      return this.tool(event("edit_file", { path: c.path }, "ok", { writtenPath: c.path }), c);
    },
    reply(content: string, tokens: number) {
      const observed = observeReply(state, content, tokens);
      state = observed.watch;
      return observed;
    },
  };
}

describe("stallo nel loop", () => {
  it("riconosce lo stesso errore fra tentativi diversi ignorando orario e durata", () => {
    const s = series();
    for (let i = 1; i <= 6; i++) {
      s.write(change("v" + i, "v" + (i + 1)));
      const step = s.tool(run(i % 2 ? "npm test" : "npx vitest", `Exit code: 1\n\n10:22:0${i} a.ts:42 failed in ${i}.5ms`));
      if (i === 3) expect(step.warn).toBe("failure");
      expect(step.pause).toBe(i === 6 ? "failure" : undefined);
      expect(JSON.stringify(step.watch)).not.toContain("a.ts");
    }
  });

  it("non scambia per stallo un numero decrescente di test falliti", () => {
    const s = series();
    for (let i = 30; i > 0; i--) {
      const result = s.tool(run("npm test", `Codice di uscita: 1\n${i} falliti`));
      expect(result.warn ?? result.pause).toBeUndefined();
      expect(result.watch.failures!.length).toBeLessThanOrEqual(12);
    }
  });

  it("un successo interrompe la sequenza, un rifiuto o uno stop non sono fallimenti", () => {
    const s = series();
    for (let i = 0; i < 10; i++) {
      expect(s.tool(run("test", "errore")).warn).toBeUndefined();
      s.tool(run("test", "ok", "passed"));
      expect(s.tool(run("test", "no", "denied")).pause).toBeUndefined();
      expect(s.tool(run("test", "Command interrupted by the user.")).pause).toBeUndefined();
      expect(s.tool(run("test", "Comando interrotto dall'utente.")).pause).toBeUndefined();
    }
  });

  it("riconosce le inversioni sullo stesso file anche con altre scritture in mezzo", () => {
    const s = series();
    s.write(change("A", "B"));
    s.write(change("B", "A"));
    expect(s.write(change("A", "B")).warn).toBe("reversal");
    s.write(change("B", "C", "altro.ts"));
    expect(s.write(change("B", "A")).pause).toBeUndefined();
    expect(s.write(change("A", "B")).pause).toBe("reversal");
  });

  it("una nuova versione e un controllo riuscito interrompono le inversioni", () => {
    const s = series();
    for (const [a, b] of [["A", "B"], ["B", "A"], ["A", "C"], ["C", "A"]]) {
      expect(s.write(change(a, b)).warn).toBeUndefined();
    }
    s.tool(run("npm test", "ok", "passed"));
    expect(s.write(change("A", "C")).warn).toBeUndefined();
  });

  it("riconosce letture alternate e ignora l'ordine dei campi JSON", () => {
    const s = series();
    for (let i = 0; i < 7; i++) {
      const path = i % 2 ? "a" : "b";
      const step = s.tool(event("read_file", i < 2 ? { path, offset: 1 } : { offset: 1, path }, path));
      expect(step.pause).toBe(i === 6 ? "repeat" : undefined);
    }
  });

  it("letture nuove, controlli riusciti e polling MCP non consumano la soglia di stallo", () => {
    const s = series();
    for (const name of ["read_file", "run_command", "call_tool"]) {
      for (let i = 0; i < 20; i++) {
        const step = s.tool(event(name, {}, name === "read_file" ? String(i) : "ok", {
          tokens: IDLE_TOKENS, commandStatus: name === "run_command" ? "passed" : undefined,
        }));
        expect(step.warn ?? step.pause).toBeUndefined();
      }
    }
  });

  it("il costo elevato richiede più giri senza progressi e un avviso precedente", () => {
    const s = series();
    for (let i = 1; i <= 5; i++) {
      const result = s.reply("Attendi " + i, IDLE_TOKENS / 5);
      expect(result.warn).toBe(i === 3 ? "tokens" : undefined);
      expect(result.pause).toBe(i === 5 ? "tokens" : undefined);
    }
  });

  it("il lavoro testuale nuovo non è stallo anche quando è costoso", () => {
    const s = series();
    for (let i = 0; i < 8; i++) {
      const result = s.reply("testo ".repeat(100) + i, IDLE_TOKENS);
      expect(result.warn ?? result.pause).toBeUndefined();
    }
  });

  it("riconosce una sequenza di due o tre risposte che continua a ripetersi", () => {
    for (const pattern of ["AB", "ABC"]) {
      const s = series();
      const results = [...pattern.repeat(3)].map(letter => s.reply(letter, 100));
      expect(results[pattern.length * 2 - 1].warn).toBe("repeat");
      expect(results.slice(0, -1).every(r => !r.pause)).toBe(true);
      expect(results.at(-1)?.pause).toBe("repeat");
    }
  });

  it("non aggrega errori generici di operazioni diverse", () => {
    const s = series();
    for (let i = 0; i < 10; i++) {
      expect(s.tool(run("comando " + i, "Exit code: 1\n\n(no output)")).warn).toBeUndefined();
      expect(s.tool(event("read_file", { path: String(i) }, "File non trovato", { error: true })).warn).toBeUndefined();
    }
  });
});
