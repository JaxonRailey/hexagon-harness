import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, Chat, ConfirmRequest } from "../types";

// File finti: chiave "<root>::<percorso>" (root "" = cartella dati).
const files = new Map<string, string>();
const key = (root: string | null, path: string) => `${root ?? ""}::${path}`;
// File che esistono ma non si leggono (non UTF-8, troppo grandi).
const unreadable = new Set<string>();
// Byte veri dei file illeggibili (per la lettura in un'altra codifica).
const raw = new Map<string, Uint8Array>();
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    findAgentsMd: async () => [],
    read: async (root: string | null, path: string) => {
      if (unreadable.has(key(root, path))) throw "Il file non è testo (UTF-8)";
      return files.get(key(root, path)) ?? null;
    },
    write: async (root: string | null, path: string, content: string) => void files.set(key(root, path), content),
    remove: async (root: string | null, path: string) => void files.delete(key(root, path)),
    readBytes: async (root: string | null, path: string) => {
      const b = raw.get(key(root, path));
      if (!b) throw new Error("File non trovato");
      return b;
    },
    list: async () => [],
  }),
}));
// Modello finto: al primo passaggio chiama lo strumento indicato, poi risponde.
let call: { name: string; args: Record<string, unknown> } | null = null;
const systems: string[] = [];
const toolNames: string[][] = [];
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat(_p: unknown, body: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }) {
    systems.push(String(body.messages[0].content));
    toolNames.push((body.tools ?? []).map((t) => t.function.name));
    const answered = body.messages.some((m) => m.role === "tool");
    if (call && !answered) {
      yield { toolCalls: [{ index: 0, id: "c1", name: call.name, arguments: JSON.stringify(call.args) }] };
      yield { finishReason: "tool_calls" };
      return;
    }
    yield { content: "Fatto.", finishReason: "stop" };
  },
}));

const mem = await import("./memory");
const { sendMessage } = await import("./runner");
const { Toolbox } = await import("./tools");

const PROJECT = "C:/progetto";
const baseConfig: AppConfig = { providers: [], mcpServers: {} };
const chat = (patch: Partial<Chat> = {}): Chat => ({ id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0, ...patch });

async function send(o: { chat?: Chat; config?: AppConfig; confirm?: (r: ConfirmRequest) => Promise<boolean>; task?: boolean }) {
  return sendMessage({
    chat: o.chat ?? chat({ workspace: PROJECT }),
    text: "ciao",
    provider: { id: "p", name: "p", baseUrl: "http://x", apiKey: "" },
    model: "m",
    config: o.config ?? baseConfig,
    skills: [],
    mcpNames: [],
    confirm: o.confirm ?? (async () => true),
    signal: new AbortController().signal,
    onUpdate() {},
    task: o.task ? { id: "t", name: "Attività" } : undefined,
  });
}

beforeEach(() => {
  files.clear();
  unreadable.clear();
  raw.clear();
  call = null;
  systems.length = 0;
  toolNames.length = 0;
});

