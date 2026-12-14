import { describe, expect, it } from "vitest";
import { parseAsk, pendingQuestion, suggestedQuestion, waitForAnswer } from "./questions";

describe("risposte cliccabili", () => {
  it.each([
    "Quale tema?\n- Chiaro\n- Scuro",
    "Quale tema?\n1. **Chiaro**\n2. Scuro\n3. Altro",
    "Quale tema?\nOpzioni:\nA) Chiaro\nB) Scuro",
    "Quale tema? A) Chiaro B) Scuro",
    "Quale tema? Chiaro / Scuro",
    "* Chiaro\n* Scuro\nQuale tema?",
  ])("legge %s", text => {
    expect(suggestedQuestion(text)).toEqual({ question: "Quale tema?", options: ["Chiaro", "Scuro"] });
  });

  it("riconosce i suggerimenti dentro il testo di ask_user", () => {
    expect(parseAsk({ question: "Piattaforma?\n- Web\n- Desktop" })).toEqual({ question: "Piattaforma?", options: ["Web", "Desktop"] });
    expect(parseAsk({ question: "Q?", options: ["Uno", "uno", " altro ", "Custom answer", { label: "Due" }] }).options).toEqual(["Uno", "Due"]);
    expect(parseAsk({ question: "Q?", options: ["A","B","C","D","E","F"] }).options).toHaveLength(6);
    expect(parseAsk({ question: "Q?" }).options).toEqual([]);
  });

  it("riconosce preferenze esplicite su una sola riga in italiano e inglese", () => {
    expect(suggestedQuestion("Preferisci PDF o Word?")?.options).toEqual(["PDF", "Word"]);
    expect(suggestedQuestion("Do you prefer blue, red or green?")?.options).toEqual(["blue","red","green"]);
    expect(suggestedQuestion("Risultati\n- Test superati\n- Build riuscita\nAltre domande?")).toBeUndefined();
  });

  it.each(["Note\n- uno\n- due", "Domanda?", "Q?\n- primo\n- secondo\nFine.", "~~~\nQ?\n- uno\n- due", "Q?\n1. Come?\n2. Quando?"])("ignora testo ambiguo e codice %s", text => {
    expect(suggestedQuestion(text)).toBeUndefined();
  });

  it("isola le chat, ignora risposte vuote o scadute e annulla l'attesa allo stop", async () => {
    const signal = new AbortController();
    const q = { question: "Q?", options: ["A", "B"] };
    const a = waitForAnswer("a", q);
    const b = waitForAnswer("b", q, signal.signal);
    const first = pendingQuestion("a")!;
    first.resolve(" ");
    expect(pendingQuestion("a")).toBe(first);
    first.resolve("A");
    expect(await a).toBe("A");
    const next = waitForAnswer("a", q);
    first.resolve("B");
    pendingQuestion("a")!.resolve("  testo libero  ");
    expect(await next).toBe("testo libero");
    signal.abort();
    await expect(b).rejects.toMatchObject({ name: "AbortError" });
    expect(pendingQuestion("b")).toBeUndefined();
  });
});
