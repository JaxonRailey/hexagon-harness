import { pick } from "../i18n";
import { backend } from "./backend";
import { cleanOutput, clip } from "./saving";
import { newId } from "./storage";

export const DEFAULT_TIMEOUT = 120;
export const MAX_TIMEOUT = 600;
/** Output per il modello: inizio e fine; colori e righe di avanzamento non contano. */
const MAX_OUTPUT = 30_000;
const LIVE_TAIL = 8_000;

export interface CommandResult {
  output: string;
  code: number | null;
  timedOut: boolean;
  aborted: boolean;
}

/** Ultima parte di un testo lungo, che per i comandi è quella che conta (errori, riepiloghi). */
export function tail(text: string, max: number): string {
  return text.length > max ? `[… ${text.length - max} caratteri iniziali omessi]\n` + text.slice(-max) : text;
}

/** Durata del timeout richiesta dal modello, limitata tra 1 secondo e il massimo consentito. */
export function timeoutSeconds(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), MAX_TIMEOUT) : DEFAULT_TIMEOUT;
}

/** Testo per il modello: codice di uscita ed eventuale interruzione, poi l'output. */
export function formatResult(r: CommandResult, seconds: number): string {
  const head = r.timedOut
    ? pick(`Comando interrotto dopo ${seconds} s (timeout).`, `Command interrupted after ${seconds} s (timeout).`)
    : r.aborted
      ? pick("Comando interrotto dall'utente.", "Command interrupted by the user.")
      : pick(`Codice di uscita: ${r.code ?? "sconosciuto"}`, `Exit code: ${r.code ?? "unknown"}`);
  return `${head}\n\n${clip(cleanOutput(r.output), MAX_OUTPUT) || pick("(nessun output)", "(no output)")}`;
}

/** Esegue un comando, passa l'output man mano e lo termina al timeout o all'interruzione. */
export async function runCommand(
  root: string,
  command: string,
  seconds: number,
  opts: { signal?: AbortSignal; onProgress?(text: string): void } = {},
): Promise<CommandResult> {
  const b = await backend();
  const id = newId();
  let output = "";
  let timedOut = false;
  let aborted = false;

  return new Promise<CommandResult>((resolve, reject) => {
    let off: (() => void) | undefined;
    const stop = () => void b.killCommand(id);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, seconds * 1000);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      off?.();
      resolve({ output, code, timedOut, aborted });
    };

    b.onCommandEvent((e) => {
      if (e.id !== id) return;
      if (e.type === "output") {
        output += e.line + "\n";
        opts.onProgress?.(tail(output, LIVE_TAIL));
      } else {
        finish(e.code);
      }
    })
      .then((unlisten) => {
        off = unlisten;
        return b.runCommand(id, root, command);
      })
      .catch((e) => {
        clearTimeout(timer);
        off?.();
        reject(e instanceof Error ? e : new Error(String(e)));
      });
  });
}

/** Interrompe i comandi avviati dalla chat (pulsante "Ferma comando"). */
export class CommandControl {
  private controllers = new Map<AbortSignal, { stop(): void; parent?: AbortSignal }>();

  signal(parent?: AbortSignal): AbortSignal {
    const c = new AbortController();
    const stop = () => c.abort();
    this.controllers.set(c.signal, { stop, parent });
    parent?.addEventListener("abort", stop, { once: true });
    c.signal.addEventListener("abort", () => this.release(c.signal), { once: true });
    if (parent?.aborted) stop();
    return c.signal;
  }

  release(signal: AbortSignal) {
    const entry = this.controllers.get(signal);
    entry?.parent?.removeEventListener("abort", entry.stop);
    this.controllers.delete(signal);
  }

  stopAll() {
    this.controllers.forEach(entry => entry.stop());
    this.controllers.clear();
  }
}

export const commandControl = new CommandControl();
