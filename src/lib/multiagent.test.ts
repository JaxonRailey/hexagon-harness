import { describe, expect, it } from "vitest";
import type { ChatMessage, MultiRun, SubTask } from "../types";
import { buildSystemPrompt } from "./agent";
import { inArea, normalizeArea, overlaps } from "./areas";
import { activityOf, agentTrace, MAX_PARALLEL, nextRunnable, parsePlan, reviewBrief, runMulti, taskBrief, type MultiDeps } from "./multiagent";
import { Toolbox } from "./tools";

const plan = (tasks: object[], extra: object = {}) => "```json\n" + JSON.stringify({ parallel: true, tasks, ...extra }) + "\n```";
const task = (id: string, area: string[], status: SubTask["status"] = "waiting"): SubTask => ({ id, title: id, instructions: "fai", area, status });

describe("piano del coordinatore", () => {
  it("legge il JSON anche in mezzo al testo e scarta le parti non valide", () => {
    const p = parsePlan("Ecco il piano:\n" + plan([
      { title: "API", instructions: "Aggiungi l'endpoint", area: ["src/api/"], context: "usa express" },
      { title: "Pagina", instructions: "Crea la pagina", area: "src/pages/home.tsx" },
      { title: "", instructions: "senza titolo" },
      { title: "Fuori", instructions: "x", area: ["../altro", "C:/Windows", "/etc", "docs/"] },
    ], { contracts: "La funzione si chiama getUser" }) + "\nFine.");
    expect(p?.parallel).toBe(true);
    expect(p?.contracts).toBe("La funzione si chiama getUser");
    expect(p?.tasks.map((t) => t.title)).toEqual(["API", "Pagina", "Fuori"]);
    expect(p?.tasks[1].area).toEqual(["src/pages/home.tsx"]);
    // Niente percorsi che escono dalla cartella o assoluti.
    expect(p?.tasks[2].area).toEqual(["docs/"]);
  });

  it("parallel:false, una sola parte valida o JSON rotto", () => {
    expect(parsePlan('{"parallel": false}')).toEqual({ parallel: false, tasks: [] });
    expect(parsePlan(plan([{ title: "Solo", instructions: "uno" }]))?.parallel).toBe(false);
    expect(parsePlan("non so")).toBeNull();
    expect(parsePlan('{"parallel": true, "tasks": [')).toBeNull();
  });

  it("al massimo 6 parti", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ title: `T${i}`, instructions: "x", area: [`f${i}.ts`] }));
    expect(parsePlan(plan(many))?.tasks).toHaveLength(6);
  });
});

describe("aree separate", () => {
  it("normalizza e confronta in modo prudente", () => {
    expect(normalizeArea(".\\Src\\App\\")).toBe("src/app");
    expect(overlaps(["src/app"], ["src/app/main.ts"])).toBe(true);
    expect(overlaps(["SRC/a.ts"], ["src/a.ts"])).toBe(true);
    expect(overlaps(["src/app"], ["src/application.ts"])).toBe(false);
    expect(overlaps(["docs/"], ["src/"])).toBe(false);
    expect(overlaps([], ["src/"])).toBe(false);
    expect(overlaps(["."], ["src/a.ts"])).toBe(true);
  });

  it("un percorso è nell'area solo se ci sta davvero", () => {
    expect(inArea("src/app/x.ts", ["src/app/"])).toBe(true);
    expect(inArea("src\\app\\x.ts", ["src/app"])).toBe(true);
    expect(inArea("src/app/../secret.ts", ["src/app"])).toBe(false);
    expect(inArea("src/other.ts", ["src/app"])).toBe(false);
    expect(inArea("a.ts", [])).toBe(false);
  });

  it("lo scheduler non avvia mai insieme aree sovrapposte e rispetta il limite", () => {
    const tasks = [task("a", ["src/"]), task("b", ["src/x.ts"]), task("c", ["docs/"]), task("d", []), task("e", []), task("f", ["test/"])];
    expect(nextRunnable(tasks).map((t) => t.id)).toEqual(["a", "c", "d", "e"]);
    tasks[0].status = "running";
    tasks[2].status = "done";
    // b tocca a (in corso): resta in attesa anche se c'è posto.
    expect(nextRunnable(tasks).map((t) => t.id)).toEqual(["d", "e", "f"]);
    tasks[0].status = "done";
    expect(nextRunnable(tasks).map((t) => t.id)[0]).toBe("b");
    expect(MAX_PARALLEL).toBe(4);
  });

  it("le scritture fuori area sono rifiutate prima della conferma", async () => {
    let asked = 0;
    const tb = new Toolbox({
      workspace: "C:\\progetto", skills: [], mcpServers: [], knowledge: [],
      confirm: async () => { asked++; return false; },
      writeScope: ["src/a.ts"],
    });
    const out = await tb.run("write_file", JSON.stringify({ path: "src/b.ts", content: "x" }));
    expect(out.error).toBe(true);
    expect(out.output).toContain("fuori dalla tua area");
    expect(asked).toBe(0);
    // Nella propria area si arriva alla conferma (qui rifiutata).
    const inside = await tb.run("write_file", JSON.stringify({ path: "src/a.ts", content: "x" }));
    expect(inside.output).toContain("rifiutato");
    expect(asked).toBe(1);
    const readOnly = new Toolbox({ workspace: "C:\\progetto", skills: [], mcpServers: [], knowledge: [], confirm: async () => true, writeScope: [] });
    expect((await readOnly.run("write_file", JSON.stringify({ path: "a.ts", content: "x" }))).output).toContain("sola lettura");
  });
});

