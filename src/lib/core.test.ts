import { describe, expect, it } from "vitest";
import { buildSystemPrompt, estimateTokens, toApiMessages } from "./agent";
import { chunkText, searchDocs, sourcesPrompt, tokenize } from "./knowledge";
import { parseChoice, parseUsage } from "./llm";
import { normalizeMath } from "./markdown";
import { resultText, toolFunctionName, toolFunctionNames } from "./mcp";
import { effective, titleFrom } from "./runner";
import { enabledSkills, parseSkill, setSkillEnabled } from "./skills";
import { SseParser } from "./sse";
import { hasProvider, modelLabel, modelOptions, modelRef, normalizeRef, parseModelRef, resolveModel, setProviderEnabled, type ModelOption } from "./providers";
import { chatDefaults, providerId, safeFileName, validateConfig } from "./storage";
import { lastLine, readableArgs } from "./text";
import { applyEdit } from "./tools";
import type { Assistant, Chat, ChatMessage, KnowledgeDoc, Skill } from "../types";

describe("SseParser", () => {
  it("ricompone eventi spezzati tra più pezzi", () => {
    const p = new SseParser();
    expect(p.feed('data: {"a"')).toEqual([]);
    expect(p.feed(':1}\n\ndata: [DO')).toEqual(['{"a":1}']);
    expect(p.feed("NE]\r\n\r\n")).toEqual(["[DONE]"]);
  });

  it("ignora commenti e restituisce l'ultimo evento alla chiusura", () => {
    const p = new SseParser();
    expect(p.feed(": keep-alive\n\ndata: x\ndata: y")).toEqual([]);
    expect(p.end()).toEqual(["x\ny"]);
  });
});

describe("parseChoice", () => {
  it("legge contenuto e chiamate a strumenti in streaming", () => {
    const d = parseChoice({
      choices: [{ delta: { content: "ciao", tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: '{"pa' } }] } }],
    });
    expect(d).toEqual({ content: "ciao", toolCalls: [{ index: 0, id: "c1", name: "read_file", arguments: '{"pa' }] });
  });

  it("legge il ragionamento nei due nomi usati dai provider", () => {
    expect(parseChoice({ choices: [{ delta: { reasoning_content: "penso" } }] })).toEqual({ reasoning: "penso" });
    expect(parseChoice({ choices: [{ delta: { content: "", reasoning: "penso" } }] })).toEqual({ reasoning: "penso" });
    expect(parseChoice({ choices: [{ delta: { reasoning_content: null, reasoning: null } }] })).toEqual({});
  });

  it("legge una risposta completa non in streaming", () => {
    expect(parseChoice({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] })).toEqual({
      content: "ok",
      finishReason: "stop",
    });
  });
});

describe("anteprima durante la generazione", () => {
  it("prende l'ultima riga non vuota", () => {
    expect(lastLine("prima\n  seconda  \n\n")).toBe("seconda");
    expect(lastLine("")).toBe("");
    expect(lastLine("x".repeat(500))).toHaveLength(200);
  });

  it("rende leggibili gli argomenti ancora incompleti", () => {
    expect(readableArgs('{"content":"a\\n\\tb \\"c\\" \\u00e8')).toBe('{"content":"a\n\tb "c" è');
    expect(readableArgs("C:\\\\new")).toBe("C:\\new");
  });

  it("non rimanda il ragionamento al modello", () => {
    const history: ChatMessage[] = [{ id: "a", role: "assistant", content: "ciao", reasoning: "segreto", createdAt: 0 }];
    expect(JSON.stringify(toApiMessages("s", history))).not.toContain("segreto");
  });
});

describe("token e formule", () => {
  it("legge l'uso dei token comunicato dal provider", () => {
    expect(parseUsage({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })).toEqual({ input: 10, output: 5 });
    expect(parseUsage({ usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 8 } } })).toEqual({ input: 10, output: 5, cached: 8 });
    expect(parseUsage({ usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 0 } })).toEqual({ input: 10, output: 0, cached: 0 });
    expect(parseUsage({ usage: { prompt_tokens: 10, prompt_tokens_details: null } })).toEqual({ input: 10, output: 0 });
    expect(parseUsage({ choices: [{ delta: {} }] })).toBeUndefined();
    expect(parseUsage({ usage: null })).toBeUndefined();
  });

  it("stima i token quando il provider non li comunica", () => {
    expect(estimateTokens("12345678")).toBe(2);
    expect(estimateTokens("")).toBe(0);
  });

  it("converte \\( \\) e \\[ \\] senza toccare il codice", () => {
    expect(normalizeMath("a \\(x^2\\) b")).toBe("a $x^2$ b");
    expect(normalizeMath("\\[\\frac{1}{2}\\]")).toBe("\n$$\n\\frac{1}{2}\n$$\n");
    expect(normalizeMath("`\\(x\\)` e\n```\n\\[y\\]\n```")).toBe("`\\(x\\)` e\n```\n\\[y\\]\n```");
  });
});

