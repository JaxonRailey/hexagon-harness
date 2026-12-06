import type { McpServerConfig } from "../types";
import { t, pick } from "../i18n";
import { backend, type McpEvent } from "./backend";
import { McpHttp, McpHttpLost } from "./mcpHttp";

export type McpStatus = "stopped" | "starting" | "ready" | "error";

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerState {
  name: string;
  status: McpStatus;
  error?: string;
  tools: McpTool[];
  stderr: string[];
  disabled: boolean;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Run {
  name: string;
  pending: Map<number, Pending>;
  stopping: boolean;
  /** Solo per i server con `url`; gli altri sono processi stdio gestiti da Rust. */
  http?: McpHttp;
}

const PROTOCOL_VERSION = "2025-06-18";
const START_TIMEOUT = 120_000;
const CALL_TIMEOUT = 300_000;

const MAX_FUNCTION_NAME = 64;

function baseName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
  return `mcp__${clean(server)}__${clean(tool)}`;
}

/** Il nome con in coda un'impronta (FNV-1a) di server e strumento veri, entro il limite. */
function distinctName(server: string, tool: string, salt = 0): string {
  let hash = 0x811c9dc5;
  for (const ch of `${server}\0${tool}\0${salt}`) hash = Math.imul(hash ^ ch.codePointAt(0)!, 0x01000193);
  const suffix = `_${(hash >>> 0).toString(36)}`;
  return baseName(server, tool).slice(0, MAX_FUNCTION_NAME - suffix.length) + suffix;
}

/** Nome di funzione valido per l'API (lettere, numeri, _ e -, massimo 64 caratteri). */
export function toolFunctionName(server: string, tool: string): string {
  const name = baseName(server, tool);
  return name.length > MAX_FUNCTION_NAME ? distinctName(server, tool) : name;
}

/**
 * Nomi tutti diversi, nello stesso ordine. Strumenti distinti possono dare lo stesso nome (`a.b` e `a_b`,
 * oppure il server `a` con `b__c` e il server `a__b` con `c`): in quel caso tutti ricevono l'impronta,
 * che non dipende dall'ordine, perché i nomi restano nella cronologia delle chat.
 */
export function toolFunctionNames(tools: { server: string; tool: string }[]): string[] {
  const names = tools.map((t) => toolFunctionName(t.server, t.tool));
  const count = new Map<string, number>();
  for (const name of names) count.set(name, (count.get(name) ?? 0) + 1);
  const used = new Set(names.filter((name) => count.get(name) === 1));
  return tools.map(({ server, tool }, i) => {
    if (count.get(names[i]) === 1) return names[i];
    let name = distinctName(server, tool);
    // Un server che ripete lo stesso strumento, o un'impronta già presa.
    for (let salt = 1; used.has(name); salt++) name = distinctName(server, tool, salt);
    used.add(name);
    return name;
  });
}

/** Immagine restituita da uno strumento, in base64. */
export interface McpImage {
  mime: string;
  data: string;
}