describe("prompt degli agenti", () => {
  const base = { agentsFiles: [], workspace: "C:\\progetto", ctx: { skills: [] }, canRunCommands: true };

  it("il coordinatore legge soltanto e risponde in JSON", () => {
    const p = buildSystemPrompt({ ...base, coordinator: true });
    expect(p).toContain("## Coordinatore");
    expect(p).not.toContain("write_file");
    expect(p).not.toContain("run_command");
    expect(p).not.toContain("## Modalità Plan");
  });

  it("l'agente conosce la sua area e le regole comuni; il revisore esegue i test", () => {
    const a = buildSystemPrompt({ ...base, canRunCommands: false, agent: { title: "API", area: ["src/api/"], contracts: "getUser(id)" } });
    expect(a).toContain("«src/api/»");
    expect(a).toContain("getUser(id)");
    expect(a).toContain("massimo 5 righe");
    expect(buildSystemPrompt({ ...base, reviewer: true })).toContain("run_command");
  });

  it("brief del compito e del revisore: solo l'essenziale", () => {
    const t = { ...task("x", ["src/a.ts"]), title: "Parte A", context: "il file esiste già" };
    const b = taskBrief(t, "Richiesta grande");
    expect(b).toContain("## Il tuo compito: Parte A");
    expect(b).toContain("il file esiste già");
    expect(b).toContain("Richiesta grande");
    const run: MultiRun = { status: "reviewing", startedAt: 0, contracts: "regola", tasks: [{ ...t, status: "done", result: "Fatto A" }, { ...task("y", []), status: "error", error: "timeout" }] };
    const r = reviewBrief(run, "Richiesta grande", (x) => (x.id === "x" ? ["src/a.ts"] : []));
    expect(r).toContain("File modificati: src/a.ts");
    expect(r).toContain("Resoconto:\nFatto A");
    expect(r).toContain("Errore: timeout");
    expect(r).toContain("regola");
  });
});

