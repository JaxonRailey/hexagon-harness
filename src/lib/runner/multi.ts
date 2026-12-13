import type { Chat, ChatMessage, MultiRun, TokenUsage } from "../../types";
import { runTurn } from "../agent";
import { searchDocs } from "../knowledge";
import { activityOf, agentTrace, ANALYSIS_STEPS, reviewBrief, runMulti, taskBrief, type OnTrace } from "../multiagent";
import { newId } from "../storage";
import { startTurn, type SendOptions } from "./turn";
import { prepare } from "./context";
import { singleTurn } from "./single";

/** Messaggi recenti (solo testo): al coordinatore il filo della conversazione, senza strumenti né file. */
function recentText(messages: ChatMessage[], count = 4): ChatMessage[] {
  return messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim() && !m.multi)
    .slice(-count)
    .map((m) => ({ id: m.id, role: m.role, content: m.content.slice(0, 4000), createdAt: m.createdAt }));
}

function addUsage(total: TokenUsage, u?: TokenUsage) {
  if (!u) return;
  total.input += u.input;
  total.output += u.output;
  if (u.cached !== undefined) total.cached = (total.cached ?? 0) + u.cached;
  if (u.estimated) total.estimated = true;
}

/** Attività corrente di un agente: l'ultimo strumento chiamato. */
function lastActivity(messages: ChatMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const call = messages[i].toolCalls?.at(-1);
    if (call?.name) return activityOf(call.name, call.arguments);
  }
  return undefined;
}

/** Riferisce il lavoro di un agente al massimo 4 volte al secondo: con più agenti, ogni pezzo di testo sarebbe troppo. */
function tracker(onTrace: OnTrace) {
  let at = 0;
  return (messages: ChatMessage[]) => {
    if (Date.now() - at < 250) return;
    at = Date.now();
    onTrace(lastActivity(messages), agentTrace(messages));
  };
}

/** Esito di un agente: il resoconto, oppure l'errore (l'interruzione diventa AbortError). */
function outcome(messages: ChatMessage[], signal: AbortSignal): string {
  const last = messages[messages.length - 1];
  if (last?.error) {
    if (signal.aborted) throw new DOMException("Interrotto", "AbortError");
    throw new Error(last.error);
  }
  return last?.content.trim() ?? "";
}

export interface MultiSendOptions extends SendOptions {
  /** Mostra i sotto-task proposti e attende la scelta dell'utente (true = Accetta). */
  propose(run: MultiRun): Promise<boolean>;
}

/**
 * Modalità "Più agenti": il coordinatore decide se dividere; con l'assenso dell'utente gli agenti
 * lavorano in parallelo su aree separate e il revisore unisce, verifica e risponde.
 * Se non conviene dividere o l'utente rifiuta, il turno prosegue come un invio normale.
 */
export async function sendMultiMessage(o: MultiSendOptions): Promise<Chat> {
  const turn = startTurn(o);
  const ctx = await prepare(o, turn);
  // Messaggio dell'assistente che mostra l'operazione; il revisore risponde nei messaggi successivi.
  const holder: ChatMessage = { id: newId(), role: "assistant", content: "", model: o.model, createdAt: Date.now() };
  const usage: TokenUsage = { input: 0, output: 0 };
  let current: MultiRun | undefined;
  const setRun = (run: MultiRun) => {
    current = run;
    const used = usage.input + usage.output ? { ...usage } : undefined;
    const messages = turn.chat.messages.some((m) => m.id === holder.id)
      ? turn.chat.messages.map((m) => (m.id === holder.id ? { ...m, multi: run, usage: used } : m))
      : [...turn.chat.messages, { ...holder, multi: run, usage: used }];
    turn.set({ ...turn.chat, messages, updatedAt: Date.now() });
  };
  const brief = (content: string, withFiles = false): ChatMessage => ({
    id: newId(),
    role: "user",
    content,
    // Allegati e immagini della richiesta servono a chi lavora; al revisore bastano i resoconti.
    attachments: withFiles ? turn.user.attachments : undefined,
    images: withFiles ? turn.user.images : undefined,
    createdAt: Date.now(),
  });
  const changed = new Map<string, string[]>();
  // Gli agenti sono senza domande, comandi, MCP e Go Live: possono toccare solo la propria area.
  const isolated = { mcpServers: [], allowCommands: false, askUser: undefined, inspectPage: undefined, memory: undefined };

  await runMulti({
    async analyze(signal, correction, onTrace) {
      const history = [...recentText(turn.chat.messages.slice(0, -1)), brief(o.text, true)];
      if (correction) history.push({ id: newId(), role: "user", content: correction, createdAt: Date.now() });
      const messages = await runTurn({
        ...ctx.request,
        system: ctx.system({ coordinator: true, canAsk: false, canInspect: false, canRunCommands: false }),
        history,
        toolbox: ctx.toolbox({ ...isolated, mode: "plan" }),
        sources: [],
        signal,
        maxSteps: ANALYSIS_STEPS,
        onUpdate: tracker(onTrace),
      });
      addUsage(usage, messages[messages.length - 1]?.usage);
      return outcome(messages, signal);
    },
    propose: o.propose,
    async runTask(task, signal, onTrace) {
      const sources = searchDocs(ctx.docs, task.instructions);
      const files: string[] = [];
      changed.set(task.id, files);
      const messages = await runTurn({
        ...ctx.request,
        system: ctx.system({
          agent: { title: task.title, area: task.area, contracts: current?.contracts },
          canRunCommands: false,
          canInspect: false,
          canAsk: false,
        }),
        history: [brief(taskBrief(task, o.text), true)],
        toolbox: ctx.toolbox({
          ...isolated,
          writeScope: task.area,
          confirm: (req) => o.confirm({ ...req, agent: task.title }),
          onWrite: (path) => void (files.includes(path) || files.push(path)),
        }),
        sources,
        signal,
        onUpdate: tracker(onTrace),
      });
      // L'ultimo aggiornamento può essere saltato: i passaggi devono restare completi.
      onTrace(undefined, agentTrace(messages));
      addUsage(usage, messages[messages.length - 1]?.usage);
      return outcome(messages, signal) || "—";
    },
    async review(run, signal, onActivity) {
      let activity: string | undefined;
      // Anche il lavoro degli agenti è da verificare: loro non possono eseguire comandi.
      const toolbox = ctx.toolbox({ askUser: undefined, knownFiles: undefined });
      for (const path of [...changed.values()].flat()) toolbox.unverified.wrote(path);
      const messages = await runTurn({
        ...ctx.request,
        // Lo schema vale per la risposta finale, che qui scrive il revisore.
        responseFormat: ctx.responseFormat,
        system: ctx.system({ reviewer: true, canAsk: false }),
        history: [brief(reviewBrief(run, o.text, (t) => changed.get(t.id) ?? []))],
        toolbox,
        verify: ctx.verifier(toolbox),
        sources: [],
        signal,
        onUpdate(messages) {
          // I passaggi del revisore si vedono nella chat dopo la vista degli agenti, come un turno normale.
          const at = turn.chat.messages.findIndex((m) => m.id === holder.id);
          turn.set({ ...turn.chat, messages: [...turn.chat.messages.slice(0, at + 1), ...messages.slice(1)], updatedAt: Date.now() });
          const next = lastActivity(messages);
          if (next && next !== activity) onActivity((activity = next));
        },
      });
      outcome(messages, signal);
    },
    async single() {
      await singleTurn(o, turn, ctx);
    },
    onUpdate: setRun,
  }, o.signal);
  return turn.chat;
}