describe("validateConfig", () => {
  it("accetta una configurazione completa", () => {
    const { config, errors } = validateConfig({
      provider: { name: "P", baseUrl: "https://x/v1", apiKey: "k" },
      mcpServers: { fs: { command: "npx", args: ["-y", "srv"], env: { A: "1" } } },
    });
    expect(errors).toEqual([]);
    // Il vecchio campo «provider» diventa il primo elemento di «providers».
    expect(config.providers).toEqual([{ id: "default", name: "P", baseUrl: "https://x/v1", apiKey: "k" }]);
    expect(config.mcpServers.fs.args).toEqual(["-y", "srv"]);
  });

  it("legge più provider e assegna id stabili e diversi", () => {
    const { config, errors } = validateConfig({
      providers: [
        { id: "oa", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "a" },
        { name: "Ollama locale", baseUrl: "http://localhost:11434/v1" },
        { id: "oa", name: "Doppio", baseUrl: "https://x/v1" },
      ],
    });
    expect(errors).toEqual([]);
    expect(config.providers.map((p) => p.id)).toEqual(["oa", "ollama-locale", "doppio"]);
    expect(config.providers[1].apiKey).toBe("");
    expect(validateConfig({ providers: {} }).errors).toContain("«providers» deve essere un elenco.");
  });

  it("segnala gli errori in italiano senza bloccare il resto", () => {
    const { config, errors } = validateConfig({
      provider: { baseUrl: 3 },
      mcpServers: { rotto: { args: [] }, ok: { command: "uvx" } },
    });
    expect(errors).toContain("«provider.baseUrl» deve essere un testo.");
    expect(errors).toContain("«mcpServers.rotto» deve avere «command» oppure «url».");
    expect(Object.keys(config.mcpServers)).toEqual(["ok"]);
  });

  it("rifiuta ciò che non è un oggetto", () => {
    expect(validateConfig([]).errors).toHaveLength(1);
  });
});

