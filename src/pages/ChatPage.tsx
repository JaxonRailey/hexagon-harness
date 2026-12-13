import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChangesPanel } from "../components/ChangesPanel";
import { ComposerSuggest, type SuggestItem } from "../components/ComposerSuggest";
import { Dropdown } from "../components/Dropdown";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { LoopPlan } from "../components/LoopPlan";
import { LimitPreview, LoopLimits } from "../components/LoopLimits";
import { changeActiveBudget, loopPausing } from "../lib/budgetMeter";
import { MemoryChanges } from "../components/MemoryChanges";
import { WaitingRow } from "../components/LiveText";
import { TurnSummary } from "../components/TurnSummary";
import { Offcanvas } from "../components/Offcanvas";
import { ParamsFields } from "../components/ParamsFields";
import { locale, t } from "../i18n";
import { lazyView } from "../components/lazyView";
import { autoApproved, liveApproval, withApproval } from "../lib/approval";
import { backend } from "../lib/backend";
import { commandControl } from "../lib/commands";
import {
  activeToken,
  applyTemplate,
  fuzzyFilter,
  insertToken,
  loadCustomCommands,
  parseMentions,
  parseSlash,
  parseSwitch,
  type SlashCommand,
} from "../lib/composer";
import { AUTO_COMPACT_AT, compactBoundary, compactChat, contextFill, DEFAULT_CONTEXT_WINDOW } from "../lib/context";
import { MAX_FILES, readAttachment, type PendingFile } from "../lib/attachments";
import { imageMime, MAX_IMAGES, prepareImage, saveImage, type PendingImage } from "../lib/images";
import { mcp } from "../lib/mcp";
import { turnMemoryChanges, undoMemoryTurn } from "../lib/memory";
import { notifyIfAway } from "../lib/notify";
import { configuredProviders, hasProvider, modelLabel, modelOptions, modelUnavailable, normalizeRef, resolveModel } from "../lib/providers";
import { isConfigured } from "../lib/llm";
import { chatAssistantId, chatMode, effective, resumeLoop, sendMessage, sendMultiMessage, type SendOptions } from "../lib/runner";
import { hasParams } from "../lib/params";
import { parseSchema, schemaActive } from "../lib/schema";
import { features, saveChat } from "../lib/storage";
import type { AskQuestion } from "../lib/tools";
import { ask, assistantPreview, baseName, errorText, formatSize } from "../lib/ui";
import { dropSnapshots, laterTurns, rewindEffects, truncateAt } from "../lib/rewind";
import { formatDuration, hasWork, turnSummary } from "../lib/turn";
import { turnChanges, turnsFrom, turnSnapshot, undoableCount, undoTurn } from "../lib/undo";
import { useApp } from "../state";
import type { AgentsFile, ApprovalMode, Attachment, Chat, ChatMessage, ConfirmRequest, Features, ImageRef } from "../types";

/** Comandi integrati, in inglese; quelli legati a una funzionalità compaiono solo se è accesa. */
function builtinCommands(on: Features): SlashCommand[] {
  const all: (SlashCommand & { feature?: keyof Features })[] = [
    { name: "new", description: t.commands.new },
    { name: "plan", description: t.commands.plan, feature: "planMode" },
    { name: "build", description: t.commands.build, feature: "planMode" },
    { name: "compact", description: t.commands.compact },
    { name: "model", description: t.commands.model },
    { name: "autoapprove", description: t.commands.autoapprove },
    { name: "memory", description: t.commands.memory, feature: "memory" },
    { name: "multiagent", description: t.commands.multiagent, feature: "multiAgent" },
    { name: "help", description: t.commands.help },
  ];
  return all.filter((c) => !c.feature || on[c.feature]).map(({ feature: _, ...c }) => ({ ...c, builtin: true }));
}

/** Una sola knowledge per chat; quella dell'assistente è proposta come predefinita. */
function KnowledgeSelect({ value, assistantDefault, disabled, onChange }: {
  value?: string;
  assistantDefault?: string;
  disabled: boolean;
  onChange(id: string): void;
}) {
  const { knowledge } = useApp();
  return (
    <Dropdown
      variant="pill"
      icon="book"
      active={!!value}
      value={value ?? ""}
      disabled={disabled}
      title={knowledge.length ? t.chat.knowledge : t.chat.knowledgeEmpty}
      emptyLabel={t.chat.knowledgeLabel}
      onChange={onChange}
      options={[
        { value: "", label: t.chat.noKnowledge },
        ...knowledge.map((kb) => ({
          value: kb.id,
          label: kb.name,
          hint: [t.knowledge.fileCount(kb.files.length), kb.id === assistantDefault ? t.chat.knowledgeFromAssistant : ""]
            .filter(Boolean)
            .join(" · "),
        })),
      ]}
    />
  );
}

/** Anello con la percentuale di contesto usata; un clic compatta la conversazione. */
function ContextMeter({ used, total, onCompact, disabled }: { used: number; total: number; onCompact(): void; disabled: boolean }) {
  const ratio = Math.min(1, used / total);
  const pct = Math.round(ratio * 100);
  const level = ratio >= AUTO_COMPACT_AT ? "high" : ratio >= 0.7 ? "mid" : "low";
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <button
      className={`context-meter context-${level}`}
      onClick={onCompact}
      disabled={disabled}
      title={t.chat.contextUsage(used.toLocaleString(locale), total.toLocaleString(locale), pct)}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="2.5" />
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
          strokeDasharray={`${c * ratio} ${c}`} transform="rotate(-90 9 9)" />
      </svg>
      {pct}%
    </button>
  );
}

/** Chat il cui loop è già ripartito da solo in questa sessione: un errore non deve farlo ripartire all'infinito. */
const resumedLoops = new Set<string>();

const MessageItem = lazyView(() => import("../components/MessageItem").then(m => m.MessageItem));
const SchemaEditor = lazyView(() => import("../components/SchemaEditor").then(m => m.SchemaEditor));

