import ELK, { type ElkLayoutArguments, type ElkNode } from "elkjs/lib/elk-api.js";
import workerUrl from "elkjs/lib/elk-worker.min.js?url";

/** Mermaid crea un'istanza per layout. Libera il worker anche se il grafo non è valido. */
export default class MermaidElk {
  async layout(graph: ElkNode, args?: ElkLayoutArguments) {
    const worker = new Worker(workerUrl);
    try {
      const failure = new Promise<never>((_, reject) => {
        worker.onerror = event => reject(new Error(event.message));
        worker.onmessageerror = reject;
      });
      const elk = new ELK({ workerFactory: () => worker });
      // I nodi Mermaid contengono anche callback SVG (intersect) che restano nel renderer.
      // ELK usa la rappresentazione JSON del grafo e restituisce le coordinate calcolate.
      const input: ElkNode = JSON.parse(JSON.stringify(graph));
      return await Promise.race([elk.layout(input, args), failure]);
    } finally {
      worker.terminate();
    }
  }
}