describe("provider e modelli", () => {
  const config = validateConfig({
    providers: [
      { id: "oa", name: "OpenAI", baseUrl: "https://a/v1" },
      { id: "or", name: "OpenRouter", baseUrl: "https://b/v1" },
      { id: "vuoto", name: "Non configurato", baseUrl: "" },
    ],
  }).config;
  const models: ModelOption[] = [
    { ref: "oa::gpt-4o", id: "gpt-4o", providerId: "oa", providerName: "OpenAI" },
    { ref: "or::openai/gpt-4o", id: "openai/gpt-4o", providerId: "or", providerName: "OpenRouter" },
  ];

  it("separa provider e modello anche se il nome del modello contiene «/»", () => {
    expect(parseModelRef("or::openai/gpt-4o")).toEqual({ providerId: "or", model: "openai/gpt-4o" });
    expect(parseModelRef("gpt-4o")).toEqual({ model: "gpt-4o" });
    expect(modelRef("oa", "gpt-4o")).toBe("oa::gpt-4o");
  });

  it("risolve il provider giusto per ogni modello", () => {
    expect(resolveModel("or::openai/gpt-4o", config, models)?.provider.id).toBe("or");
    expect(resolveModel("or::openai/gpt-4o", config, models)?.model).toBe("openai/gpt-4o");
    // Provider rimosso o senza URL: nessun provider.
    expect(resolveModel("sparito::x", config, models)).toBeNull();
    expect(resolveModel("vuoto::x", config, models)).toBeNull();
    expect(resolveModel("", config, models)).toBeNull();
  });

  it("i riferimenti del vecchio formato restano validi", () => {
    expect(resolveModel("openai/gpt-4o", config, models)?.provider.id).toBe("or");
    // Modello non in elenco: il primo provider configurato.
    expect(resolveModel("altro", config, models)?.provider.id).toBe("oa");
    expect(normalizeRef("openai/gpt-4o", models)).toBe("or::openai/gpt-4o");
    expect(normalizeRef("sconosciuto", models)).toBe("sconosciuto");
  });

  it("mostra il provider solo quando ce n'è più di uno", () => {
    expect(modelLabel("or::openai/gpt-4o", config)).toBe("openai/gpt-4o · OpenRouter");
    const single = validateConfig({ providers: [{ id: "oa", name: "OpenAI", baseUrl: "https://a/v1" }] }).config;
    expect(modelLabel("oa::gpt-4o", single)).toBe("gpt-4o");
    expect(hasProvider(single)).toBe(true);
    expect(hasProvider(validateConfig({}).config)).toBe(false);
  });

  it("switch dei provider: uno spento non dà modelli, nemmeno come ripiego", () => {
    const off = { ...config, providers: setProviderEnabled(config.providers, "or", false) };
    expect(off.providers.find((p) => p.id === "or")?.disabled).toBe(true);
    // Riacceso, il campo sparisce: config.json resta pulito.
    expect(setProviderEnabled(off.providers, "or", true).find((p) => p.id === "or")).toEqual({ id: "or", name: "OpenRouter", baseUrl: "https://b/v1", apiKey: "" });
    expect(resolveModel("or::openai/gpt-4o", off, models)).toBeNull();
    expect(resolveModel("oa::gpt-4o", off, models)?.provider.id).toBe("oa");
    // Riferimento vecchio senza provider: il ripiego salta il provider spento.
    const firstOff = { ...config, providers: setProviderEnabled(config.providers, "oa", false) };
    expect(resolveModel("altro", firstOff, [])?.provider.id).toBe("or");
    // Con un solo provider attivo niente gruppi né «· provider», tranne per un modello del provider spento.
    expect(modelOptions([models[0]], off)).toEqual([{ value: "oa::gpt-4o", label: "gpt-4o", group: undefined }]);
    expect(modelLabel("oa::gpt-4o", off)).toBe("gpt-4o");
    expect(modelLabel("or::openai/gpt-4o", off)).toBe("openai/gpt-4o · OpenRouter");
    // Tutti spenti: nessun provider da usare.
    const none = { ...off, providers: setProviderEnabled(off.providers, "oa", false) };
    expect(hasProvider(none)).toBe(false);
  });

  it("valida «disabled» dei provider", () => {
    const ok = validateConfig({ providers: [{ id: "a", name: "A", baseUrl: "https://a/v1", disabled: true }, { id: "b", baseUrl: "https://b/v1", disabled: false }] });
    expect(ok.errors).toEqual([]);
    expect(ok.config.providers[0].disabled).toBe(true);
    expect("disabled" in ok.config.providers[1]).toBe(false);
    expect(validateConfig({ providers: [{ id: "a", baseUrl: "https://a/v1", disabled: "sì" }] }).errors.length).toBe(1);
  });

  it("con più provider raggruppa i modelli sotto il nome del provider", () => {
    const mixed: ModelOption[] = [models[1], models[0], { ref: "or::b", id: "b", providerId: "or", providerName: "OpenRouter" }];
    expect(modelOptions(mixed, config)).toEqual([
      { value: "oa::gpt-4o", label: "gpt-4o", group: "OpenAI" },
      { value: "or::openai/gpt-4o", label: "openai/gpt-4o", group: "OpenRouter" },
      { value: "or::b", label: "b", group: "OpenRouter" },
    ]);
    const single = validateConfig({ providers: [{ id: "oa", name: "OpenAI", baseUrl: "https://a/v1" }] }).config;
    expect(modelOptions([models[0]], single)).toEqual([{ value: "oa::gpt-4o", label: "gpt-4o", group: undefined }]);
  });

  it("propone gli id dei nuovi provider senza duplicati", () => {
    expect(providerId("Mistral AI", [])).toBe("mistral-ai");
    expect(providerId("", ["provider"])).toBe("provider-2");
  });
});

describe("knowledge", () => {
  it("divide il testo in parti sovrapposte", () => {
    const text = Array.from({ length: 60 }, (_, i) => `Frase numero ${i} sul tema.`).join(" ");
    const chunks = chunkText(text, 300, 50);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((c) => c.text.length <= 300)).toBe(true);
    expect(chunks.map((c) => c.i)).toEqual(chunks.map((_, i) => i));
  });

  it("normalizza accenti e scarta le parole vuote", () => {
    expect(tokenize("La città è più bella")).toEqual(["citta", "bella"]);
  });

  it("trova le parti pertinenti e le numera", () => {
    const doc: KnowledgeDoc = {
      id: "d1", name: "ricette.md", size: 1, addedAt: 0,
      chunks: [
        { i: 0, text: "La carbonara si prepara con guanciale, uova e pecorino." },
        { i: 1, text: "Il tiramisù richiede mascarpone e caffè." },
        { i: 2, text: "Il guanciale va rosolato senza olio." },
      ],
    };
    const found = searchDocs([doc], "come cucinare il guanciale?");
    expect(found.map((s) => s.chunk).sort()).toEqual([0, 2]);
    expect(found[0].n).toBe(1);
    expect(sourcesPrompt(found)).toContain("[1] ricette.md");
    expect(searchDocs([doc], "zzz")).toEqual([]);
  });
});