export function ChatPage() {
  const app = useApp();
  const { current: chat, config, models, assistants, skills, running } = app;
  const [input, setInput] = useState("");
  // Immagini incollate, trascinate o scelte, in attesa dell'invio.
  const [pending, setPending] = useState<PendingImage[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [agentsFiles, setAgentsFiles] = useState<AgentsFile[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [custom, setCustom] = useState<SlashCommand[]>([]);
  const [suggestCursor, setSuggestCursor] = useState(0);
  const [suggestClosed, setSuggestClosed] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  // Messaggio dell'utente in modifica (Modifica → nuovo invio da quel punto).
  const [editing, setEditing] = useState<string | null>(null);
  // Titolo in modifica nell'intestazione.
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  // Pannello sopra il composer: parametri del modello o JSON Schema della chat.
  const [panel, setPanel] = useState<"params" | "schema" | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const [compacting, setCompacting] = useState(false);
  const [phase, setPhase] = useState<{ chatId: string; text: string } | null>(null);
  // Domanda del modello (ask_user, modalità Plan) in attesa di risposta.
  const [pendingAsk, setPendingAsk] = useState<{ chatId: string; resolve(text: string): void } | null>(null);
  // Proposta del coordinatore (modalità "Più agenti") in attesa di Accetta / Esegui con un solo agente.
  const [pendingProposal, setPendingProposal] = useState<{ chatId: string; resolve(ok: boolean): void } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  const on = features(config);
  // Con gli Assistenti spenti l'assistente della chat resta salvato ma non si applica.
  // Workspace della chat: il suo contesto vale solo con la funzionalità accesa.
  const space = on.spaces ? app.spaces.find((s) => s.id === chat.spaceId) : undefined;
  const assistantId = chatAssistantId(chat, space);
  const assistant = on.assistants ? assistants.find((a) => a.id === assistantId) : undefined;
  const eff = effective(chat, assistant, skills, mcp.names(), space);
  const model = normalizeRef(chat.model || assistant?.model || space?.model || config.defaultModel || models[0]?.ref || "", models);
  const target = resolveModel(model, config, models);
  const busy = running.has(chat.id) || compacting;
  const pausing = busy && chat.loop?.status === "running" && loopPausing(chat.id);
  const configured = hasProvider(config);
  const mode = chatMode(chat, config);
  const ctxWindow = models.find((m) => m.ref === model)?.context ?? config.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const fill = contextFill(chat, ctxWindow);
  const changeCount = (chat.changes?.length ?? 0) + (chat.snapshots?.length ?? 0);
  const summaryIndex = chat.summary ? chat.messages.findIndex((m) => m.id === chat.summary!.upToId) : -1;

  const toolResults = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const m of chat.messages) if (m.role === "tool" && m.toolCallId) map.set(m.toolCallId, m);
    return map;
  }, [chat.messages]);

  // AGENTS.md, file per le menzioni @ e comandi personalizzati della cartella di lavoro.
  useEffect(() => {
    let alive = true;
    setFiles([]);
    void loadCustomCommands(eff.workspace).then((c) => alive && setCustom(c)).catch(() => {});
    if (!eff.workspace) {
      setAgentsFiles([]);
      return;
    }
    void backend().then(async (b) => {
      const agents = await b.findAgentsMd(eff.workspace!).catch(() => []);
      if (alive) setAgentsFiles(agents);
    });
    return () => {
      alive = false;
    };
  }, [eff.workspace]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  useEffect(() => {
    setError("");
    setNotice("");
    setShowChanges(false);
    setEditing(null);
    setTitleDraft(null);
    stick.current = true;
    inputRef.current?.focus();
  }, [chat.id]);

  useEffect(() => setPanel(null), [chat.id]);

  const update = (patch: Partial<Chat>) => {
    const next = { ...chat, ...patch };
    app.setCurrent(next);
    if (next.messages.length) void saveChat(next).then(app.reloadChats);
    return next;
  };

  const setMode = (m: "plan" | "build") => update({ mode: m === "build" ? undefined : m });

  const [, rerender] = useState(0);
  const approval: ApprovalMode = liveApproval.get(chat.id) ?? chat.approval ?? "ask";

  const setApproval = (chatId: string, mode: ApprovalMode) => {
    liveApproval.set(chatId, mode);
    rerender((n) => n + 1);
    // A turno fermo si salva subito; durante un turno la salva il turno stesso (withApproval).
    if (chatId === chat.id && !running.has(chatId)) update({ approval: mode === "auto" ? "auto" : undefined });
  };

  /** Conferme di questa chat: con "Approva sempre" passano da sole. */
  const chatConfirm = (chatId: string, signal?: AbortSignal) => (req: ConfirmRequest) =>
    // Memoria e comandi distruttivi si chiedono comunque.
    autoApproved(chatId, req)
      ? Promise.resolve(true)
      : app.confirm(req, { onAlways: () => setApproval(chatId, "auto"), signal, onStop: req.agent ? () => app.stop(chatId) : undefined });

  const live = async (root: string) => {
    try {
      await app.goLive(root);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const pickFolder = async () => {
    const folder = await (await backend()).pickFolder(t.chat.chooseFolder);
    if (folder) update({ workspace: folder });
  };

  // ---------------------------------------------------------------- suggerimenti @ e /

  const token = suggestClosed ? null : activeToken(input, caret);
  const builtin = useMemo(() => builtinCommands(on), [on.planMode, on.memory, on.multiAgent]);
  const commands = useMemo(() => [...builtin, ...custom.filter((c) => !builtin.some((b) => b.name === c.name))], [builtin, custom]);

  useEffect(() => {
    // I file della cartella si leggono la prima volta che serve un suggerimento @.
    if (token?.kind !== "@" || !eff.workspace || files.length) return;
    void backend()
      .then((b) => b.list(eff.workspace!, "", true))
      .then((entries) => setFiles(entries.filter((e) => !e.isDir).map((e) => e.path)))
      .catch(() => {});
  }, [token?.kind, eff.workspace, files.length]);

  const suggestions: SuggestItem[] = useMemo(() => {
    if (!token) return [];
    if (token.kind === "@") {
      if (!eff.workspace) return [];
      return fuzzyFilter(files, token.query, (f) => f, 40).map((f) => ({ key: f, label: f, icon: "file" as const }));
    }
    return fuzzyFilter(commands, token.query, (c) => c.name, 40).map((c) => ({
      key: c.name,
      label: "/" + c.name,
      hint: c.description || (c.builtin ? "" : t.chat.customCommand),
      icon: (c.builtin ? "spark" : "terminal") as "spark" | "terminal",
    }));
  }, [token?.kind, token?.query, files, commands, eff.workspace]);

  useEffect(() => setSuggestCursor(0), [token?.kind, token?.query]);

  const pickSuggestion = (index: number) => {
    const item = suggestions[index];
    if (!item || !token) return;
    const value = token.kind === "@" ? "@" + item.key : "/" + item.key;
    const next = insertToken(input, caret, token.start, value);
    setInput(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  // ---------------------------------------------------------------- compattazione, annullamento

  const compact = async (chatToCompact: Chat = chat): Promise<Chat | null> => {
    if (compactBoundary(chatToCompact.messages) < 0) {
      setNotice(t.chat.compactTooShort);
      return null;
    }
    if (!target) {
      setError(t.chat.noModelSelected);
      return null;
    }
    setCompacting(true);
    setError("");
    try {
      const next = await compactChat(chatToCompact, target.provider, target.model);
      app.updateChat(next);
      await saveChat(next);
      setNotice(t.chat.compacted);
      return next;
    } catch (e) {
      setError(errorText(e));
      return null;
    } finally {
      setCompacting(false);
    }
  };

  const commitTitle = async () => {
    if (titleDraft === null) return;
    setTitleDraft(null);
    if (titleDraft.trim() !== chat.title) await app.renameChat(chat.id, titleDraft);
  };

  const undo = async (turnId: string) => {
    const count = turnChanges(chat, turnId).length;
    const snapshot = turnSnapshot(chat, turnId);
    // Con un'istantanea la conferma la chiede undoTurn, con il riepilogo dei file.
    if (!snapshot && !(await ask(t.chat.undoConfirm(count)))) return;
    try {
      const next = await undoTurn(chat, turnId, ask, { conflict: t.chat.undoConflict, snapshot: t.chat.undoSnapshot });
      if (!next) return;
      app.updateChat(next);
      await saveChat(next);
      setNotice(snapshot ? t.chat.undoSnapshotDone : t.chat.undoDone(count));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const undoMemory = async (turnId: string) => {
    try {
      const next = await undoMemoryTurn(chat, turnId, ask);
      if (!next) return;
      app.updateChat(next);
      await saveChat(next);
    } catch (e) {
      setError(errorText(e));
    }
  };

  // ---------------------------------------------------------------- invio

  /** Comandi integrati; restituisce il testo da inviare (comandi personalizzati) o null se gestito qui. */
  const runSlash = async (text: string): Promise<string | null> => {
    const slash = parseSlash(text);
    if (!slash) return text;
    // Un comando integrato di una funzionalità spenta non esiste: cade su «sconosciuto» (o su un comando personalizzato).
    const known = builtin.some((c) => c.name === slash.name);
    /** Comandi on/off: stesso effetto dei pulsanti del composer. */
    const toggle = (current: boolean, apply: (value: boolean) => void, label: (value: boolean) => string) => {
      const value = parseSwitch(slash.args, current);
      if (value === null) return setError(t.chat.badSwitch(slash.name));
      apply(value);
      setNotice(label(value));
    };
    switch (known ? slash.name : "") {
      case "new":
        app.newChat({ assistantId: chat.assistantId, spaceId: chat.spaceId });
        return null;
      case "plan":
      case "build":
        setMode(slash.name as "plan" | "build");
        return null;
      case "compact":
        await compact();
        return null;
      case "autoapprove":
        toggle(approval === "auto", (v) => setApproval(chat.id, v ? "auto" : "ask"), (v) => (v ? t.chat.approvalAuto : t.chat.approvalAsk));
        return null;
      case "memory":
        toggle(chat.memory !== false, (v) => update({ memory: v ? undefined : false }), (v) => (v ? t.chat.memoryOn : t.chat.memoryOff));
        return null;
      case "multiagent":
        toggle(!!chat.multi, (v) => update({ multi: v ? true : undefined }), (v) => (v ? t.chat.multiOn : t.chat.multiOff));
        return null;
      case "model": {
        const found = fuzzyFilter(models, slash.args, (m) => m.id, 1)[0];
        if (!slash.args || !found) setError(t.chat.modelNotFound(slash.args));
        else {
          update({ model: found.ref });
          setNotice(t.chat.modelChanged(modelLabel(found.ref, config)));
        }
        return null;
      }
      case "help":
        setNotice(commands.map((c) => `/${c.name} — ${c.description}`).join("\n"));
        return null;
    }
    const customCmd = custom.find((c) => c.name === slash.name);
    if (customCmd?.template) return applyTemplate(customCmd.template, slash.args);
    setError(t.chat.unknownCommand(slash.name));
    return null;
  };

  /**
   * Allega file al prossimo messaggio (incollati, trascinati o scelti): le immagini supportate dai modelli
   * vanno come immagini, tutti gli altri file come testo (PDF e DOCX estratti, binari solo nominati).
   */
  const addFiles = async (files: File[]) => {
    const isImage = (f: File) => !!imageMime(f.name) || ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(f.type);
    const images = files.filter(isImage);
    const others = files.filter((f) => !isImage(f));
    const free = MAX_FILES - pendingFiles.length;
    if (others.length > free) setError(t.chat.tooManyFiles(MAX_FILES));
    for (const file of others.slice(0, Math.max(0, free))) {
      try {
        const read = await readAttachment(file);
        setPendingFiles((p) => [...p, read]);
      } catch (e) {
        setError(t.chat.fileError(file.name, errorText(e)));
      }
    }
    if (!images.length) return;
    const room = MAX_IMAGES - pending.length;
    if (images.length > room) setError(t.chat.tooManyImages(MAX_IMAGES));
    for (const file of images.slice(0, Math.max(0, room))) {
      try {
        const img = await prepareImage(file, file.name || "immagine.png");
        setPending((p) => [...p, img]);
      } catch (e) {
        setError(t.chat.imageError(file.name, errorText(e)));
      }
    }
  };

  const removePending = (index: number) =>
    setPending((p) => {
      URL.revokeObjectURL(p[index].preview);
      return p.filter((_, i) => i !== index);
    });

  /**
   * Legge i file menzionati con @percorso: i file di testo diventano allegati, le immagini si copiano
   * nella cartella dati della chat. Quelli inesistenti restano testo normale.
   */
  const readMentions = async (text: string, chatId: string): Promise<{ attachments: Attachment[]; images: ImageRef[] }> => {
    const out = { attachments: [] as Attachment[], images: [] as ImageRef[] };
    if (!eff.workspace) return out;
    const b = await backend();
    for (const path of parseMentions(text)) {
      const mime = imageMime(path);
      if (mime) {
        const bytes = await b.readBytes(eff.workspace, path).catch(() => null);
        if (bytes) out.images.push(await saveImage(chatId, { name: path, mime, bytes }));
        continue;
      }
      const content = await b.read(eff.workspace, path).catch(() => null);
      if (content !== null) out.attachments.push({ path, content });
    }
    return out;
  };

  /** Attende la scelta dell'utente; si annulla se la generazione viene fermata. */
  const askUser = (chatId: string) => (q: AskQuestion, signal?: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      void notifyIfAway(t.notify.questionTitle, q.question, "attention");
      const done = () => setPendingAsk((p) => (p?.chatId === chatId ? null : p));
      signal?.addEventListener("abort", () => {
        done();
        reject(new DOMException("Interrotto", "AbortError"));
      }, { once: true });
      setPendingAsk({ chatId, resolve: (text) => { done(); resolve(text); } });
    });

  const question = pendingAsk?.chatId === chat.id ? pendingAsk : null;

  /** Attende Accetta o Esegui con un solo agente; si annulla se l'operazione viene fermata. */
  const propose = (chatId: string, signal: AbortSignal) => () =>
    new Promise<boolean>((resolve, reject) => {
      void notifyIfAway(t.multi.proposalTitle, t.multi.proposalBody, "attention");
      const done = () => setPendingProposal((p) => (p?.chatId === chatId ? null : p));
      signal.addEventListener("abort", () => {
        done();
        reject(new DOMException("Interrotto", "AbortError"));
      }, { once: true });
      setPendingProposal({ chatId, resolve: (ok) => { done(); resolve(ok); } });
    });

  const proposal = pendingProposal?.chatId === chat.id ? pendingProposal : null;

  const answer = (text: string) => {
    question?.resolve(text);
    setInput("");
    setCaret(0);
    stick.current = true;
  };

  const send = async () => {
    const raw = input.trim();
    // Con una domanda in attesa, il testo scritto è la risposta libera.
    if (raw && question) return answer(raw);
    if ((!raw && !pending.length && !pendingFiles.length) || busy) return;
    setError("");
    setNotice("");
    setInput("");
    setCaret(0);
    const text = await runSlash(raw);
    if (text === null) return;
    // Il testo torna nel composer, per correggere lo schema o scegliere il modello.
    const problem = sendProblem();
    if (problem) {
      setInput(raw);
      return setError(problem);
    }

    const { attachments, images: mentioned } = await readMentions(text, chat.id);
    const queued = pending;
    setPending([]);
    attachments.push(...pendingFiles.map((f) => ({ path: f.name, content: f.content })));
    setPendingFiles([]);
    const images = [...(await Promise.all(queued.map((img) => saveImage(chat.id, img)))), ...mentioned].slice(0, MAX_IMAGES);
    queued.forEach((img) => URL.revokeObjectURL(img.preview));
    await runOn(chat, text, attachments, images);
  };

  /** Perché non si può inviare ora (JSON Schema non valido, modello mancante), oppure null. */
  const sendProblem = (): string | null => {
    const schemaCheck = on.schema && schemaActive(chat.schema) ? parseSchema(chat.schema) : null;
    if (schemaCheck && "error" in schemaCheck) return t.schema.invalidSend(schemaCheck.error);
    if (!target) return model ? modelUnavailable(model, config) : t.chat.noModelSelected;
    return null;
  };

  /**
   * Modifica e Rigenera: toglie il messaggio `turnId` e ciò che segue, poi lo invia di nuovo con `text`.
   * Se le risposte tolte avevano modificato file o memoria, chiede se annullare anche quelle modifiche.
   */
  const rewind = async (turnId: string, text: string) => {
    const original = chat.messages.find((m) => m.id === turnId);
    if (!original || busy || !text.trim()) return;
    const problem = sendProblem();
    if (problem) return setError(problem);
    setError("");
    setNotice("");
    let base = chat;
    const effects = rewindEffects(base, turnId);
    if (effects.files || effects.commands || effects.memory) {
      const undoIt = await ask(t.rewind.effects(effects), {
        title: t.rewind.effectsTitle, confirmLabel: t.rewind.undoEffects, cancelLabel: t.rewind.keepEffects,
      });
      try {
        // Dal turno più recente al più vecchio, come si annullerebbero a mano.
        for (const id of turnsFrom(chat, turnId).reverse()) {
          if (!undoIt) break;
          if (undoableCount(base, id) > 0) {
            const next = await undoTurn(base, id, ask, { conflict: t.chat.undoConflict, snapshot: t.chat.undoSnapshot });
            if (!next) return;
            base = next;
          }
          if (turnMemoryChanges(base, id).some((c) => !c.undone)) {
            const next = await undoMemoryTurn(base, id, ask);
            if (!next) return;
            base = next;
          }
        }
      } catch (e) {
        return setError(errorText(e));
      }
    }
    const cut = truncateAt(base, turnId);
    await dropSnapshots(base, cut);
    // Con il testo modificato si rileggono i file nuovi citati con @; allegati e immagini già presenti restano.
    let attachments = original.attachments ?? [];
    let images = original.images ?? [];
    if (text !== original.content) {
      const before = new Set(parseMentions(original.content));
      const fresh = await readMentions(text, cut.id);
      const now = new Set(parseMentions(text));
      attachments = [
        ...attachments.filter((a) => !before.has(a.path) || now.has(a.path)),
        ...fresh.attachments.filter((a) => !before.has(a.path)),
      ];
      images = [...images, ...fresh.images.filter((img) => !before.has(img.name))].slice(0, MAX_IMAGES);
    }
    setEditing(null);
    app.updateChat(cut);
    await saveChat(cut);
    await runOn(cut, text, attachments, images);
  };

  /**
   * Esegue un turno sulla chat `start` con il messaggio dato (dall'invio, da Modifica o da Rigenera).
   * `resume`: nessun messaggio, riparte il loop della chat.
   */
  const runOn = async (start: Chat, text: string, attachments: Attachment[], images: ImageRef[], resume = false) => {
    if (!target) return;
    stick.current = true;
    let base = start;
    // Finestra di contesto quasi piena: prima si riassumono i messaggi vecchi.
    if (!resume && fill && fill.ratio >= AUTO_COMPACT_AT && compactBoundary(start.messages) >= 0) {
      setNotice(t.chat.autoCompacting);
      base = (await compact(start)) ?? start;
    }
    const controller = new AbortController();
    const chatId = base.id;
    app.setRunning(chatId, controller);
    if (!liveApproval.has(chatId)) liveApproval.set(chatId, base.approval ?? "ask");
    let savedOnce = false;
    try {
      const options: SendOptions = {
        chat: base,
        text,
        attachments,
        images,
        provider: target.provider,
        model: target.model,
        config,
        assistant,
        space,
        skills,
        mcpNames: mcp.names(),
        confirm: (req, signal) => chatConfirm(chatId, signal ?? controller.signal)(req),
        signal: controller.signal,
        onUpdate(raw) {
          const c = withApproval(raw);
          app.updateChat(c);
          if (!savedOnce && !resume) {
            savedOnce = true;
            void saveChat(c).then(app.reloadChats);
          }
        },
        onAgents: setAgentsFiles,
        onPhase: (text) => setPhase({ chatId, text }),
        askUser: askUser(chatId),
        onLiveStarted: app.noteLive,
        contextWindow: ctxWindow,
        save: (raw) => saveChat(withApproval(raw)),
      };
      // Con "Più agenti" il coordinatore decide se dividere; altrimenti è l'invio di sempre.
      const final = resume
        ? await resumeLoop(options)
        : base.multi && on.multiAgent
          ? await sendMultiMessage({ ...options, propose: propose(chatId, controller.signal) })
          : await sendMessage(options);
      const saved = withApproval(final);
      app.updateChat(saved);
      await saveChat(saved);
      // A compito finito suona e avvisa con una notifica se l'app non è in primo piano (non se l'utente ha fermato la risposta).
      if (!controller.signal.aborted) {
        const reply = [...saved.messages].reverse().find((m) => m.role === "assistant");
        const name = saved.title || t.chat.untitled;
        if (saved.loop?.status === "paused" && (resume || saved.loop !== base.loop)) {
          void notifyIfAway(t.loop.pausedTitle(name), saved.loop.error ?? t.loop.reason[saved.loop.reason ?? "error"], "done");
        } else if (saved.loop?.review && saved.loop !== base.loop) {
          void notifyIfAway(t.loop.verdict[saved.loop.review.outcome], name, "done");
        } else if (reply?.error) void notifyIfAway(t.notify.errorTitle(name), reply.error, "done");
        else void notifyIfAway(t.notify.doneTitle(name), reply?.content || t.notify.noText, "done");
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPhase(null);
      app.setRunning(chatId, null);
      void app.reloadChats();
    }
  };

  // Loop rimasto attivo senza nessuno che lo esegua: l'app si è chiusa a metà. Riparte una volta per sessione.
  const loopWaiting = chat.loop?.status === "running" && !running.has(chat.id) && !!target;
  useEffect(() => {
    if (!loopWaiting || resumedLoops.has(chat.id)) return;
    resumedLoops.add(chat.id);
    void runOn(chat, "", [], [], true);
  }, [loopWaiting, chat.id]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (token && suggestions.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        return setSuggestCursor((c) => Math.min(suggestions.length - 1, c + 1));
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        return setSuggestCursor((c) => Math.max(0, c - 1));
      }
      // Con Invio su una voce già scritta per intero (es. "/compatta") si invia direttamente.
      const complete = suggestions[suggestCursor]?.key.toLowerCase() === token.query.toLowerCase();
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !complete)) {
        e.preventDefault();
        return pickSuggestion(suggestCursor);
      }
    }
    if (token && e.key === "Escape") {
      e.preventDefault();
      return setSuggestClosed(true);
    }
    if (on.planMode && e.key === "Tab" && !e.shiftKey && !e.ctrlKey) {
      // Come in OpenCode: Tab passa da Plan a Build e viceversa.
      e.preventDefault();
      return setMode(mode === "plan" ? "build" : "plan");
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const modelChoices = modelOptions(models, config, model);

  const useSuggestion = (text: string) => {
    setInput(text);
    inputRef.current?.focus();
  };

  /** Ultimo messaggio dell'assistente di ogni turno: lì si mostra il riepilogo delle modifiche. */
  const turnEnds = useMemo(() => {
    const ends = new Map<string, string>();
    let turnId = "";
    for (const m of chat.messages) {
      if (m.role === "user") turnId = m.id;
      else if (m.role === "assistant" && turnId) ends.set(turnId, m.id);
    }
    return new Map([...ends.entries()].map(([turn, msg]) => [msg, turn]));
  }, [chat.messages]);
  const lastTurn = [...chat.messages].reverse().find((m) => m.role === "user");

  return (
    <div className="chat-page">
      <header className="chat-header">
        <div className="chat-title">
          {/* Durante un turno non si rinomina: il turno risalverebbe il titolo vecchio. */}
          <h2>
            {titleDraft !== null ? (
              <input className="chat-title-input" autoFocus value={titleDraft} aria-label={t.chat.renameTitle}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitTitle()}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") void commitTitle();
                  if (e.key === "Escape") setTitleDraft(null);
                }} />
            ) : chat.messages.length > 0 && !busy ? (
              <button className="chat-title-btn" title={t.chat.renameTitle} onClick={() => setTitleDraft(chat.title)}>
                {chat.title || (assistant ? assistant.name : t.chat.untitled)}
              </button>
            ) : (
              chat.title || (assistant ? assistant.name : t.chat.untitled)
            )}
          </h2>
        </div>
        <div className="toolbar">
          {on.assistants && <Dropdown
            variant="pill"
            icon="bot"
            active={!!assistant}
            value={assistantId ?? ""}
            disabled={chat.messages.length > 0}
            title={chat.messages.length ? t.chat.lockedAssistant : t.chat.assistant}
            onChange={(id) => update({ assistantId: id || undefined })}
            emptyLabel={t.chat.assistantLabel}
            options={[
              { value: "", label: t.chat.noAssistant },
              ...assistants.map((a) => ({ value: a.id, label: a.name, hint: assistantPreview(a).slice(0, 80) || undefined })),
            ]}
          />}

          {on.knowledge && <KnowledgeSelect
            value={eff.knowledgeId}
            assistantDefault={assistant?.knowledgeId ?? space?.knowledgeId}
            disabled={busy}
            onChange={(id) => update({ knowledgeId: id })}
          />}

          <div className={"pill" + (eff.workspace ? " pill-on" : "")}>
            <button className="pill-btn" onClick={pickFolder} disabled={busy} title={eff.workspace ?? t.chat.chooseFolder}>
              <Icon name="folder" size={15} /> {eff.workspace ? baseName(eff.workspace) : t.chat.projectLabel}
            </button>
            {chat.workspace && (
              <button className="pill-x" title={t.chat.removeFolder} onClick={() => update({ workspace: undefined })}>
                <Icon name="x" size={13} />
              </button>
            )}
          </div>

          {eff.workspace && on.goLive && (
            app.liveServers[eff.workspace] ? (
              <div className="pill pill-live">
                <button className="pill-btn" onClick={() => void live(eff.workspace!)}
                  title={t.chat.liveOpen(`http://127.0.0.1:${app.liveServers[eff.workspace]}/`)}>
                  <Icon name="broadcast" size={15} /> {t.chat.livePort(app.liveServers[eff.workspace])}
                </button>
                <button className="pill-x" title={t.chat.liveStop} onClick={() => void app.stopLive(eff.workspace!).catch((e) => setError(errorText(e)))}>
                  <Icon name="x" size={13} />
                </button>
              </div>
            ) : (
              <button className="pill pill-plain" onClick={() => void live(eff.workspace!)} title={t.chat.goLiveHint}>
                <Icon name="broadcast" size={15} /> {t.chat.goLive}
              </button>
            )
          )}

          {space && (
            <button className="pill pill-plain pill-on" onClick={() => app.openSpace(space.id)} title={t.spaces.settings}>
              <Icon name="layers" size={15} /> {space.name}
            </button>
          )}

          {changeCount > 0 && (
            <button className={"pill pill-plain" + (showChanges ? " pill-on" : "")} onClick={() => setShowChanges(!showChanges)}>
              <Icon name="undo" size={15} /> {t.chat.changes(changeCount)}
            </button>
          )}
        </div>
      </header>

      {!configured && (
        <div className="banner banner-warn">
          {config.providers.some(isConfigured) ? t.chat.allProvidersOff : t.chat.notConfigured}{" "}
          <button className="link-btn" onClick={() => app.setView("providers")}>{t.chat.goToSettings}</button>
        </div>
      )}
      {/* Un avviso per ogni provider che non risponde: si riprova o si ignora uno alla volta. */}
      {configured && app.providerAlerts.map((a) => {
        const busy = app.modelsLoading || app.retryingProviders.has(a.id);
        return (
          <div key={a.id} className="banner banner-error">
            <span className="banner-text">
              {configuredProviders(config).length > 1 && <strong>{a.name}: </strong>}
              {a.message}
            </span>
            <button className="btn btn-small" disabled={busy} onClick={() => void app.retryProvider(a.id)}>
              <Icon name="refresh" size={14} className={busy ? "spin" : undefined} />
              {busy ? t.chat.retrying : t.chat.retryModels}
            </button>
            <button className="btn btn-small" title={t.chat.ignoreProviderHint} onClick={() => app.ignoreProvider(a.id)}>
              {t.chat.ignoreProvider}
            </button>
          </div>
        );
      })}

      <div className="chat-body">
        <div
          className="messages"
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {chat.messages.length === 0 ? (
            <div className="empty">
              <img className="empty-logo" src="/icon.png" alt="" />
              <h1 className="gradient-text">{assistant ? assistant.name : t.chat.emptyTitle}</h1>
              <p className="muted">{assistant?.description || t.chat.emptyHint}</p>
              <div className="suggestions">
                {t.chat.suggestions.map((s) => (
                  <button key={s.title} className="suggestion" onClick={() => useSuggestion(s.prompt)}>
                    <strong>{s.title}</strong>
                    <span>{s.prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="messages-inner">
              {chat.messages.map((m, i) => {
                const prev = chat.messages.slice(0, i).reverse().find((x) => x.role !== "tool");
                const endsTurn = turnEnds.get(m.id);
                const last = i === chat.messages.length - 1;
                const summary = endsTurn && !(busy && last) ? turnSummary(chat, endsTurn) : null;
                const withSummary = !!summary && hasWork(summary);
                // Rigenera solo sull'ultima risposta; le esecuzioni delle attività pianificate non si rifanno.
                const regenerable = !!endsTurn && endsTurn === lastTurn?.id && !lastTurn.task && !lastTurn.loop && !busy;
                const editable = m.role === "user" && !m.task && !m.loop && !busy;
                return (
                  <Fragment key={m.id}>
                    <MessageItem
                      message={m}
                      toolResults={toolResults}
                      busy={busy && last}
                      dimmed={i <= summaryIndex}
                      details={on.details}
                      hideUsage={withSummary}
                      duration={!withSummary && summary?.duration !== undefined ? formatDuration(summary.duration) : undefined}
                      onEdit={editable ? () => setEditing(m.id) : undefined}
                      editing={editing === m.id ? {
                        later: laterTurns(chat, m.id),
                        onSubmit: (text) => void rewind(m.id, text),
                        onCancel: () => setEditing(null),
                      } : undefined}
                      onRegenerate={regenerable ? () => void rewind(endsTurn!, lastTurn!.content) : undefined}
                      onStopTool={() => commandControl.stopAll()}
                      onAnswer={question ? answer : undefined}
                      multi={m.multi ? {
                        prompt: prev?.role === "user" ? prev.content : "",
                        running: running.has(chat.id),
                        onAccept: proposal && m.multi.status === "proposal" ? () => proposal.resolve(true) : undefined,
                        onDecline: proposal && m.multi.status === "proposal" ? () => proposal.resolve(false) : undefined,
                        onCancel: () => app.stop(chat.id),
                      } : undefined}
                    />
                    {m.finalPlan && <LoopPlan tasks={m.finalPlan} />}
                    {m.goalReview && (
                      <div className={`banner ${m.goalReview.outcome === "verified" ? "banner-info" : "banner-warn"}`}>
                        <strong>{t.loop.verdict[m.goalReview.outcome]}</strong>
                        <Markdown text={m.goalReview.detail} compact />
                      </div>
                    )}
                    {withSummary && (
                      <TurnSummary summary={summary!} tokens={on.details} undoable={undoableCount(chat, endsTurn!) > 0} disabled={busy}
                        onShowFiles={() => setShowChanges(true)} onUndo={() => void undo(endsTurn!)} />
                    )}
                    {endsTurn && !(busy && last) && (
                      <MemoryChanges changes={turnMemoryChanges(chat, endsTurn)} disabled={busy}
                        onUndo={() => void undoMemory(endsTurn)} onOpen={() => app.setView("memory")} />
                    )}
                    {i === summaryIndex && chat.summary && (
                      <div className="summary-divider">
                        <button className="summary-label" onClick={() => setShowSummary(!showSummary)}>
                          <Icon name="compress" size={13} /> {t.chat.compactedDivider} · {showSummary ? t.chat.hideSummary : t.chat.showSummary}
                        </button>
                        {showSummary && <div className="summary-text"><Markdown text={chat.summary.text} compact /></div>}
                      </div>
                    )}
                  </Fragment>
                );
              })}
              {/* Prima della prima risposta: preparazione del contesto o riassunto automatico. */}
              {busy && chat.messages[chat.messages.length - 1]?.role === "user" && (
                <div className="msg msg-assistant">
                  <div className="msg-body">
                    <WaitingRow text={compacting ? t.chat.compacting : phase?.chatId === chat.id ? phase.text : t.chat.waiting} />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        {showChanges && <ChangesPanel chat={chat} busy={busy} onUndo={undo} onClose={() => setShowChanges(false)} />}
      </div>

      <div className="composer-area">
        {error && <div className="banner banner-error">{error}</div>}
        {notice && !error && (
          <div className="banner banner-info banner-notice">
            <span className="grow">{notice}</span>
            <button className="icon-btn" onClick={() => setNotice("")}><Icon name="x" size={13} /></button>
          </div>
        )}
        {chat.loop && chat.loop.status !== "done" && (
          <div className={`banner loop-bar ${chat.loop.reason === "budget" || chat.loop.reason === "stalled" || chat.loop.watch?.warning ? "banner-warn" : "banner-info"}`}>
            <Icon name="refresh" size={14} className={chat.loop.status === "running" ? "spin" : undefined} />
            <span className="grow">
              <strong>{chat.loop.status === "running" ? t.loop.running(chat.loop.turns, chat.loop.limit) : t.loop.stopped(chat.loop.turns)}</strong>
              {" · "}{pausing ? <span role="status">{t.loop.pausing}</span> : chat.loop.reason ? chat.loop.error ?? t.loop.reason[chat.loop.reason] : chat.loop.goal}
              {chat.loop.status === "running" && chat.loop.watch?.warning && <span role="status"> · {t.loop.stallWarning}</span>}
            </span>
            {chat.loop.status === "paused" && (
              <button className="btn btn-small" disabled={busy || !target} onClick={() => void runOn(chat, "", [], [], true)}>{t.loop.resume}</button>
            )}
            {chat.loop.plan && <LoopPlan key={chat.loop.startId} tasks={chat.loop.plan} />}
            {chat.loop.budget && <LoopLimits key={chat.id} id={chat.id} budget={chat.loop.budget}
              running={chat.loop.status === "running"} ceiling={config.loopBudget} save={pausing ? undefined : limits => {
                if (!changeActiveBudget(chat.id, limits) && !busy && chat.loop?.budget) {
                  update({ loop: { ...chat.loop, budget: { ...chat.loop.budget, limits } } });
                }
              }} />}
          </div>
        )}
        {chat.loop?.status === "done" && chat.loop.budget && chat.loop.startId === chat.messages.findLast(m => m.role === "user" && !m.loop)?.id &&
          <div className="banner banner-info"><LoopLimits id={chat.id} running={false} budget={chat.loop.budget} /></div>}
        {!busy && input && on.skills && mode === "build" && !(chat.multi && on.multiAgent) && eff.skills.some(s => s.loop) &&
          <LimitPreview text={input} ceiling={config.loopBudget} />}
        <div className="composer-wrap">
          {panel === "params" && on.params && (
            <Offcanvas title={t.params.title} icon="sliders" onClose={closePanel}>
              <p className="small muted">{t.params.panelIntro}</p>
              <ParamsFields value={chat.params} fallback={config.modelParams} resetHint={t.params.resetChatHint}
                onChange={(p) => update({ params: hasParams(p) ? p : undefined })} />
            </Offcanvas>
          )}
          {panel === "schema" && on.schema && (
            <Offcanvas title={t.schema.title} icon="braces" onClose={closePanel}
              actions={chat.schema && (
                <button className="link-btn small" onClick={() => update({ schema: undefined })}>{t.schema.remove}</button>
              )}>
              <SchemaEditor value={chat.schema} onChange={(schema) => update({ schema })} />
            </Offcanvas>
          )}
          {token && (token.kind === "/" || eff.workspace) && (
            <ComposerSuggest
              title={token.kind === "@" ? t.chat.suggestFiles : t.chat.suggestCommands}
              items={suggestions}
              cursor={suggestCursor}
              empty={t.common.noResults}
              onPick={pickSuggestion}
              onHover={setSuggestCursor}
            />
          )}
          <div
            className={`composer composer-${mode}` + (busy ? " composer-busy" : "") + (dragging ? " composer-drop" : "")}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              setDragging(false);
              void addFiles([...e.dataTransfer.files]);
            }}
          >
            {dragging && <div className="composer-drop-hint">{t.chat.dropImages}</div>}
            {pendingFiles.length > 0 && (
              <div className="pending-files">
                {pendingFiles.map((f, i) => (
                  <span key={`${f.name}-${i}`} className="pending-file" title={f.readable ? f.name : `${f.name} — ${t.chat.fileBinary}`}>
                    <Icon name="file" size={13} /> {f.name} <span className="muted">{formatSize(f.size)}</span>
                    <button className="pending-file-x" title={t.chat.removeFile} onClick={() => setPendingFiles((p) => p.filter((_, j) => j !== i))}>
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {pending.length > 0 && (
              <div className="pending-images">
                {pending.map((img, i) => (
                  <div key={img.preview} className="pending-image" title={img.name}>
                    <img src={img.preview} alt={img.name} />
                    <button className="pending-x" title={t.chat.removeImage} onClick={() => removePending(i)}>
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <textarea
              ref={inputRef}
              value={input}
              placeholder={question ? t.chat.placeholderAnswer : mode === "plan" ? t.chat.placeholderPlan : t.chat.placeholder}
              rows={Math.min(10, Math.max(2, input.split("\n").length))}
              onChange={(e) => {
                setInput(e.target.value);
                setCaret(e.target.selectionStart);
                setSuggestClosed(false);
              }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              onKeyDown={onKeyDown}
              onPaste={(e) => {
                const files = [...e.clipboardData.files];
                if (!files.length) return;
                e.preventDefault();
                void addFiles(files);
              }}
            />
            <div className="composer-bar">
              <button className="icon-btn composer-attach" title={t.chat.attachFile} onClick={() => fileInput.current?.click()}>
                <Icon name="paperclip" size={16} />
              </button>
              <input ref={fileInput} type="file" multiple hidden
                onChange={(e) => {
                  void addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }} />
              <Dropdown
                variant="small"
                icon="spark"
                value={model}
                disabled={busy || modelChoices.length === 0}
                placeholder={t.chat.noModels}
                title={target ? `${t.chat.model}: ${modelLabel(model, config)}` : t.chat.model}
                searchable={modelChoices.length > 6}
                onChange={(m) => update({ model: m })}
                options={modelChoices}
              />
              {fill && <ContextMeter used={fill.used} total={ctxWindow} onCompact={() => void compact()} disabled={busy} />}
              {agentsFiles.length > 0 && (
                <span className="pill pill-small pill-ok" title={agentsFiles.map((f) => f.path).join("\n")}>
                  <Icon name="file" size={13} /> {t.chat.agentsLoaded(agentsFiles.length)}
                </span>
              )}
              <span className="spacer" />
              {compacting && <span className="small muted"><span className="spinner" /> {t.chat.compacting}</span>}
              {on.planMode && (
                <button
                  className={`mode-btn mode-${mode}`}
                  data-tip={mode === "plan" ? t.chat.modePlan : t.chat.modeBuild}
                  aria-description={t.chat.modeHint}
                  onClick={() => setMode(mode === "plan" ? "build" : "plan")}
                  disabled={running.has(chat.id)}
                >
                  <Icon name={mode === "plan" ? "map" : "code"} size={14} />
                  <span className="mode-label">{mode === "plan" ? t.chat.modePlan : t.chat.modeBuild}</span>
                </button>
              )}
              {on.planMode && (on.params || on.schema) && <span className="composer-sep" aria-hidden="true" />}
              {on.params && (
                <button
                  className={`mode-btn ${hasParams(chat.params) ? "params-on" : "tool-off"}`}
                  data-tip={t.params.button}
                  aria-description={t.params.hint}
                  onClick={() => setPanel(panel === "params" ? null : "params")}
                  disabled={busy}
                >
                  <Icon name="sliders" size={14} />
                  <span className="mode-label">{t.params.button}</span>
                </button>
              )}
              {on.schema && (
                <button
                  className={`mode-btn ${!schemaActive(chat.schema) ? "tool-off" : "error" in parseSchema(chat.schema) ? "schema-bad" : "schema-on"}`}
                  data-tip={t.schema.button}
                  aria-description={t.schema.hint}
                  onClick={() => setPanel(panel === "schema" ? null : "schema")}
                  disabled={busy}
                >
                  <Icon name="braces" size={14} />
                  <span className="mode-label">{t.schema.button}</span>
                </button>
              )}
              {(on.planMode || on.params || on.schema) && <span className="composer-sep" aria-hidden="true" />}
              {on.memory && (
                <button
                  className={`mode-btn ${chat.memory === false ? "tool-off" : "memory-on"}`}
                  data-tip={chat.memory === false ? t.chat.memoryOff : t.chat.memoryOn}
                  aria-pressed={chat.memory !== false}
                  aria-description={chat.memory === false ? t.chat.memoryOffHint : t.chat.memoryOnHint}
                  onClick={() => update({ memory: chat.memory === false ? undefined : false })}
                  disabled={running.has(chat.id)}
                >
                  <Icon name="brain" size={14} />
                  <span className="mode-label">{chat.memory === false ? t.chat.memoryOff : t.chat.memoryOn}</span>
                </button>
              )}
              <button
                className={`mode-btn approval-${approval}`}
                data-tip={approval === "auto" ? t.chat.approvalAuto : t.chat.approvalAsk}
                aria-description={approval === "auto" ? t.chat.approvalAutoHint : t.chat.approvalAskHint}
                onClick={() => setApproval(chat.id, approval === "auto" ? "ask" : "auto")}
              >
                <Icon name={approval === "auto" ? "shieldCheck" : "shield"} size={14} />
                <span className="mode-label">{approval === "auto" ? t.chat.approvalAuto : t.chat.approvalAsk}</span>
              </button>
              {on.multiAgent && (
                <button
                  className={`mode-btn ${chat.multi ? "multi-on" : "multi-off"}`}
                  data-tip={chat.multi ? t.chat.multiOn : t.chat.multiOff}
                  aria-description={chat.multi ? t.chat.multiOnHint : t.chat.multiOffHint}
                  onClick={() => update({ multi: chat.multi ? undefined : true })}
                  disabled={running.has(chat.id)}
                >
                  <Icon name={chat.multi ? "agents" : "agent"} size={14} />
                  <span className="mode-label">{chat.multi ? t.chat.multiOn : t.chat.multiOff}</span>
                </button>
              )}
              {question && (
                <button className="send-btn" title={t.chat.send} onClick={send} disabled={!input.trim()}>
                  <Icon name="arrowUp" size={18} />
                </button>
              )}
              {running.has(chat.id) ? (
                <button className="send-btn send-stop" disabled={pausing} title={chat.loop?.status === "running" ? t.loop.pause : t.chat.stop} onClick={() => app.stop(chat.id)}>
                  <Icon name="stop" size={16} />
                </button>
              ) : (
                <button className="send-btn" title={t.chat.send} onClick={send} disabled={(!input.trim() && !pending.length && !pendingFiles.length) || !configured || compacting}>
                  <Icon name="arrowUp" size={18} />
                </button>
              )}
            </div>
          </div>
        </div>
        <p className="composer-hint">{t.chat.hint}</p>
      </div>
    </div>
  );
}
