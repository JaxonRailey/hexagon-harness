import type { AgentsFile, ChatMessage, ConfirmRequest } from "../types";
import { t } from "../i18n";
import { buildSystemPrompt, runTurn, type TurnOptions } from "./agent";
import { backend } from "./backend";
import { DEFAULT_CONTEXT_WINDOW } from "./context";
import { isDestructive } from "./danger";
import { ProviderError, StreamError } from "./llm";
import { apiParams } from "./params";
import { disabledProvider, providerLabel, resolveModel } from "./providers";
import { CONFIG_FILE, features, loadTelegramState, newId, validateConfig } from "./storage";
import { Toolbox } from "./tools";
import { detectChecks, nudgeText } from "./verify";

/**
 * Modalità non interattiva (`hexagon run`): un compito, nessuna domanda, poi l'uscita.
 * Nessuno stato fra due esecuzioni: niente chat salvate, memoria, skill, MCP o loop.
 */

/** Compito ricevuto da hexagon (vedi `src-tauri/src/headless.rs`). */
export interface HeadlessJob {
  prompt: string;
  /** Cartella da cui è stato lanciato hexagon: è la cartella di lavoro. */
  cwd: string;
  /** --yes: scritture e comandi approvati in automatico, tranne i comandi distruttivi. */
  yes: boolean;
  /** Passaggi massimi del modello (--max-turns). */
  maxTurns: number;
  /** `run` (predefinito) o `telegram` (messaggio alla chat abbinata, vedi `telegram/cli.ts`). */
  kind?: "run" | "telegram";
  /** telegram --ask: pulsanti Approva/Rifiuta e attesa della risposta. */
  ask?: boolean;
  /** telegram --timeout, in secondi. */
  timeout?: number;
}

export const EXIT = { ok: 0, error: 1, usage: 2, limit: 3, needsHuman: 4 } as const;

/** Attese prima dei tre tentativi successivi a un errore temporaneo (rete, 429, 5xx). */
export const RETRY_DELAYS = [2_000, 5_000, 10_000];

const HEADLESS_PROMPT =
  "## Modalità non interattiva\n" +
  "Lavori senza un utente collegato (riga di comando): nessuno può rispondere a domande. Non fare domande e non aspettare conferme: " +
  "decidi in modo ragionevole, porta a termine il compito e verificalo (per esempio con i test del progetto). " +
  "Non lasciare processi in background: terminano quando finisci. " +
  "Quando hai finito, rispondi con un breve resoconto: è l'output finale.";

export interface HeadlessIo {
  out(text: string): void;
  err(text: string): void;
}

export interface HeadlessDeps {
  readConfig(): Promise<string | null>;
  findAgents(root: string): Promise<AgentsFile[]>;
  runTurn(o: TurnOptions): Promise<ChatMessage[]>;
  sleep(ms: number): Promise<void>;
}

