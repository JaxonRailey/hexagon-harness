import { afterEach, describe, expect, it, vi } from "vitest";
import MermaidElk from "./mermaidElk";

afterEach(() => vi.unstubAllGlobals());

describe("layout Mermaid nel worker ELK", () => {
  it("trasferisce il grafo senza callback SVG, conserva l'originale e libera il worker", async () => {
    const terminate = vi.fn();
    vi.stubGlobal("Worker", class {
      terminate = terminate;
      onmessage?: (event: MessageEvent) => void;
      postMessage(message: unknown) {
        const { id, graph } = structuredClone(message) as { id: number; graph?: object };
        queueMicrotask(() => this.onmessage?.(new MessageEvent("message", {
          data: { id, data: graph ? { ...graph, width: 42 } : true },
        })));
      }
    });
    const graph = { id: "root", children: [{ id: "A", intersect: () => 1 }] };
    const result = await new MermaidElk().layout(graph);
    expect(result).toEqual({ id: "root", width: 42, children: [{ id: "A" }] });
    expect(graph.children[0].intersect()).toBe(1);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("propaga gli errori di avvio e libera il worker senza lasciare il rendering in attesa", async () => {
    const terminate = vi.fn();
    vi.stubGlobal("Worker", class {
      terminate = terminate;
      onerror?: (event: { message: string }) => void;
      postMessage() {
        queueMicrotask(() => this.onerror?.({ message: "worker unavailable" }));
      }
    });
    await expect(new MermaidElk().layout({ id: "root" })).rejects.toThrow("worker unavailable");
    expect(terminate).toHaveBeenCalledOnce();
  });
});