/** Testo leggibile dal risultato di `tools/call`, più le immagini. */
export function resultText(result: unknown): { text: string; isError: boolean; images?: McpImage[] } {
  const r = (result ?? {}) as { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
  const images: McpImage[] = [];
  const parts = (r.content ?? []).map((c) => {
    const item = c as { type?: string; text?: string; resource?: { text?: string; uri?: string }; mimeType?: string; data?: string };
    if (item.type === "text") return item.text ?? "";
    if (item.type === "resource") return item.resource?.text ?? `[risorsa ${item.resource?.uri ?? ""}]`;
    if (item.type === "image") {
      if (item.data && item.mimeType) images.push({ mime: item.mimeType, data: item.data });
      return `[immagine ${item.mimeType ?? ""}]`;
    }
    return JSON.stringify(item);
  });
  let text = parts.join("\n").trim();
  if (!text && r.structuredContent !== undefined) text = JSON.stringify(r.structuredContent, null, 2);
  return { text: text || pick("(nessun contenuto)", "(no content)"), isError: r.isError === true, ...(images.length ? { images } : {}) };
}

/** Configurazione con il server acceso o spento (`disabled`); le altre voci restano com'erano. */
export function setServerEnabled(servers: Record<string, McpServerConfig>, name: string, on: boolean): Record<string, McpServerConfig> {
  const cfg = servers[name];
  if (!cfg) return servers;
  const { disabled: _, ...rest } = cfg;
  return { ...servers, [name]: on ? rest : { ...rest, disabled: true } };
}

class McpManager {
  private config: Record<string, McpServerConfig> = {};
  private states = new Map<string, McpServerState>();
  private runs = new Map<string, Run>();
  private activeRun = new Map<string, string>();
  private starting = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  private nextRequest = 1;
  private runCounter = 0;
  private listening: Promise<unknown> | null = null;

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit() {
    this.listeners.forEach((cb) => cb());
  }

  private state(name: string): McpServerState {
    let s = this.states.get(name);
    if (!s) {
      s = { name, status: "stopped", tools: [], stderr: [], disabled: !!this.config[name]?.disabled };
      this.states.set(name, s);
    }
    return s;
  }

  private update(name: string, patch: Partial<McpServerState>) {
    this.states.set(name, { ...this.state(name), ...patch });
    this.emit();
  }

  /** Aggiorna la configurazione: i server rimossi o modificati vengono fermati, quelli appena accesi partono. */
  setConfig(servers: Record<string, McpServerConfig>) {
    const old = this.config;
    this.config = servers;
    for (const name of Object.keys(old)) {
      if (JSON.stringify(old[name]) !== JSON.stringify(servers[name])) void this.stop(name);
    }
    for (const name of Object.keys(servers)) {
      // Acceso con lo switch (o togliendo «disabled»): parte subito, così si vedono stato e strumenti.
      if (old[name]?.disabled && !servers[name].disabled) void this.start(name).catch(() => {});
    }
    for (const name of [...this.states.keys()]) if (!servers[name]) this.states.delete(name);
    for (const name of Object.keys(servers)) this.update(name, { disabled: !!servers[name].disabled });
    this.emit();
  }

  names(): string[] {
    return Object.keys(this.config);
  }

  snapshot(): McpServerState[] {
    return Object.keys(this.config).map((name) => this.state(name));
  }

  private async listen() {
    this.listening ??= (await backend()).onMcpEvent((e) => this.onEvent(e));
    await this.listening;
  }

  private onEvent(e: McpEvent) {
    const run = this.runs.get(e.id);
    if (!run) return;
    if (e.type === "stderr") {
      const s = this.state(run.name);
      this.update(run.name, { stderr: [...s.stderr, e.line].slice(-50) });
    } else if (e.type === "exit") {
      const last = this.state(run.name).stderr.slice(-3).join(" ");
      this.closed(e.id, run, pick("Il processo si è chiuso.", "The process closed.") + (last ? ` ${last}` : ""));
    } else {
      this.onMessage(e.id, run, e.line);
    }
  }

  /** Fine del collegamento: rifiuta le richieste in corso e aggiorna lo stato. */
  private closed(runId: string, run: Run, error: string) {
    this.runs.delete(runId);
    run.pending.forEach((p) => {
      clearTimeout(p.timer);
      p.reject(new Error(pick("Il server MCP si è chiuso", "The MCP server closed")));
    });
    if (this.activeRun.get(run.name) === runId) {
      this.activeRun.delete(run.name);
      this.update(run.name, run.stopping ? { status: "stopped", tools: [] } : { status: "error", tools: [], error });
    }
  }

  private async transmit(runId: string, run: Run, message: string) {
    if (run.http) await run.http.send(message);
    else await (await backend()).mcpSend(runId, message);
  }

  private async shutdown(runId: string, run: Run | undefined) {
    if (run?.http) {
      run.http.close();
      this.closed(runId, run, "");
    } else {
      await (await backend()).mcpStop(runId).catch(() => {});
    }
  }

  private onMessage(runId: string, run: Run, line: string) {
    let msg: { id?: number | string; method?: string; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(line);
    } catch {
      return; // righe non JSON (log) ignorate
    }
    if (msg.method) {
      if (msg.id !== undefined) {
        // Richieste dal server: rispondiamo a ping, il resto non è supportato.
        const reply =
          msg.method === "ping"
            ? { jsonrpc: "2.0", id: msg.id, result: {} }
            : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: pick("Metodo non supportato", "Method not supported") } };
        void this.transmit(runId, run, JSON.stringify(reply)).catch(() => {});
      } else if (msg.method === "notifications/tools/list_changed") {
        void this.refreshTools(run.name).catch(() => {});
      }
      return;
    }
    const pending = typeof msg.id === "number" ? run.pending.get(msg.id) : undefined;
    if (!pending) return;
    run.pending.delete(msg.id as number);
    clearTimeout(pending.timer);
    if (msg.error) pending.reject(new Error(msg.error.message ?? pick("Errore dal server MCP", "Error from the MCP server")));
    else pending.resolve(msg.result);
  }

  private async request(name: string, method: string, params: unknown, timeout = CALL_TIMEOUT): Promise<unknown> {
    const runId = this.activeRun.get(name);
    const run = runId ? this.runs.get(runId) : undefined;
    if (!runId || !run) throw new Error(pick(`Il server MCP «${name}» non è attivo`, `The MCP server "${name}" is not running`));
    const id = this.nextRequest++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        run.pending.delete(id);
        reject(new Error(pick(`Il server MCP «${name}» non ha risposto in tempo`, `The MCP server "${name}" did not respond in time`)));
      }, timeout);
      run.pending.set(id, { resolve, reject, timer });
      const fail = (error: Error) => {
        run.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      };
      this.transmit(runId, run, JSON.stringify({ jsonrpc: "2.0", id, method, params }))
        .then(() => {
          // In HTTP la risposta arriva dentro la richiesta: finita questa, non ne arriveranno altre.
          if (run.http && run.pending.has(id)) fail(new Error(t.mcpPage.noResponse));
        })
        .catch((e) => {
          fail(e instanceof Error ? e : new Error(String(e)));
          if (e instanceof McpHttpLost) this.closed(runId, run, e.message);
        });
    });
  }

  private async refreshTools(name: string) {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const res = (await this.request(name, "tools/list", cursor ? { cursor } : {})) as {
        tools?: McpTool[];
        nextCursor?: string;
      };
      tools.push(...(res.tools ?? []));
      cursor = res.nextCursor;
    } while (cursor);
    this.update(name, { tools });
  }

  start(name: string): Promise<void> {
    const existing = this.starting.get(name);
    if (existing) return existing;
    const job = this.doStart(name).finally(() => this.starting.delete(name));
    this.starting.set(name, job);
    return job;
  }

  private async doStart(name: string) {
    const cfg = this.config[name];
    if (!cfg) throw new Error(pick(`Server MCP «${name}» non configurato`, `MCP server "${name}" not configured`));
    await this.stop(name);
    await this.listen();
    const runId = `${name}#${++this.runCounter}`;
    const run: Run = { name, pending: new Map(), stopping: false };
    if (cfg.url) run.http = new McpHttp(cfg.url, cfg.headers ?? {}, (line) => this.onMessage(runId, run, line));
    this.runs.set(runId, run);
    this.activeRun.set(name, runId);
    this.update(name, { status: "starting", error: undefined, tools: [], stderr: [] });
    try {
      if (!run.http) await (await backend()).mcpStart(runId, cfg);
      const init = (await this.request(
        name,
        "initialize",
        { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "Hexagon", version: "0.1.0" } },
        START_TIMEOUT,
      )) as { protocolVersion?: string };
      run.http?.setProtocol(init.protocolVersion);
      await this.transmit(runId, run, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      await this.refreshTools(name);
      this.update(name, { status: "ready" });
    } catch (e) {
      // Fermato mentre partiva (pulsante Ferma, configurazione cambiata): non è un errore.
      if (run.stopping) return;
      run.stopping = true;
      if (this.activeRun.get(name) === runId) this.activeRun.delete(name);
      await this.shutdown(runId, run);
      this.update(name, { status: "error", tools: [], error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  async stop(name: string) {
    const runId = this.activeRun.get(name);
    if (!runId) return;
    const run = this.runs.get(runId);
    if (run) run.stopping = true;
    this.activeRun.delete(name);
    await this.shutdown(runId, run);
    this.update(name, { status: "stopped", tools: [] });
  }

  async stopAll() {
    await Promise.all(Object.keys(this.config).map((n) => this.stop(n)));
  }

  /** Avvia i server richiesti che non sono ancora pronti; gli errori restano nello stato. */
  async ensure(names: string[]) {
    await Promise.all(
      names
        .filter((n) => this.config[n] && !this.config[n].disabled && this.state(n).status !== "ready")
        .map((n) => this.start(n).catch(() => {})),
    );
  }

  ready(names: string[]): McpServerState[] {
    return names.map((n) => this.state(n)).filter((s) => s.status === "ready");
  }

  async call(server: string, tool: string, args: unknown) {
    const send = () => this.request(server, "tools/call", { name: tool, arguments: args ?? {} });
    try {
      return resultText(await send());
    } catch (e) {
      if (!(e instanceof McpHttpLost && e.retry)) throw e;
      await this.start(server);
      return resultText(await send());
    }
  }
}

export const mcp = new McpManager();
