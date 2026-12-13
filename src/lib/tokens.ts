import type { ApiMessage } from "./llm";
/** Stima approssimativa (circa 4 caratteri per token) quando il provider non comunica l'uso. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Token stimati di una richiesta: le immagini contano un valore fisso, non i caratteri del base64. */
export function estimateRequest(request: ApiMessage[]): number {
  let images = 0;
  const text = JSON.stringify(request, (key, value) => {
    if (key === "url" && typeof value === "string" && value.startsWith("data:")) {
      images++;
      return "";
    }
    return value;
  });
  return estimateTokens(text) + images * 1000;
}