describe("predefiniti delle nuove chat", () => {
  it("memoria accesa e auto approvazione spenta se non indicate", () => {
    expect(chatDefaults({})).toEqual({ memory: undefined, approval: undefined });
    expect(chatDefaults({ memoryDefault: false, autoApproveDefault: true })).toEqual({ memory: false, approval: "auto" });
    expect(chatDefaults({ memoryDefault: true, autoApproveDefault: false })).toEqual({ memory: undefined, approval: undefined });
  });
  it("valida memoryDefault e autoApproveDefault", () => {
    const ok = validateConfig({ memoryDefault: false, autoApproveDefault: true });
    expect(ok.errors).toEqual([]);
    expect([ok.config.memoryDefault, ok.config.autoApproveDefault]).toEqual([false, true]);
    expect(validateConfig({ memoryDefault: "no", autoApproveDefault: 1 }).errors.length).toBe(2);
  });
});

describe("switch delle skill", () => {
  const skills = [parseSkill("---\nname: A\n---\nx", "a"), parseSkill("---\nname: B\n---\ny", "b")];
  it("una skill spenta non arriva al modello e config.json resta pulito", () => {
    const off = setSkillEnabled(undefined, "a", false);
    expect(off).toEqual(["a"]);
    expect(enabledSkills(skills, { disabledSkills: off }).map((s) => s.folder)).toEqual(["b"]);
    expect(setSkillEnabled(off, "a", true)).toBeUndefined();
    expect(setSkillEnabled(off, "a", false)).toEqual(["a"]);
    expect(enabledSkills(skills, {})).toBe(skills);
  });
  it("valida disabledSkills", () => {
    expect(validateConfig({ disabledSkills: ["a", "a"] }).config.disabledSkills).toEqual(["a"]);
    expect(validateConfig({ disabledSkills: "a" }).errors.length).toBe(1);
  });
});

describe("parseSkill", () => {
  it("legge frontmatter e corpo", () => {
    const s = parseSkill("---\nname: pdf\ndescription: >-\n  Lavora con\n  i PDF\n---\n\n# Istruzioni\nUsa pdf.js", "cartella");
    expect(s).toEqual({ name: "pdf", description: "Lavora con i PDF", body: "# Istruzioni\nUsa pdf.js", folder: "cartella" });
  });

  it("usa il nome della cartella se manca il frontmatter", () => {
    const s = parseSkill("Solo testo", "mia-skill");
    expect(s.name).toBe("mia-skill");
    expect(s.body).toBe("Solo testo");
  });

  it("gestisce BOM, CRLF e valori tra virgolette", () => {
    const s = parseSkill('\uFEFF---\r\nname: "x"\r\ndescription: \'desc\'\r\n---\r\ncorpo', "f");
    expect([s.name, s.description, s.body]).toEqual(["x", "desc", "corpo"]);
  });
});

describe("applyEdit", () => {
  it("sostituisce un testo univoco", () => {
    expect(applyEdit("a b c", "b", "X")).toBe("a X c");
  });
  it("rifiuta testo assente o ripetuto", () => {
    expect(() => applyEdit("a b", "z", "X")).toThrow(/non trovato/);
    expect(() => applyEdit("b b", "b", "X")).toThrow(/più volte/);
  });
});

describe("mcp", () => {
  it("crea nomi di funzione validi", () => {
    expect(toolFunctionName("file system", "read.file")).toBe("mcp__file_system__read_file");
    expect(toolFunctionName("a".repeat(50), "b".repeat(50))).toHaveLength(64);
  });
  it("distingue gli strumenti che darebbero lo stesso nome", () => {
    const tools = [
      { server: "fs", tool: "read.file" },
      { server: "fs", tool: "read_file" },
      { server: "a", tool: "b__c" },
      { server: "a__b", tool: "c" },
      { server: "s".repeat(60), tool: "primo" },
      { server: "s".repeat(60), tool: "secondo" },
      { server: "fs", tool: "list" },
      { server: "fs", tool: "list" },
      { server: "fs", tool: "write" },
    ];
    const names = toolFunctionNames(tools);
    expect(new Set(names).size).toBe(tools.length);
    for (const name of names) expect(name).toMatch(/^mcp__[A-Za-z0-9_-]{1,59}$/);
    // Chi non ha doppioni tiene il nome di sempre.
    expect(names.at(-1)).toBe("mcp__fs__write");
    // I nomi non dipendono dall'ordine in cui rispondono i server.
    const distinct = tools.slice(0, 6);
    expect(toolFunctionNames([...distinct].reverse()).reverse()).toEqual(toolFunctionNames(distinct));
  });
  it("estrae il testo dal risultato", () => {
    expect(resultText({ content: [{ type: "text", text: "uno" }, { type: "text", text: "due" }] })).toEqual({ text: "uno\ndue", isError: false });
    expect(resultText({ content: [], isError: true }).isError).toBe(true);
  });
});