describe("MEMORY.md", () => {
  it("aggiunge, sostituisce e cancella solo le righe dell'elenco", () => {
    let md = mem.addMemory(null, "Preferisce risposte brevi");
    expect(md).toBe("# Memoria di Hexagon\n\n- Preferisce risposte brevi\n");
    const hand = md.replace("\n\n", "\n\nNota scritta a mano.\n\n") + "\n## Altro\nTesto libero\n";
    md = mem.addMemory(hand, "Usa TypeScript");
    expect(md).toContain("Nota scritta a mano.");
    expect(md).toContain("## Altro\nTesto libero");
    expect(mem.memoryItems(md)).toEqual(["Preferisce risposte brevi", "Usa TypeScript"]);
    md = mem.replaceMemory(md, "usa typescript", "Usa TypeScript 5 con strict");
    md = mem.removeMemory(md, "Preferisce risposte brevi");
    expect(mem.memoryItems(md)).toEqual(["Usa TypeScript 5 con strict"]);
    expect(md).toContain("Testo libero");
  });

  it("errori chiari per testi vuoti, lunghi, ripetuti o non trovati", () => {
    const md = mem.addMemory(mem.addMemory(null, "A uno"), "A due");
    expect(() => mem.addMemory(md, "  ")).toThrow(/vuoto/);
    expect(() => mem.addMemory(md, "x".repeat(301))).toThrow(/troppo lungo/);
    expect(() => mem.addMemory(md, "a UNO")).toThrow(/c'è già/);
    expect(() => mem.removeMemory(md, "Non c'è")).toThrow(/non trovato/);
    const dup = md + "- A uno\n";
    expect(() => mem.removeMemory(dup, "A uno")).toThrow(/Più ricordi/);
  });

  it("nel prompt entrano i più recenti entro il limite", () => {
    const items = Array.from({ length: 50 }, (_, i) => `ricordo numero ${i} `.repeat(10));
    const { items: shown, truncated } = mem.promptItems(items, 2000);
    expect(truncated).toBe(true);
    expect(shown.at(-1)).toBe(items.at(-1));
    expect(shown.join("").length).toBeLessThanOrEqual(2000);
  });
});

describe("turno con la memoria", () => {
  it("il modello riceve i ricordi globali e del progetto, non quelli di altre cartelle", async () => {
    files.set(key(null, "MEMORY.md"), "- Si chiama Mario\n");
    files.set(key(PROJECT, "MEMORY.md"), "- Usa Postgres\n");
    files.set(key("C:/altro", "MEMORY.md"), "- Segreto di un altro progetto\n");
    await send({});
    expect(systems[0]).toContain("Si chiama Mario");
    expect(systems[0]).toContain("Usa Postgres");
    expect(systems[0]).not.toContain("altro progetto");
    expect(toolNames[0]).toEqual(expect.arrayContaining(["remember", "forget"]));
  });

  it("remember salva, registra la modifica e si annulla", async () => {
    files.set(key(PROJECT, "MEMORY.md"), "# Progetto\n\n- Usa Postgres\n");
    call = { name: "remember", args: { text: "Usa Postgres 16", scope: "project", replaces: "Usa Postgres" } };
    const out = await send({});
    expect(mem.memoryItems(files.get(key(PROJECT, "MEMORY.md"))!)).toEqual(["Usa Postgres 16"]);
    const turnId = out.messages[0].id;
    expect(mem.turnMemoryChanges(out, turnId)).toMatchObject([{ action: "update", scope: "project", previous: "Usa Postgres", text: "Usa Postgres 16" }]);
    const undone = await mem.undoMemoryTurn(out, turnId, async () => true);
    expect(files.get(key(PROJECT, "MEMORY.md"))).toBe("# Progetto\n\n- Usa Postgres\n");
    expect(undone?.memoryChanges?.every((c) => c.undone)).toBe(true);
  });

  it("annullare un file creato nel turno lo toglie; un file cambiato dopo chiede prima", async () => {
    call = { name: "remember", args: { text: "Preferisce il tu", scope: "global" } };
    const out = await send({});
    const turnId = out.messages[0].id;
    files.set(key(null, "MEMORY.md"), files.get(key(null, "MEMORY.md")) + "- Aggiunto a mano\n");
    expect(await mem.undoMemoryTurn(out, turnId, async () => false)).toBeNull();
    expect(files.has(key(null, "MEMORY.md"))).toBe(true);
    await mem.undoMemoryTurn(out, turnId, async () => true);
    expect(files.has(key(null, "MEMORY.md"))).toBe(false);
  });

  it("«Chiedi prima»: conferma sempre; un rifiuto non cambia nulla", async () => {
    call = { name: "remember", args: { text: "Preferisce il tu", scope: "global" } };
    const asked: ConfirmRequest[] = [];
    const out = await send({ config: { ...baseConfig, memoryConfirm: true }, confirm: async (r) => (asked.push(r), false) });
    expect(asked).toMatchObject([{ kind: "memory", action: "add", scope: "global", text: "Preferisce il tu" }]);
    expect(files.has(key(null, "MEMORY.md"))).toBe(false);
    expect(out.memoryChanges ?? []).toHaveLength(0);
    // Senza l'opzione nessuna domanda.
    asked.length = 0;
    await send({ confirm: async (r) => (asked.push(r), true) });
    expect(asked).toHaveLength(0);
    expect(files.has(key(null, "MEMORY.md"))).toBe(true);
  });

  it("«Chiedi prima» vale anche per write_file sul MEMORY.md del progetto", async () => {
    call = { name: "write_file", args: { path: "MEMORY.md", content: "- Scritto direttamente\n" } };
    const asked: ConfirmRequest[] = [];
    await send({ config: { ...baseConfig, memoryConfirm: true }, confirm: async (r) => (asked.push(r), false) });
    expect(asked).toMatchObject([{ kind: "write", path: "MEMORY.md", memory: true }]);
    expect(files.has(key(PROJECT, "MEMORY.md"))).toBe(false);
  });

  it("in Plan la conferma si chiede sempre", async () => {
    call = { name: "remember", args: { text: "Preferisce il tu", scope: "global" } };
    const asked: ConfirmRequest[] = [];
    await send({ chat: chat({ mode: "plan" }), confirm: async (r) => (asked.push(r), true) });
    expect(asked).toHaveLength(1);
  });

  it("senza cartella niente memoria del progetto", async () => {
    call = { name: "remember", args: { text: "X", scope: "project" } };
    const out = await send({ chat: chat() });
    expect(out.messages.find((m) => m.role === "tool")?.content).toMatch(/non ha una cartella/);
  });

  it("attività pianificate e funzionalità spenta: niente strumenti", async () => {
    files.set(key(null, "MEMORY.md"), "- Si chiama Mario\n");
    await send({ task: true });
    expect(systems[0]).toContain("Si chiama Mario");
    expect(toolNames[0]).not.toContain("remember");
    await send({ config: { ...baseConfig, features: { memory: false } } });
    expect(systems[1]).not.toContain("Si chiama Mario");
    expect(toolNames[1]).not.toContain("remember");
    // Spenta solo in questa chat.
    await send({ chat: chat({ workspace: PROJECT, memory: false }) });
    expect(systems[2]).not.toContain("Si chiama Mario");
    expect(toolNames[2]).not.toContain("remember");
  });

  it("i sotto-agenti non ricevono gli strumenti", () => {
    const tb = new Toolbox({ skills: [], mcpServers: [], knowledge: [], confirm: async () => true, memory: undefined });
    expect(tb.names()).not.toContain("remember");
  });
});

describe("MEMORY.md illeggibile", () => {
  const old = "- Ricordo da non perdere\n";
  const lock = () => {
    files.set(key(null, "MEMORY.md"), old);
    unreadable.add(key(null, "MEMORY.md"));
  };

  it("il turno parte, ma remember non sovrascrive il file e spiega il motivo", async () => {
    lock();
    call = { name: "remember", args: { text: "Nuovo", scope: "global" } };
    const out = await send({});
    expect(files.get(key(null, "MEMORY.md"))).toBe(old);
    expect(out.memoryChanges ?? []).toHaveLength(0);
    expect(out.messages.find((m) => m.role === "tool")?.content).toMatch(/non si può leggere.*UTF-8/);
    expect(out.messages.at(-1)?.content).toBe("Fatto.");
  });

  it("annulla non tocca il file", async () => {
    call = { name: "remember", args: { text: "Preferisce il tu", scope: "global" } };
    const out = await send({});
    lock();
    await expect(mem.undoMemoryTurn(out, out.messages[0].id, async () => true)).rejects.toThrow(/non si può leggere/);
    expect(files.get(key(null, "MEMORY.md"))).toBe(old);
  });
});

describe("MEMORY.md in un'altra codifica", () => {
  const save = (bytes: number[]) => {
    files.set(key(null, "MEMORY.md"), "");
    unreadable.add(key(null, "MEMORY.md"));
    raw.set(key(null, "MEMORY.md"), Uint8Array.from(bytes));
  };
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  // "- Città\n- perché\n" salvato in ANSI (Windows-1252): à = E0, é = E9.
  const ansi = [...ascii("- Citt"), 0xe0, 10, ...ascii("- perch"), 0xe9, 10];

  it("ANSI: i ricordi arrivano al modello e alla prima modifica il file diventa UTF-8", async () => {
    save(ansi);
    call = { name: "remember", args: { text: "Nuovo", scope: "global" } };
    const out = await send({});
    expect(systems.at(-1)).toContain("Città");
    expect(systems.at(-1)).toContain("perché");
    expect(files.get(key(null, "MEMORY.md"))).toBe("- Città\n- perché\n- Nuovo\n");
    expect(out.messages[0].notice).toBeUndefined();
  });

  it("UTF-16 di Blocco note (con BOM)", async () => {
    const text = "- Ciao à\n";
    save([0xff, 0xfe, ...[...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
    expect(await mem.readMemory(null)).toBe(text);
  });

  const utf8 = (text: string) => [...new TextEncoder().encode(text)];

  it("UTF-8 con righe aggiunte in ANSI: ogni riga nella sua codifica", async () => {
    save([0xef, 0xbb, 0xbf, ...utf8("- Città\r\n- perché 😀\r\n"), ...ascii("- Niccol"), 0xf2, 13, 10]);
    expect(await mem.readMemory(null)).toBe("- Città\r\n- perché 😀\r\n- Niccolò\r\n");
  });

  it("le due codifiche sulla stessa riga: errore, il file non si tocca", async () => {
    // Come un'aggiunta in ANSI a un file che non finiva con l'a capo.
    save([...utf8("- Città"), ...ascii(" Niccol"), 0xf2, 10]);
    call = { name: "remember", args: { text: "Nuovo", scope: "global" } };
    const out = await send({});
    expect(files.get(key(null, "MEMORY.md"))).toBe("");
    expect(out.memoryChanges ?? []).toHaveLength(0);
    expect(out.messages[0].notice).toMatch(/non si può leggere/);
  });

  it("se il problema è un altro (file troppo grande, binario) resta un errore", async () => {
    save(ascii("- Testo UTF-8 valido\n"));
    await expect(mem.readMemory(null)).rejects.toThrow(/non si può leggere/);
    save([0x2d, 0x20, 0xe0, 0x00, 0x01]);
    await expect(mem.readMemory(null)).rejects.toThrow(/non si può leggere/);
  });
});

describe("avviso in chat", () => {
  it("se la memoria non si legge lo dice sul messaggio, senza mandarlo al modello", async () => {
    files.set(key(null, "MEMORY.md"), "x");
    unreadable.add(key(null, "MEMORY.md"));
    raw.delete(key(null, "MEMORY.md"));
    call = null;
    const out = await send({});
    expect(out.messages[0].notice).toMatch(/^Memoria globale non usata in questa risposta\. MEMORY\.md non si può leggere/);
    expect(systems.at(-1)).not.toContain("non usata");
    expect(out.messages.at(-1)?.content).toBe("Fatto.");
  });

  it("con la memoria leggibile nessun avviso", async () => {
    call = null;
    expect((await send({})).messages[0].notice).toBeUndefined();
  });
});
