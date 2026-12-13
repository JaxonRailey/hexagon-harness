import type { ProviderConfig } from "../types";
import { t, pick } from "../i18n";
import { backend } from "./backend";
import { SseParser } from "./sse";

export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface StreamDelta {
  content?: string;
  /** Ragionamento del modello, se il provider lo trasmette (`reasoning_content` o `reasoning`). */
  reasoning?: string;
  toolCalls?: ToolCallDelta[];
  finishReason?: string;
  usage?: ProviderUsage;
  /** Modello che ha generato davvero la risposta, se il provider lo dice (intestazione `x-routed-via`, es. FreeLLMAPI). */
  routedVia?: string;
}

/** Valore leggibile dell'intestazione `x-routed-via` (testo semplice, lunghezza limitata). */
export function parseRoutedVia(value: string | null): string | undefined {
  const clean = value?.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, 120) : undefined;
}

export interface ProviderUsage {
  input: number;
  output: number;
  /** Token in ingresso letti dalla cache; assente se il provider non lo dice. */
  cached?: number;
}

/** Token comunicati dal provider (`usage`), se presenti. */
export function parseUsage(json: unknown): ProviderUsage | undefined {
  const u = (json as {
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number } | null;
      /** DeepSeek. */
      prompt_cache_hit_tokens?: number;
    } | null;
  })?.usage;
  if (!u || typeof u.prompt_tokens !== "number") return undefined;
  const cached = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens;
  return { input: u.prompt_tokens, output: u.completion_tokens ?? 0, ...(typeof cached === "number" ? { cached } : {}) };
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** Parte di un messaggio con immagini (formato OpenAI per i modelli che vedono le immagini). */
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ApiMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export function endpoint(provider: ProviderConfig, path: string): string {
  return provider.baseUrl.trim().replace(/\/+$/, "") + path;
}

function headers(provider: ProviderConfig): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (provider.apiKey.trim()) h.Authorization = `Bearer ${provider.apiKey.trim()}`;
  return h;
}

/**
 * Claude su OpenRouter usa la cache solo se richiesta; gli altri provider la attivano da soli o non accettano il campo.
 * https://openrouter.ai/docs/guides/best-practices/prompt-caching
 */
export function wantsCacheControl(provider: ProviderConfig, model: string): boolean {
  try {
    const host = new URL(provider.baseUrl.trim()).hostname;
    return (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) && /^~?anthropic\//.test(model);
  } catch {
    return false;
  }
}

/** Errore HTTP del provider: lo stato dice se ha senso riprovare. `raw` è la risposta così com'è (la riga di comando la stampa). */
export class ProviderError extends Error {
  constructor(message: string, readonly status: number, readonly raw = "") {
    super(message);
  }
}

/**
 * Richiesta più lunga del contesto del modello. `ratio`: limite / richiesta, se il provider dà i numeri
 * (llama.cpp, OpenAI, Anthropic, vLLM). null se l'errore è un altro.
 */
export function contextOverflow(text: string): { ratio?: number } | null {
  const t = text.replace(/,(?=\d{3})/g, "");
  if (!/context (?:size|length|window)|maximum context|context_length_exceeded|prompt is too long|too many tokens|exceeds? the (?:model'?s? )?(?:max|context)/i.test(t)) return null;
  const n = (re: RegExp) => Number(t.match(re)?.[1]) || undefined;
  const limit = n(/context (?:size|length|window)[^\d]{0,30}?(\d+)\s*tokens/i) ?? n(/maximum context length is (\d+)/i) ?? n(/>\s*(\d+)\s*maximum/i);
  const asked = n(/request \((\d+) tokens\)/i) ?? n(/resulted in (\d+) tokens/i) ?? n(/too long:\s*(\d+) tokens/i) ?? n(/(\d+) tokens? (?:in|of) (?:the )?(?:messages|prompt|input)/i);
  return limit && asked && asked > limit ? { ratio: limit / asked } : {};
}

/** Errore comunicato dal provider dentro lo stream (risposta 200): si può riprovare come un errore di rete. */
export class StreamError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message);
  }
}

/** Errore temporaneo: rete assente o provider sovraccarico. Chiave o modello sbagliati non lo sono. */
export function isTemporary(e: unknown): boolean {
  return !(e instanceof ProviderError) || e.status === 408 || e.status === 429 || e.status >= 500;
}

async function failure(res: Response, extra = ""): Promise<Error> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 500);
  try {
    const json = JSON.parse(text);
    message = json?.error?.message ?? json?.message ?? message;
  } catch {
    // risposta non JSON: si usa il testo così com'è
  }
  // Con il contesto superato i parametri non c'entrano: si dice cosa fare davvero.
  if (contextOverflow(text)) extra = t.context.overflow;
  const hint =
    res.status === 401 || res.status === 403
      ? pick(" Controlla la chiave API.", " Check the API key.")
      : res.status === 404
        ? pick(" Controlla l'URL base del provider e il nome del modello.", " Check the provider's base URL and the model name.")
        : "";
  return new ProviderError(pick(`Errore ${res.status}: ${message || res.statusText}.${hint}${extra}`, `Error ${res.status}: ${message || res.statusText}.${hint}${extra}`), res.status, text || res.statusText);
}

export function isConfigured(provider: ProviderConfig): boolean {
  return provider.baseUrl.trim() !== "";
}

