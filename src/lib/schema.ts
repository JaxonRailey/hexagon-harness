import { t } from "../i18n";
import type { ChatSchema } from "../types";

export const DEFAULT_SCHEMA_NAME = "risposta";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Schema della chat pronto per l'invio, oppure il motivo per cui non è valido. */
export function parseSchema(s: ChatSchema): { schema: Record<string, unknown> } | { error: string } {
  if (!NAME.test(s.name)) return { error: t.schema.badName };
  let value: unknown;
  try {
    value = JSON.parse(s.text);
  } catch (e) {
    return { error: t.schema.badJson(e instanceof Error ? e.message : String(e)) };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { error: t.schema.notObject };
  return { schema: value as Record<string, unknown> };
}

/** Uno schema vuoto vale come "nessuno schema". */
export function schemaActive(s?: ChatSchema): s is ChatSchema {
  return !!s && s.text.trim() !== "";
}

/** `response_format` per gli Structured Outputs (formato OpenAI, usato anche dai provider compatibili). */
export function responseFormat(s: ChatSchema): Record<string, unknown> {
  const parsed = parseSchema(s);
  if ("error" in parsed) throw new Error(t.schema.invalidSend(parsed.error));
  // Sempre strict: il provider obbliga il modello a rispettare lo schema alla lettera.
  return { type: "json_schema", json_schema: { name: s.name, schema: parsed.schema, strict: true } };
}

/** Risposta strutturata da mostrare: JSON rientrato se valido, altrimenti il testo com'è. */
export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