describe("agent", () => {
  const msg = (m: Partial<ChatMessage>): ChatMessage => ({ id: "x", role: "user", content: "", createdAt: 0, ...m });

  it("completa le chiamate a strumenti rimaste senza risposta", () => {
    const api = toApiMessages("sys", [
      msg({ role: "user", content: "ciao" }),
      msg({ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "list_files", arguments: "" }, { id: "c2", name: "read_file", arguments: "{}" }] }),
      msg({ role: "tool", toolCallId: "c1", content: "a.txt" }),
      msg({ role: "assistant", content: "", error: "Interrotto" }),
    ]);
    expect(api.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool"]);
    expect(api[3]).toEqual({ role: "tool", tool_call_id: "c2", content: "Operazione interrotta." });
    expect(api[4]).toEqual({ role: "tool", tool_call_id: "c1", content: "a.txt" });
  });

  it("compone il system prompt nell'ordine previsto", () => {
    const prompt = buildSystemPrompt({
      systemPrompt: "Sei un revisore.",
      agentsFiles: [{ path: "C:\\p\\AGENTS.md", content: "Usa il tu." }],
      workspace: "C:\\p",
      ctx: { skills: [{ name: "pdf", description: "PDF", body: "", folder: "pdf" }] },
      now: new Date(2026, 9, 16),
    });
    const order = ["Sei un revisore.", "AGENTS.md", "Cartella di lavoro", "Skill disponibili", "2026"];
    const positions = order.map((s) => prompt.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });
});

describe("runner", () => {
  const skills: Skill[] = [
    { name: "a", description: "", body: "", folder: "a" },
    { name: "b", description: "", body: "", folder: "b" },
  ];
  const chat: Chat = { id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0 };
  const assistant: Assistant = {
    id: "a", name: "A", systemPrompt: "", workspace: "C:\\a", skills: ["b"], mcpServers: ["s2", "rimosso"],
    knowledgeId: "k1", createdAt: 0, updatedAt: 0,
  };

  it("senza assistente usa tutte le skill e tutti i server", () => {
    const eff = effective({ ...chat, knowledgeId: "k2" }, undefined, skills, ["s1", "s2"]);
    expect(eff.skills).toHaveLength(2);
    expect(eff.mcpServers).toEqual(["s1", "s2"]);
    expect(eff.knowledgeId).toBe("k2");
  });

  it("con un assistente usa le sue scelte e la cartella della chat prevale", () => {
    const eff = effective({ ...chat, workspace: "C:\\chat" }, assistant, skills, ["s1", "s2"]);
    expect(eff.skills.map((s) => s.name)).toEqual(["b"]);
    expect(eff.mcpServers).toEqual(["s2"]);
    expect(eff.workspace).toBe("C:\\chat");
  });

  it("usa una sola knowledge: quella della chat, altrimenti quella dell'assistente", () => {
    expect(effective(chat, assistant, skills, []).knowledgeId).toBe("k1");
    expect(effective({ ...chat, knowledgeId: "k2" }, assistant, skills, []).knowledgeId).toBe("k2");
    expect(effective({ ...chat, knowledgeId: "" }, assistant, skills, []).knowledgeId).toBeUndefined();
    expect(effective(chat, undefined, skills, []).knowledgeId).toBeUndefined();
  });

  it("rende sicuri i nomi dei file della knowledge", () => {
    expect(safeFileName('a:b/c\\d?.pdf')).toBe("a_b_c_d_.pdf");
    expect(safeFileName("nota. ")).toBe("nota");
    expect(safeFileName("???")).toBe("___");
  });

  it("ricava il titolo dal primo messaggio", () => {
    expect(titleFrom("  ciao\n mondo ")).toBe("ciao mondo");
    expect(titleFrom("x".repeat(80))).toHaveLength(58);
  });
});
