import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = { inBackground: vi.fn(), notify: vi.fn() };
vi.mock("./backend", () => ({ backend: async () => fake }));

const { approvalText, notifyIfAway, setNotificationsEnabled, shortText } = await import("./notify");
const { validateConfig } = await import("./storage");

describe("notifiche", () => {
  beforeEach(() => {
    fake.inBackground.mockReset();
    fake.notify.mockReset();
    setNotificationsEnabled(true);
  });

  it("partono solo se l'app non è in primo piano", async () => {
    fake.inBackground.mockResolvedValue(false);
    await notifyIfAway("Titolo", "testo");
    expect(fake.notify).not.toHaveBeenCalled();

    fake.inBackground.mockResolvedValue(true);
    await notifyIfAway("Titolo", "testo");
    expect(fake.notify).toHaveBeenCalledWith("Titolo", "testo");
  });

  it("si possono disattivare e non bloccano il lavoro se falliscono", async () => {
    fake.inBackground.mockResolvedValue(true);
    setNotificationsEnabled(false);
    await notifyIfAway("Titolo", "testo");
    expect(fake.notify).not.toHaveBeenCalled();

    setNotificationsEnabled(true);
    fake.notify.mockRejectedValue(new Error("permesso negato"));
    await expect(notifyIfAway("Titolo", "testo")).resolves.toBeUndefined();
  });

  it("testo breve e descrizione delle richieste di approvazione", () => {
    expect(shortText("riga uno\n\nriga   due")).toBe("riga uno riga due");
    expect(shortText("x".repeat(200))).toHaveLength(140);
    expect(approvalText({ kind: "write", path: "src/a.ts", before: null, after: "" })).toContain("src/a.ts");
    expect(approvalText({ kind: "command", command: "npm test", cwd: "." })).toBe("$ npm test");
    expect(approvalText({ kind: "mcp", server: "meteo", tool: "previsioni", args: {} })).toContain("previsioni");
    expect(validateConfig({ notifications: false }).config.notifications).toBe(false);
    expect(validateConfig({ notifications: "no" }).errors).toContain("«notifications» deve essere true o false.");
  });
});

describe("testo semplice da Markdown", async () => {
  const { plainText } = await import("./text");
  it("toglie la sintassi ma tiene il testo", () => {
    expect(plainText("Ciao, ecco **grassetto** e `codice`:\n\n- primo\n- secondo")).toBe("Ciao, ecco grassetto e codice: primo secondo");
    expect(plainText("## Titolo\n\n> citazione con [link](https://x.it) e *corsivo*")).toBe("Titolo citazione con link e corsivo");
    expect(plainText("```js\nconst a = 1;\n```")).toBe("const a = 1;");
    // I nomi con trattini bassi o asterischi isolati restano come sono.
    expect(plainText("file_di_prova.md e 2 * 3")).toBe("file_di_prova.md e 2 * 3");
  });
});

describe("timer", async () => {
  const { formatElapsed } = await import("./text");
  it("formatta la durata", () => {
    expect(formatElapsed(1_200)).toBe("1 sec");
    expect(formatElapsed(59_900)).toBe("59 sec");
    expect(formatElapsed(60_000)).toBe("1 min");
    expect(formatElapsed(165_000)).toBe("2:45 min");
    expect(formatElapsed(185_000)).toBe("3:05 min");
    expect(formatElapsed(3_723_000)).toBe("1:02:03 h");
    expect(formatElapsed(-5)).toBe("0 sec");
  });
});