export interface ModelInfo {
  id: string;
  /** Finestra di contesto in token, se il provider la comunica (es. OpenRouter). */
  context?: number;
}

/** Modelli dalla risposta di `/models`, nei formati usati dai vari provider. */
export function parseModels(json: unknown): ModelInfo[] {
  const j = json as { data?: unknown[]; models?: unknown[] } | null;
  const list: unknown[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  const byId = new Map<string, ModelInfo>();
  for (const m of list) {
    if (typeof m === "string") {
      byId.set(m, { id: m });
      continue;
    }
    const o = (m ?? {}) as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : typeof o.name === "string" ? o.name : "";
    if (!id) continue;
    const ctx = [o.context_length, o.context_window, o.max_context_length, (o.top_provider as Record<string, unknown>)?.context_length]
      .find((v): v is number => typeof v === "number" && v > 0);
    byId.set(id, { id, context: ctx });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Modelli esposti dal provider (`GET /models`), con la finestra di contesto quando disponibile. */
export async function fetchModelInfo(provider: ProviderConfig, signal?: AbortSignal): Promise<ModelInfo[]> {
  const b = await backend();
  const res = await b.fetch(endpoint(provider, "/models"), { headers: headers(provider), signal });
  if (!res.ok) throw await failure(res);
  return parseModels(await res.json());
}

export async function fetchModels(provider: ProviderConfig, signal?: AbortSignal): Promise<string[]> {
  return (await fetchModelInfo(provider, signal)).map((m) => m.id);
}

/** Converte un pezzo di risposta (stream o completa) nel formato interno. */
export function parseChoice(json: unknown): StreamDelta | null {
  const choice = (json as { choices?: unknown[] })?.choices?.[0] as
    | { delta?: Record<string, unknown>; message?: Record<string, unknown>; finish_reason?: string | null }
    | undefined;
  if (!choice) return null;
  const part = choice.delta ?? choice.message ?? {};
  const out: StreamDelta = {};
  if (typeof part.content === "string" && part.content) out.content = part.content;
  const reasoning = part.reasoning_content || part.reasoning;
  if (typeof reasoning === "string" && reasoning) out.reasoning = reasoning;
  const calls = part.tool_calls as
    | { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
    | undefined;
  if (Array.isArray(calls)) {
    out.toolCalls = calls.map((c, i) => ({
      index: c.index ?? i,
      id: c.id,
      name: c.function?.name,
      arguments: c.function?.arguments,
    }));
  }
  if (choice.finish_reason) out.finishReason = choice.finish_reason;
  return out;
}

/** Chiamata a `/chat/completions` in streaming; funziona anche se il provider risponde in blocco unico. */
export async function* streamChat(
  provider: ProviderConfig,
  body: {
    model: string;
    messages: ApiMessage[];
    tools?: ToolSpec[];
    /** Parametri di generazione già nei nomi dell'API (temperature, top_p…). */
    params?: Record<string, number>;
    /** `response_format` per gli Structured Outputs. */
    responseFormat?: Record<string, unknown>;
  },
  signal?: AbortSignal,
  beforeRetry?: () => Promise<void>,
): AsyncGenerator<StreamDelta> {
  const b = await backend();
  const { params, responseFormat, ...rest } = body;
  const payload: Record<string, unknown> = { ...params, ...rest, stream: true, stream_options: { include_usage: true } };
  if (responseFormat) payload.response_format = responseFormat;
  if (!body.tools?.length) delete payload.tools;
  if (wantsCacheControl(provider, body.model)) payload.cache_control = { type: "ephemeral" };
  const post = () =>
    b.fetch(endpoint(provider, "/chat/completions"), {
      method: "POST",
      headers: headers(provider),
      body: JSON.stringify(payload),
      signal,
    });
  let res = await post();
  if (res.status === 400 || res.status === 422) {
    // Alcuni provider non accettano stream_options: si riprova senza (i token saranno stimati).
    delete payload.stream_options;
    delete payload.cache_control;
    await beforeRetry?.();
    res = await post();
  }
  if (!res.ok) {
    // Richiesta rifiutata con parametri o schema: probabilmente il modello non li accetta.
    const rejected = res.status === 400 || res.status === 422;
    const extra = rejected ? (responseFormat ? t.schema.rejected : "") + (params ? t.params.rejected : "") : "";
    throw await failure(res, extra);
  }
  const routedVia = parseRoutedVia(res.headers.get("x-routed-via"));
  if (routedVia) yield { routedVia };

  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/json") || !res.body) {
    const json = await res.json();
    const delta = parseChoice(json);
    if (delta) yield delta;
    const usage = parseUsage(json);
    if (usage) yield { usage };
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const handle = function* (events: string[]) {
    for (const data of events) {
      if (data.trim() === "[DONE]") continue;
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      const err = (json as { error?: { message?: string } })?.error;
      if (err) throw new StreamError(err.message ?? pick("Errore dal provider", "Error from the provider"), data);
      const delta = parseChoice(json);
      if (delta) yield delta;
      const usage = parseUsage(json);
      if (usage) yield { usage };
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    yield* handle(parser.feed(decoder.decode(value, { stream: true })));
  }
  yield* handle(parser.feed(decoder.decode()));
  yield* handle(parser.end());
}
