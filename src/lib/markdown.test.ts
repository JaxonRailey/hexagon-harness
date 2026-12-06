import { describe, expect, it, vi } from "vitest";
import { fencedHtml, highlightCode, jsonHtml } from "./markdown";

// Qui non c'è un DOM: resta da controllare l'escape di highlight.js.
vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));

describe("evidenziazione del codice", () => {
  it("colora il linguaggio indicato", () => {
    expect(highlightCode("const a = 1;", "typescript")).toContain('class="hljs-keyword"');
    expect(highlightCode("Get-ChildItem -Recurse", "powershell")).toContain("hljs-");
  });

  it("riconosce il linguaggio se manca o è sconosciuto", () => {
    const code = "def somma(a, b):\n    return a + b\n\nclass Conto:\n    def __init__(self):\n        self.totale = 0\n";
    expect(highlightCode(code, "")).toContain('class="hljs-keyword"');
    expect(highlightCode(code, "boh")).toContain('class="hljs-keyword"');
  });

  it("colora il JSON senza lasciar passare l'HTML scritto nell'editor", () => {
    expect(highlightCode('{"a": 1}', "json")).toContain('class="hljs-attr"');
    const html = highlightCode('{"a": "<img src=x onerror=alert(1)>"} <script>', "json");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  it("colora e indenta il JSON degli strumenti, senza far passare l'HTML", () => {
    const html = jsonHtml('{"path":"a.js","html":"<img src=x onerror=alert(1)>"}');
    expect(html).toContain("hljs-attr");
    expect(html).toContain("\n  <span");
    expect(html).not.toContain("<img");
  });

  it("non considera JSON gli argomenti ancora incompleti", () => {
    expect(jsonHtml('{"path": "a.js", "cont')).toBeNull();
  });

  it("colora gli output in Markdown con blocchi di codice", () => {
    const text = '### Page\n- URL: http://x\n```yaml\n- link "Prenota" [ref=e5]:\n    /url: "#"\n```\nFine <b>';
    const html = fencedHtml(text);
    expect(html).toContain("hljs-section");
    expect(html).toContain("hljs-string");
    expect(html).not.toContain("<b>");
    expect(html?.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")).toBe(text);
  });

  it("colora un blocco non ancora chiuso e ignora il testo senza blocchi", () => {
    expect(fencedHtml('```yaml\na: "b"')).toContain("hljs-");
    expect(fencedHtml("File aggiornato: a.js")).toBeNull();
    expect(fencedHtml("```\nsenza linguaggio\n```")).toBeNull();
  });

  it("lascia intatto il testo normale, con l'HTML escapato", () => {
    expect(highlightCode("ciao <b>mondo</b>", "")).not.toContain("<b>");
    expect(highlightCode("riga uno\nriga due", "")).toBe("riga uno\nriga due");
  });
});
