import { useState } from "react";
import { locale, t } from "../i18n";
import { fencedHtml, jsonHtml } from "../lib/markdown";
import { activityOf } from "../lib/multiagent";
import { prettyJson } from "../lib/schema";
import { readableArgs } from "../lib/text";
import { ASK_TOOL, parseAsk, type AskQuestion } from "../lib/tools";
import { formatDate } from "../lib/ui";
import type { ChatMessage, Source } from "../types";
import { Elapsed } from "./Elapsed";
import { Icon, type IconName } from "./Icon";
import { ImageList } from "./ImageThumb";
import { LiveTail, useFollow, WaitingRow } from "./LiveText";
import { MarkdownContent as Markdown } from "./MarkdownContent";
import { MultiRunView, type MultiControls } from "./MultiRunView";

const num = (x: number) => x.toLocaleString(locale);

/** Pulsante a sola icona sotto i messaggi: il nome è nel tooltip. */
function MsgButton({ icon, label, onClick }: { icon: IconName; label: string; onClick(): void }) {
  return (
    <button className="msg-btn" title={label} aria-label={label} onClick={onClick}>
      <Icon name={icon} size={15} />
    </button>
  );
}

/** Contenuto di un riquadro: JSON valido e Markdown con blocchi di codice sono colorati, il resto resta testo. */
function codeProps(raw: string, plain: (text: string) => string = (text) => text) {
  const html = /^\s*[{[]/.test(raw) ? jsonHtml(raw) : fencedHtml(raw);
  return html ? { dangerouslySetInnerHTML: { __html: html } } : { children: plain(raw) };
}

/** Ragionamento del modello: durante la generazione ne si vede l'ultima riga, cliccando tutto il testo. */
function ReasoningView({ text, active }: { text: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  const follow = useFollow<HTMLDivElement>(open && active ? text : "");
  return (
    <div className="tool-call">
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="brain" size={14} />
        <span className="reasoning-label">{active ? t.chat.thinking : t.chat.reasoning}</span>
        {active && !open && <LiveTail text={text} />}
        {active && <span className="spinner" />}
        <span className="tool-toggle">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="tool-body">
          <div className="reasoning-text" {...follow}>
            <Markdown text={text} streaming={active} compact />
          </div>
        </div>
      )}
    </div>
  );
}

function toolIcon(name: string): IconName {
  if (name === "run_command") return "terminal";
  if (name.startsWith("mcp__")) return "server";
  if (name === "load_skill" || name === "read_skill_file") return "puzzle";
  if (name === "search_knowledge") return "book";
  if (name === "remember" || name === "forget") return "brain";
  return "tool";
}

function ToolCallView({ name, args, result, writing, onStop }: {
  name: string;
  args: string;
  result?: ChatMessage;
  /** Il modello sta ancora scrivendo gli argomenti. */
  writing: boolean;
  onStop?(): void;
}) {
  const [open, setOpen] = useState(false);
  const argsBox = useFollow<HTMLPreElement>(open && writing ? args : "");
  const resultBox = useFollow<HTMLPreElement>(open && result?.running ? result.content : "");
  const running = !result || result.running;
  const state = running ? "running" : result.error ? "error" : "ok";
  // L'output dei comandi in corso resta visibile mentre arriva.
  const live = name === "run_command" && !!result?.running;
  return (
    <div className={`tool-call tool-${state}`}>
      <button className="tool-head" title={name} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={toolIcon(name)} size={14} />
        <span className="mono tool-name">{activityOf(name, args)}</span>
        {writing && !open && args.length > 80 && <LiveTail text={readableArgs(args)} />}
        {running && <span className="spinner" />}
        {result?.running && <Elapsed since={result.createdAt} />}
        <span className="tool-toggle">{open ? "▾" : "▸"}</span>
      </button>
      {result?.images?.length ? <div className="tool-body"><ImageList images={result.images} /></div> : null}
      {live && !open && (
        <div className="tool-body">
          <pre className="code-block terminal">{result!.content || "…"}</pre>
          {onStop && <button className="btn btn-small" onClick={onStop}>{t.chat.stopCommand}</button>}
        </div>
      )}
      {open && (
        <div className="tool-body">
          <div className="small muted">{t.chat.toolArgs}</div>
          <pre className="code-block" {...argsBox} {...codeProps(args, readableArgs)} />
          {result && (
            <>
              <div className="small muted">{t.chat.toolResult}</div>
              {result.running && !result.content
                ? <div className="small muted">{t.chat.toolRunning}</div>
                : <pre className="code-block" {...resultBox} {...codeProps(result.content)} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Domanda del modello in modalità Plan: risposte suggerite e, per ultima, una risposta libera. */
function AskView({ args, result, onAnswer }: { args: string; result?: ChatMessage; onAnswer?(text: string): void }) {
  const [other, setOther] = useState("");
  let q: AskQuestion | null = null;
  try {
    q = parseAsk(JSON.parse(args || "{}"));
  } catch {
    q = null;
  }
  if (!q) return null;
  const answered = result && !result.running && !result.error;
  const answer = answered ? result.content.replace(/^(Risposta dell'utente|User's answer): /, "") : "";
  const submit = () => {
    if (other.trim() && onAnswer) onAnswer(other.trim());
  };
  return (
    <div className={"ask" + (onAnswer ? " ask-pending" : "")}>
      <div className="ask-question">
        <Icon name="chat" size={15} /> <Markdown text={q.question} compact />
      </div>
      {answered ? (
        <div className="ask-answer"><span className="muted small">{t.chat.askAnswer}</span> {answer}</div>
      ) : onAnswer ? (
        <div className="ask-options">
          {q.options.map((o, i) => (
            <button key={o} className="ask-option" onClick={() => onAnswer(o)}>
              <span className="ask-n">{i + 1}</span> {o}
            </button>
          ))}
          <div className="ask-other">
            <span className="ask-n">{q.options.length + 1}</span>
            <input value={other} placeholder={t.chat.askOther} onChange={(e) => setOther(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()} />
            <button className="btn btn-small btn-primary" onClick={submit} disabled={!other.trim()}>{t.chat.send}</button>
          </div>
        </div>
      ) : result?.error ? null : (
        <div className="muted small">{t.chat.askWaiting}</div>
      )}
    </div>
  );
}

function Sources({ sources }: { sources: Source[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="sources">
      <div className="small muted">{t.chat.sources}</div>
      <div className="source-list">
        {sources.map((s) => (
          <button key={s.n} className={"source" + (open === s.n ? " active" : "")} onClick={() => setOpen(open === s.n ? null : s.n)}>
            <span className="source-n">{s.n}</span> {s.docName} <span className="muted">· {t.prompt.sourcePart(s.chunk + 1)}</span>
          </button>
        ))}
      </div>
      {open !== null && <pre className="source-text">{sources.find((s) => s.n === open)?.text}</pre>}
    </div>
  );
}

/** Messaggio dell'utente in modifica: Invio rifà la risposta da qui, Esc annulla. */
function EditBox({ initial, later, onSubmit, onCancel }: { initial: string; later: number; onSubmit(text: string): void; onCancel(): void }) {
  const [text, setText] = useState(initial);
  const submit = () => text.trim() && onSubmit(text.trim());
  return (
    <div className="bubble bubble-edit">
      <textarea autoFocus rows={Math.min(12, Math.max(2, text.split("\n").length))} value={text}
        onFocus={(e) => e.currentTarget.setSelectionRange(text.length, text.length)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }} />
      <div className="bubble-edit-bar">
        {later > 0 && <span className="small muted grow">{t.rewind.laterTurns(later)}</span>}
        <button className="btn btn-small" onClick={onCancel}>{t.rewind.cancel}</button>
        <button className="btn btn-small btn-primary" disabled={!text.trim()} onClick={submit}>{t.rewind.save}</button>
      </div>
    </div>
  );
}

export function MessageItem({
  message, toolResults, busy, dimmed, details = true, hideUsage, duration, onStopTool, onAnswer, multi, onEdit, editing, onRegenerate,
}: {
  message: ChatMessage;
  toolResults: Map<string, ChatMessage>;
  busy: boolean;
  /** Messaggio già incluso nel riassunto della conversazione compattata. */
  dimmed?: boolean;
  /** Modello, modello usato e token sotto la risposta (funzionalità "Dettagli"). */
  details?: boolean;
  onStopTool?(): void;
  /** Risposta alla domanda in attesa (strumento ask_user), se ce n'è una. */
  onAnswer?(text: string): void;
  /** Controlli della vista "Più agenti" (solo sui messaggi con un'operazione multi-agente). */
  multi?: MultiControls;
  /** I token sono già nel riepilogo del turno. */
  hideUsage?: boolean;
  /** Tempo totale del turno, già formattato (assente se è nel riepilogo). */
  duration?: string;
  /** Messaggio dell'utente: apre la modifica. */
  onEdit?(): void;
  editing?: { later: number; onSubmit(text: string): void; onCancel(): void };
  /** Ultima risposta: la genera di nuovo. */
  onRegenerate?(): void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (message.role === "user" && message.loop) {
    return <div className={"msg loop-step small muted" + (dimmed ? " msg-dimmed" : "")}><Icon name="refresh" size={12} /> {message.content}</div>;
  }
  if (message.role === "user") {
    return (
      <div className={"msg msg-user" + (dimmed ? " msg-dimmed" : "")}>
        {message.task && (
          <span className="task-badge">
            <Icon name="clock" size={12} /> {t.tasks.runLabel(message.task.name, formatDate(message.createdAt))}
          </span>
        )}
        {editing ? (
          <EditBox initial={message.content} later={editing.later} onSubmit={editing.onSubmit} onCancel={editing.onCancel} />
        ) : (
          <div className="bubble">
            {message.content && <Markdown text={message.content} compact />}
            <ImageList images={message.images} />
            {message.attachments && message.attachments.length > 0 && (
              <div className="attachments">
                {message.attachments.map((a) => (
                  <span key={a.path} className="attachment" title={a.path}>
                    <Icon name="file" size={12} /> {a.path}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        {message.notice && <div className="small warn-text msg-notice">{message.notice}</div>}
        {!editing && (
          <div className="msg-actions msg-actions-user">
            {onEdit && <MsgButton icon="pencil" label={t.rewind.editHint} onClick={onEdit} />}
            <MsgButton icon={copied ? "check" : "copy"} label={copied ? t.chat.copied : t.chat.copy} onClick={copy} />
          </div>
        )}
      </div>
    );
  }
  if (message.role !== "assistant") return null;

  const empty = !message.content && !message.toolCalls?.length && !message.error && !message.multi;

  return (
    <div className={"msg msg-assistant" + (dimmed ? " msg-dimmed" : "")}>
      <div className="msg-body">
        {empty && busy && !message.reasoning && <WaitingRow text={t.chat.waiting} />}
        {message.reasoning && <ReasoningView text={message.reasoning} active={empty && busy} />}
        {message.multi && multi && <MultiRunView run={message.multi} controls={multi} />}
        {message.content && (message.structured
          // Risposta con JSON Schema: si mostra come blocco JSON (sempre tramite Markdown).
          ? <div className="msg-json"><Markdown text={"````json\n" + prettyJson(message.content) + "\n````"} /></div>
          : <Markdown text={message.content} streaming={busy} />)}
        {message.toolCalls?.map((c) => {
          const result = toolResults.get(c.id);
          if (c.name === ASK_TOOL) {
            return <AskView key={c.id || c.name} args={c.arguments} result={result} onAnswer={result?.running ? onAnswer : undefined} />;
          }
          return <ToolCallView key={c.id || c.name} name={c.name} args={c.arguments} result={result} writing={busy && !result} onStop={onStopTool} />;
        })}
        {message.nudge && <div className="small muted">{t.chat.nudge}</div>}
        {message.trimmed ? <div className="small muted">{t.context.trimmed(message.trimmed)}</div> : null}
        {message.error && <div className="msg-error">{message.error}</div>}
        {message.sources && message.sources.length > 0 && <Sources sources={message.sources} />}
        {!busy && (message.content || onRegenerate || duration || (details && message.usage && !hideUsage)) && (
          <div className="msg-actions">
            {message.content && <MsgButton icon={copied ? "check" : "copy"} label={copied ? t.chat.copied : t.chat.copy} onClick={copy} />}
            {onRegenerate && <MsgButton icon="refresh" label={t.rewind.regenerateHint} onClick={onRegenerate} />}
            <div className="msg-meta">
              {details && message.model && !message.routedVia && <span className="msg-model" title={message.model}>{message.model}</span>}
              {details && message.routedVia && (
                <span className="msg-model" title={t.chat.routedHint(message.model ?? "", message.routedVia)}>
                  {message.routedVia}
                </span>
              )}
              {details && message.usage && !hideUsage && (
                <span title={`${message.multi ? t.multi.tokens : t.chat.tokensHint}: ${t.chat.tokens(
                  num(message.usage.input + message.usage.output), num(message.usage.input), num(message.usage.output), !!message.usage.estimated,
                  message.usage.cached ? num(message.usage.cached) : undefined,
                )}`}>
                  {t.turn.tokens(num(message.usage.input + message.usage.output), !!message.usage.estimated)}
                </span>
              )}
              {duration && <span title={t.chat.durationHint}>{duration}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