describe("descrizione del lavoro in corso", () => {
  it("descrive ogni tipo di strumento", () => {
    expect(activityOf("read_file", '{"path":"a.ts"}')).toBe("Legge a.ts");
    expect(activityOf("load_skill", '{"name":"ricette"}')).toBe("Carica la skill ricette");
    expect(activityOf("search_knowledge", '{"query":"uova"}')).toBe("Cerca nella knowledge «uova»");
    expect(activityOf("mcp__github__search__code", "{}")).toBe("github · search__code");
    expect(activityOf("strumento_ignoto", "{}")).toBe("strumento_ignoto");
  });

  it("legge i campi già arrivati da argomenti incompleti", () => {
    expect(activityOf("write_file", '{"path":"src/a.ts","content":"riga')).toBe("Modifica src/a.ts");
    expect(activityOf("run_command", '{"command":"npm te')).toBe("$ npm te");
  });

  it("riassume passaggi e testo di un agente", () => {
    const base = { id: "x", createdAt: 0 };
    const messages: ChatMessage[] = [
      { ...base, role: "user", content: "fai" },
      { ...base, role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", arguments: '{"path":"a.ts"}' }] },
      { ...base, role: "tool", content: "testo del file" },
      { ...base, role: "assistant", content: "", reasoning: "valuto" },
    ];
    expect(agentTrace(messages)).toEqual({ steps: ["Legge a.ts"], text: "valuto" });
    messages[3] = { ...base, role: "assistant", content: "", toolCalls: [{ id: "2", name: "write_file", arguments: '{"content":"a\\nb' }] };
    expect(agentTrace(messages).text).toBe('{"content":"a\nb');
  });
});

describe("flusso con più agenti", () => {
  const twoTasks = plan([
    { title: "A", instructions: "a", area: ["a.ts"] },
    { title: "B", instructions: "b", area: ["b.ts"] },
  ]);

  it("conserva i passaggi di un agente, non il testo già finito nel resoconto", async () => {
    const { d, runs } = deps({
      runTask: async (_t, _s, onTrace) => {
        onTrace("Legge a.ts", { steps: ["Legge a.ts"], text: "scrivo" });
        return "fatto";
      },
    });
    await runMulti(d, new AbortController().signal);
    const running = runs.find((r) => r.tasks.some((x) => x.activity));
    expect(running?.tasks.find((x) => x.activity)?.trace?.text).toBe("scrivo");
    const end = runs[runs.length - 1].tasks[0];
    expect(end.activity).toBeUndefined();
    expect(end.trace).toEqual({ steps: ["Legge a.ts"], text: "" });
  });

  function deps(over: Partial<MultiDeps> = {}) {
    const log: string[] = [];
    const runs: MultiRun[] = [];
    const d: MultiDeps = {
      analyze: async () => twoTasks,
      propose: async () => true,
      runTask: async (t) => {
        log.push(`task:${t.title}`);
        return `fatto ${t.title}`;
      },
      review: async () => void log.push("review"),
      single: async () => void log.push("single"),
      onUpdate: (r) => runs.push(r),
      ...over,
    };
    return { d, log, runs };
  }

  it("accetta: agenti in parallelo e poi il revisore", async () => {
    let active = 0;
    let peak = 0;
    const { d, log, runs } = deps({
      runTask: async (t) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        log.push(`task:${t.title}`);
        return `fatto ${t.title}`;
      },
    });
    const run = await runMulti(d, new AbortController().signal);
    expect(run.status).toBe("done");
    expect(peak).toBe(2);
    expect(log.at(-1)).toBe("review");
    expect(run.tasks.map((t) => [t.status, t.result])).toEqual([["done", "fatto A"], ["done", "fatto B"]]);
    expect(runs.map((r) => r.status)).toContain("proposal");
    expect(run.reviewer?.status).toBe("done");
  });

  it("rifiuta: un solo agente come un invio normale", async () => {
    const { d, log } = deps({ propose: async () => false });
    const run = await runMulti(d, new AbortController().signal);
    expect(run).toMatchObject({ status: "single", singleReason: "declined", tasks: [] });
    expect(log).toEqual(["single"]);
  });

  it("niente da parallelizzare: agente singolo, senza proposta", async () => {
    let proposed = false;
    const { d, log } = deps({ analyze: async () => '{"parallel": false}', propose: async () => (proposed = true) });
    const run = await runMulti(d, new AbortController().signal);
    expect(run).toMatchObject({ status: "single", singleReason: "notParallel" });
    expect(proposed).toBe(false);
    expect(log).toEqual(["single"]);
  });

  it("JSON non valido: un secondo tentativo, poi agente singolo", async () => {
    const calls: (string | undefined)[] = [];
    const { d, log } = deps({ analyze: async (_s, correction) => (calls.push(correction), "boh") });
    expect((await runMulti(d, new AbortController().signal)).status).toBe("single");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("JSON");
    expect(log).toEqual(["single"]);
  });

  it("un agente in errore: gli altri finiscono, il revisore parte, esito parziale", async () => {
    const { d, log } = deps({
      runTask: async (t) => {
        if (t.title === "A") throw new Error("Limite di richieste");
        log.push(`task:${t.title}`);
        return "ok";
      },
    });
    const run = await runMulti(d, new AbortController().signal);
    expect(run.status).toBe("partial");
    expect(run.tasks[0]).toMatchObject({ status: "error", error: "Limite di richieste" });
    expect(log).toEqual(["task:B", "review"]);
  });

  it("tutti in errore: nessun revisore", async () => {
    const { d, log } = deps({ runTask: async () => { throw new Error("no"); } });
    const run = await runMulti(d, new AbortController().signal);
    expect(run.status).toBe("error");
    expect(log).not.toContain("review");
  });

  it("annullamento a metà: risultati parziali, niente revisore", async () => {
    const ctrl = new AbortController();
    const three = plan([
      { title: "A", instructions: "a", area: ["x/"] },
      { title: "B", instructions: "b", area: ["x/b.ts"] },
      { title: "C", instructions: "c", area: ["c.ts"] },
    ]);
    const { d, log } = deps({
      analyze: async () => three,
      runTask: (t, signal) =>
        t.title === "C"
          ? Promise.resolve("fatto C")
          : new Promise((resolve, reject) => {
              signal.addEventListener("abort", () => reject(new DOMException("Interrotto", "AbortError")));
              setTimeout(() => ctrl.abort(), 20);
              void resolve;
            }),
    });
    const run = await runMulti(d, ctrl.signal);
    expect(run.status).toBe("cancelled");
    // C era finito; A interrotto; B (area dentro quella di A) non era mai partito.
    expect(run.tasks.map((t) => t.status)).toEqual(["cancelled", "cancelled", "done"]);
    expect(run.tasks[1].startedAt).toBeUndefined();
    expect(log).not.toContain("review");
  });

  it("annullamento durante la proposta: nessun agente parte", async () => {
    const ctrl = new AbortController();
    const { d, log } = deps({
      propose: () => new Promise((_r, reject) => {
        ctrl.abort();
        reject(new DOMException("Interrotto", "AbortError"));
      }),
    });
    const run = await runMulti(d, ctrl.signal);
    expect(run.status).toBe("cancelled");
    expect(log).toEqual([]);
  });
});

describe("x-routed-via", () => {
  it("si legge come testo semplice e corto", async () => {
    const { parseRoutedVia } = await import("./llm");
    expect(parseRoutedVia("mistral/mistral-small-latest")).toBe("mistral/mistral-small-latest");
    expect(parseRoutedVia("  groq\n llama-3 \u0007 ")).toBe("groq llama-3");
    expect(parseRoutedVia("")).toBeUndefined();
    expect(parseRoutedVia(null)).toBeUndefined();
    expect(parseRoutedVia("x".repeat(500))).toHaveLength(120);
  });
});
