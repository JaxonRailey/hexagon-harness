import type { BudgetLimits, LoopBudget } from "../types";
import { budgetStop, restrictBudget, type BudgetKey } from "./budget";
import { streamChat, type ProviderUsage, type StreamDelta } from "./llm";
import { estimateRequest, estimateTokens } from "./tokens";

const active = new Map<string, BudgetMeter>();

export function activeBudget(id: string) {
  return active.get(id)?.snapshot();
}

export function loopPausing(id: string) {
  return active.get(id)?.pausing ?? false;
}

export function finishAfterOperation(id: string) {
  active.get(id)?.finish();
}

export function loopFinishing(id: string) {
  return active.get(id)?.finishing ?? false;
}

export function changeActiveBudget(id: string, limits: BudgetLimits) {
  const meter = active.get(id);
  if (!meter) return false;
  meter.edit(limits);
  return true;
}

/** Un contatore per esecuzione. Il tempo passato in pausa non viene addebitato. */
export class BudgetMeter {
  private clock = new AbortController();
  private started = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private state?: LoopBudget;
  private inFlight = 0;
  readonly signal: AbortSignal;
  stopped?: BudgetKey;
  finishing = false;

  finish() {
    if (!this.running || this.pausing) return;
    this.finishing = true;
    this.clock.abort();
  }

  constructor(private id: string, parent: AbortSignal, private ceiling: BudgetLimits | undefined,
    private changed: (persist: boolean) => Promise<void>) {
    // Interrompe le attese e impedisce nuovi avvii. Il lavoro già avviato
    // ha una durata propria e conserva il suo risultato prima della pausa.
    this.signal = AbortSignal.any([parent, this.clock.signal]);
  }

  get running() { return !!this.state; }
  get pausing() { return this.running && this.signal.aborted; }

  private notifyPause = () => { void this.changed(false); };

  start(limits: BudgetLimits, previous?: LoopBudget) {
    this.started = Date.now();
    this.state = { tokens: 0, calls: 0, elapsedMs: 0, ...previous, limits: restrictBudget(this.ceiling, limits) };
    active.set(this.id, this);
    this.signal.addEventListener("abort", this.notifyPause, { once: true });
    this.schedule();
  }

  snapshot(): LoopBudget | undefined {
    if (!this.state) return;
    return { ...this.state, elapsedMs: this.state.elapsedMs + Math.max(0, Date.now() - this.started),
      tokens: this.state.tokens + this.inFlight, estimated: this.inFlight ? true : this.state.estimated };
  }

  edit(limits: BudgetLimits) {
    if (!this.state || this.signal.aborted) return;
    this.state.limits = restrictBudget(this.ceiling, limits);
    this.schedule();
    void this.changed(true).catch(() => this.clock.abort());
  }

  close() {
    clearTimeout(this.timer);
    this.signal.removeEventListener("abort", this.notifyPause);
    if (active.get(this.id) === this) active.delete(this.id);
  }

  private schedule() {
    clearTimeout(this.timer);
    const b = this.snapshot()!;
    const stop = budgetStop(b);
    if (stop) return this.stop(stop);
    if (b.limits.minutes) {
      const left = b.limits.minutes * 60000 - b.elapsedMs;
      this.timer = setTimeout(() => this.schedule(), Math.min(2147483647, Math.ceil(left)));
    }
  }

  private stop(key: BudgetKey) {
    if (!this.signal.aborted) {
      this.stopped = key;
      this.clock.abort();
    }
  }

  exhausted() {
    if (this.signal.aborted) return this.stopped;
    const b = this.snapshot();
    return b && budgetStop(b);
  }

  check() {
    const b = this.snapshot();
    if (b) {
      const stop = budgetStop(b);
      if (stop) this.stop(stop);
    }
    this.signal.throwIfAborted();
  }

  async *stream(provider: Parameters<typeof streamChat>[0], body: Parameters<typeof streamChat>[1]): AsyncGenerator<StreamDelta> {
    const state = this.state;
    if (!state) return yield* streamChat(provider, body, this.signal);
    this.check();
    const input = estimateRequest(body.messages) + estimateTokens(JSON.stringify(body.tools ?? [])) +
      (body.responseFormat ? estimateTokens(JSON.stringify(body.responseFormat)) : 0);
    const left = (state.limits.tokens ?? Infinity) - state.tokens - input;
    if (left < 1) {
      this.stop("tokens");
      this.signal.throwIfAborted();
    }
    // Il residuo decide se partire. Non troncare la risposta (es. JSON di write_file)
    // con un max_tokens artificiale. Restano validi i parametri espliciti del modello.
    const countCall = async () => {
      this.check();
      state.calls++;
      // Durante lo stream il salvataggio contiene almeno l'input stimato.
      this.inFlight = input;
      try {
        await this.changed(!!(state.limits.calls || state.limits.tokens || state.limits.minutes));
      } catch (e) {
        this.inFlight = 0;
        state.calls--;
        throw e;
      }
      this.signal.throwIfAborted();
    };
    await countCall();
    let usage: ProviderUsage | undefined;
    let chars = 0;
    try {
      for await (const delta of streamChat(provider, body, undefined, countCall)) {
        if (delta.usage) usage = delta.usage;
        chars += (delta.content?.length ?? 0) + (delta.reasoning?.length ?? 0);
        for (const call of delta.toolCalls ?? []) chars += (call.arguments?.length ?? 0) + (call.name?.length ?? 0);
        this.inFlight = input + Math.ceil(chars / 4);
        yield delta;
      }
    } finally {
      const valid = usage && Number.isSafeInteger(usage.input) && usage.input >= 0 &&
        Number.isSafeInteger(usage.output) && usage.output >= 0;
      state.tokens += valid ? usage!.input + usage!.output : input + Math.ceil(chars / 4);
      this.inFlight = 0;
      if (!valid) state.estimated = true;
      this.schedule();
      await this.changed(false);
    }
  }
}

export function budgetStream(provider: Parameters<typeof streamChat>[0], body: Parameters<typeof streamChat>[1],
  signal?: AbortSignal, meter?: BudgetMeter) {
  return meter ? meter.stream(provider, body) : streamChat(provider, body, signal);
}
