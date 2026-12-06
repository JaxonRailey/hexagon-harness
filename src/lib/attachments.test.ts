import { describe, expect, it } from "vitest";
import { looksLikeText, readAttachment, truncateText } from "./attachments";

describe("allegati di ogni tipo", () => {
  it("riconosce testo e binari", () => {
    expect(looksLikeText(new TextEncoder().encode("ciao, caffè ☕"))).toBe(true);
    expect(looksLikeText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]))).toBe(false);
    expect(looksLikeText(new Uint8Array([0xff, 0xfe, 0xfd]))).toBe(false);
    // Un carattere accentato spezzato alla fine del blocco letto non fa sembrare binario il file.
    const big = new TextEncoder().encode("a".repeat(8191) + "è" + "fine");
    expect(looksLikeText(big)).toBe(true);
  });

  it("i file di testo si allegano interi, i binari solo per nome", async () => {
    const csv = await readAttachment(new File(["nome;età\nAnna;30\n"], "dati.csv", { type: "text/csv" }));
    expect(csv).toMatchObject({ name: "dati.csv", readable: true, content: "nome;età\nAnna;30\n" });

    const zip = await readAttachment(new File([new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 1, 2])], "archivio.zip"));
    expect(zip.readable).toBe(false);
    expect(zip.content).toContain("File binario: archivio.zip");
  });

  it("i testi molto lunghi vengono troncati con una nota", () => {
    const out = truncateText("x".repeat(100_010));
    expect(out.startsWith("x".repeat(100_000))).toBe(true);
    expect(out).toContain("10 caratteri omessi");
    expect(truncateText("breve")).toBe("breve");
  });
});