const LOG_ARG = 200;
const LOG_RESULT = 2_000;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${t.cli.omitted(text.length - max)}` : text;
}

/** Argomenti di una chiamata per il log: i testi lunghi (es. contenuto di write_file) accorciati. */
export function formatArgs(raw: string): string {
  try {
    const args = JSON.parse(raw || "{}") as Record<string, unknown>;
    return JSON.stringify(Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" ? clip(v, LOG_ARG) : v])));
  } catch {
    return clip(raw, LOG_ARG);
  }
}

/** Stampa su stderr, man mano, il testo intermedio del modello, le chiamate agli strumenti e i loro esiti. */
export function progressPrinter(io: HeadlessIo, from: number): (messages: ChatMessage[]) => void {
  const seen = new Set<string>();
  const line = (text: string) => io.err(text.endsWith("\n") ? text : `${text}\n`);
  return (messages) => {
    for (let i = from; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== "tool") continue;
      if (!seen.has(m.id)) {
        seen.add(m.id);
        const owner = messages.slice(0, i).findLast((x) => x.role === "assistant");
        if (owner && !seen.has(owner.id)) {
          seen.add(owner.id);
          if (owner.content.trim()) line(owner.content.trim());
        }
        const call = owner?.toolCalls?.find((c) => c.id === m.toolCallId);
        line(`${t.cli.toolCall} ${m.toolName ?? call?.name ?? "?"} ${formatArgs(call?.arguments ?? "")}`);
      }
      if (!m.running && !seen.has(`${m.id}:done`)) {
        seen.add(`${m.id}:done`);
        line(`${m.error ? t.cli.toolError : t.cli.toolResult} ${clip(m.content.trim(), LOG_RESULT)}`);
      }
    }
  };
}

/** Toglie dal testo la chiave API, se compare intera: non deve finire nei log. */
export function redact(text: string, apiKey: string): string {
  const key = apiKey.trim();
  return key.length >= 8 ? text.split(key).join("***") : text;
}

/** Messaggio d'errore per stderr: la risposta del provider così com'è, senza riscriverla. */
export function errorText(e: unknown, apiKey: string): string {
  let text: string;
  if (e instanceof ProviderError) text = `${t.cli.providerError(e.status)}\n${e.raw || e.message}`;
  else if (e instanceof StreamError) text = `${t.cli.streamError}\n${e.raw}`;
  else text = e instanceof Error ? e.message : String(e);
  return redact(text, apiKey);
}

function describe(req: ConfirmRequest): string {
  if (req.kind === "write") return t.cli.wantsWrite(req.path);
  if (req.kind === "command") return t.cli.wantsCommand(req.command);
  if (req.kind === "mcp") return t.cli.wantsMcp(req.server, req.tool);
  return t.cli.wantsMemory;
}

/** Esegue il compito e restituisce il codice di uscita. */
export async function runHeadless(job: HeadlessJob, io: HeadlessIo, deps: HeadlessDeps): Promise<number> {
  const text = await deps.readConfig();
  if (text === null) {
    io.err(`${t.cli.noConfig}\n`);
    return EXIT.error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    io.err(`${t.cli.badConfig(String(e))}\n`);
    return EXIT.error;
  }
  const { config, errors } = validateConfig(raw);
  for (const e of errors) io.err(`${t.cli.configWarning(e)}\n`);
  const target = resolveModel(config.defaultModel ?? "", config, []);
  if (!target) {
    const off = disabledProvider(config.defaultModel ?? "", config);
    io.err(`${off ? t.cli.providerOff(providerLabel(off, config.providers.indexOf(off))) : t.cli.noModel}\n`);
    return EXIT.error;
  }
  const apiKey = target.provider.apiKey;

  // Senza --yes una conferma ferma tutto, e un comando distruttivo anche con --yes: niente attese di una risposta che non arriverà.
  const stop = new AbortController();
  let needs: string | undefined;
  const confirm = async (req: ConfirmRequest) => {
    const destructive = req.kind === "command" && isDestructive(req.command);
    if (job.yes && !destructive) return true;
    needs ??= destructive ? t.cli.needsDestructive(describe(req)) : t.cli.needsConfirm(describe(req));
    stop.abort();
    return false;
  };
  const toolbox = new Toolbox({ workspace: job.cwd, skills: [], mcpServers: [], knowledge: [], allowCommands: true, confirm });
  const agentsFiles = await deps.findAgents(job.cwd).catch(() => []);
  const system =
    buildSystemPrompt({ globalPrompt: config.systemPrompt, agentsFiles, workspace: job.cwd, canRunCommands: true, ctx: { skills: [] } }) +
    "\n\n" + HEADLESS_PROMPT;
  const verify = async () => {
    if (!features(config).verify || !toolbox.unverified.pending) return null;
    const checks = await detectChecks(job.cwd);
    return checks.length ? nudgeText(checks) : null;
  };
  const params = features(config).params && config.modelParams ? apiParams(config.modelParams) : undefined;

  let history: ChatMessage[] = [{ id: newId(), role: "user", content: job.prompt, createdAt: Date.now() }];
  let used = 0;
  let retries = 0;
  while (true) {
    if (used >= job.maxTurns) {
      io.err(`${t.cli.limit(job.maxTurns)}\n`);
      return EXIT.limit;
    }
    let failure: unknown;
    const messages = await deps.runTurn({
      provider: target.provider,
      model: target.model,
      system,
      history,
      toolbox,
      verify,
      sources: [],
      signal: stop.signal,
      maxSteps: job.maxTurns - used,
      contextWindow: config.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      params,
      onUpdate: progressPrinter(io, history.length),
      onError: (e) => (failure = e),
    });
    if (needs) {
      io.err(`${needs}\n`);
      return EXIT.needsHuman;
    }
    const replies = messages.slice(history.length).filter((m) => m.role === "assistant");
    const reply = replies.at(-1);
    if (!reply) {
      io.err(`${t.cli.noReply}\n`);
      return EXIT.error;
    }
    if (reply.errorKind === "retry" && retries < RETRY_DELAYS.length) {
      const delay = RETRY_DELAYS[retries++];
      io.err(`${t.cli.retry(retries, RETRY_DELAYS.length, delay / 1000)}\n${errorText(failure ?? reply.error, apiKey)}\n`);
      await deps.sleep(delay);
      // Si riparte dal punto raggiunto, senza la risposta fallita.
      used += replies.length - 1;
      history = messages.filter((m) => m !== reply);
      continue;
    }
    if (reply.errorKind === "limit") {
      io.err(`${t.cli.limit(job.maxTurns)}\n`);
      return EXIT.limit;
    }
    if (reply.error) {
      io.err(`${errorText(failure ?? reply.error, apiKey)}\n`);
      return EXIT.error;
    }
    if (reply.content.trim()) io.out(`${reply.content.trimEnd()}\n`);
    return EXIT.ok;
  }
}

/** Avvio dall'app: output e uscita passano da hexagon (comandi Rust `cli_write` e `cli_exit`). */
export async function startHeadless(job: HeadlessJob): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  // Una scrittura alla volta, così stdout e stderr mantengono l'ordine.
  let queue = Promise.resolve();
  const write = (stream: "stdout" | "stderr") => (text: string) => {
    queue = queue.then(() => invoke<void>("cli_write", { stream, text })).catch(() => {});
  };
  const io: HeadlessIo = { out: write("stdout"), err: write("stderr") };
  const b = await backend();
  let code: number;
  try {
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const readConfig = () => b.read(null, CONFIG_FILE);
    if (job.kind === "telegram") {
      const { runTelegram } = await import("./telegram/cli");
      const { TelegramApi } = await import("./telegram/api");
      code = await runTelegram({ prompt: job.prompt, ask: !!job.ask, timeout: job.timeout ?? 600 }, io, {
        readConfig,
        readState: loadTelegramState,
        client: (token) => new TelegramApi(token),
        now: Date.now,
        sleep,
      });
    } else {
      code = await runHeadless(job, io, { readConfig, findAgents: (root) => b.findAgentsMd(root), runTurn, sleep });
    }
  } catch (e) {
    io.err(`${e instanceof Error ? e.message : String(e)}\n`);
    code = EXIT.error;
  }
  await queue;
  await invoke("cli_exit", { code });
}
