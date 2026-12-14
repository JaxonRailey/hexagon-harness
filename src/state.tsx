import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isPreapproved } from "./components/ConfirmDialog";
import type {
  AppConfig, Assistant, Chat, ChatSummary, ConfirmRequest, Features, KnowledgeBase, ProviderConfig, ScheduledTask, Skill, Space,
} from "./types";
import { backend } from "./lib/backend";
import { fetchModelInfo } from "./lib/llm";
import { hasProvider, isActive, modelRef, providerLabel, type ModelOption } from "./lib/providers";
import { mcp } from "./lib/mcp";
import { liveApproval } from "./lib/approval";
import { applyAccent } from "./lib/theme";
import { approvalText, notifyIfAway, setNotificationsEnabled } from "./lib/notify";
import { setSoundsEnabled } from "./lib/sound";
import { isDue, listTasks, nextRunAfter, runTask, saveTask } from "./lib/scheduler";
import { listSkills } from "./lib/skills";
import { TelegramBot, type BotStatus } from "./lib/telegram/bot";
import { checkUpdate, type UpdateManifest } from "./lib/updater";
import * as store from "./lib/storage";
import { t } from "./i18n";

export interface ProviderAlert {
  id: string;
  name: string;
  message: string;
}

export type View = "chat" | "assistants" | "knowledge" | "skills" | "tasks" | "memory" | "mcp" | "providers" | "settings";

/** Pagine legate a una funzionalità: spenta la funzionalità, la pagina non si apre. */
export const VIEW_FEATURE: Partial<Record<View, keyof Features>> = {
  assistants: "assistants",
  knowledge: "knowledge",
  skills: "skills",
  tasks: "tasks",
  memory: "memory",
  mcp: "mcp",
};

export interface ConfirmOptions {
  /** Se presente, la finestra mostra "Approva sempre": approva e smette di chiedere in questa chat. */
  onAlways?(): void;
  /** Con l'annullamento del turno la richiesta sparisce e vale come rifiutata. */
  signal?: AbortSignal;
  /** Se presente, la finestra mostra "Annulla tutto" (richieste degli agenti in parallelo). */
  onStop?(): void;
  /** Riceve la funzione per rispondere da fuori (es. dai pulsanti di Telegram); vale la prima risposta. */
  handle?(answer: (ok: boolean) => void): void;
}

interface PendingConfirm {
  req: ConfirmRequest;
  resolve(ok: boolean): void;
  onAlways?(): void;
  onStop?(): void;
}

interface AppState {
  maintenance: string;
  maintain(message: string, action: () => Promise<void>, restart?: boolean): Promise<void>;
  desktop: boolean;
  view: View;
  setView(v: View): void;
  config: AppConfig;
  configErrors: string[];
  saveConfig(c: AppConfig): Promise<void>;
  reloadConfig(): Promise<void>;
  /** Modelli di tutti i provider attivi. */
  models: ModelOption[];
  /** Errore nella lettura dei modelli, per id del provider. */
  providerErrors: Record<string, string>;
  /** Provider attivi che non rispondono e non sono stati ignorati: un avviso ciascuno nella chat. */
  providerAlerts: ProviderAlert[];
  /** Provider di cui si stanno rileggendo i modelli con «Riprova». */
  retryingProviders: Set<string>;
  modelsLoading: boolean;
  refreshModels(): Promise<void>;
  /** Rilegge i modelli di un solo provider; gli altri restano come sono. */
  retryProvider(id: string): Promise<void>;
  /** Nasconde l'avviso del provider fino alla chiusura dell'app, finché la sua configurazione non cambia. */
  ignoreProvider(id: string): void;
  assistants: Assistant[];
  reloadAssistants(): Promise<void>;
  knowledge: KnowledgeBase[];
  reloadKnowledge(): Promise<void>;
  skills: Skill[];
  reloadSkills(): Promise<void>;
  chats: ChatSummary[];
  reloadChats(): Promise<void>;
  tasks: ScheduledTask[];
  reloadTasks(): Promise<void>;
  /** Esegue subito un'attività (anche fuori orario). */
  runTaskNow(task: ScheduledTask): Promise<void>;
  runningTasks: Set<string>;
  current: Chat;
  setCurrent(chat: Chat): void;
  /** Aggiorna una chat in corso; se non è quella aperta non cambia la vista. */
  updateChat(chat: Chat): void;
  newChat(opts?: { assistantId?: string; spaceId?: string }): void;
  /** Workspace, nell'ordine della barra laterale. */
  spaces: Space[];
  /** Crea un workspace vuoto e lo restituisce. */
  createSpace(name: string): Promise<Space>;
  /** Aggiorna i campi indicati di un workspace (gli altri restano com'erano). */
  saveSpace(patch: Partial<Space> & { id: string }): Promise<void>;
  /** Elimina il workspace; le sue chat restano, fuori da ogni workspace. */
  deleteSpace(id: string): Promise<void>;
  /** Sposta una chat in un workspace (o fuori, con undefined). */
  moveChat(chatId: string, spaceId: string | undefined): Promise<void>;
  /** Workspace di cui sono aperte le impostazioni (pannello laterale). */
  spacePanel: string | null;
  openSpace(id: string | null): void;
  openChat(id: string): Promise<void>;
  removeChat(id: string): Promise<void>;
  renameChat(id: string, title: string): Promise<void>;
  running: Set<string>;
  /** Go Live: cartella → porta dei server attivi. */
  liveServers: Record<string, number>;
  /** Avvia (se serve) il server della cartella e apre la pagina nel browser. */
  goLive(root: string): Promise<void>;
  stopLive(root: string): Promise<void>;
  /** Registra un server Go Live avviato altrove (es. dallo strumento inspect_page). */
  noteLive(root: string, port: number): void;
  /** Inizio del lavoro in corso per chat (ms), per il timer. */
  runningSince: Record<string, number>;
  setRunning(id: string, controller: AbortController | null): void;
  stop(id: string): void;
  confirm(req: ConfirmRequest, opts?: ConfirmOptions): Promise<boolean>;
  pendingConfirm: PendingConfirm | null;
  /** Mostra o nasconde l'elenco delle chat (anche con Ctrl+B). */
  toggleSidebar(): void;
  /** Stato del bot Telegram, per le Impostazioni. */
  telegram: BotStatus;
  /** Nuovo codice di abbinamento. */
  telegramNewCode(): void;
  /** Riavvia il bot (verifica il token, riprende il long polling) e restituisce il primo esito. */
  telegramReconnect(): Promise<BotStatus>;
  /** Scollega la chat Telegram abbinata (dall'app). */
  telegramUnpair(): Promise<void>;
  /** Avviso del bot da mostrare nell'app (es. scollegato dal telefono). */
  telegramNotice: string;
  clearTelegramNotice(): void;
  /** Aggiornamento trovato e non ancora rimandato. */
  update: UpdateManifest | null;
  /** Controllo manuale (Impostazioni): restituisce l'aggiornamento o null; gli errori si propagano. */
  checkForUpdate(): Promise<UpdateManifest | null>;
  dismissUpdate(): void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp fuori da AppProvider");
  return ctx;
}

function draft(config: AppConfig, opts: { assistantId?: string; spaceId?: string } = {}): Chat {
  const now = Date.now();
  return {
    id: store.newId(), title: "", assistantId: opts.assistantId, spaceId: opts.spaceId, messages: [], createdAt: now, updatedAt: now,
    ...store.chatDefaults(config),
  };
}

/** Effetti della configurazione fuori da React: server MCP (nessuno se la funzionalità è spenta) e notifiche. */
function applyConfig(c: AppConfig) {
  applyAccent(c.accent);
  mcp.setConfig(store.features(c).mcp ? c.mcpServers : {});
  setNotificationsEnabled(c.notifications !== false);
  setSoundsEnabled(c.sounds !== false);
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [view, setView] = useState<View>("chat");
  const [config, setConfig] = useState<AppConfig>(store.configTemplate);
  const [configErrors, setConfigErrors] = useState<string[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [providerErrors, setProviderErrors] = useState<Record<string, string>>({});
  const [retryingProviders, setRetryingProviders] = useState<Set<string>>(new Set());
  // Provider ignorati: id → configurazione al momento di «Ignora». Se la configurazione cambia, l'avviso torna.
  const [ignoredProviders, setIgnoredProviders] = useState<Record<string, string>>({});
  // Ogni rilettura completa invalida i «Riprova» ancora in corso, così un risultato vecchio non sovrascrive quello nuovo.
  const modelsGeneration = useRef(0);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeBase[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [runningTasks, setRunningTasks] = useState<Set<string>>(new Set());
  const [current, setCurrentState] = useState<Chat>(() => draft(store.configTemplate));
  // Configurazione più recente per le nuove chat, letta dai callback senza ricrearli.
  const configNow = useRef(config);
  configNow.current = config;

  // La chat ancora vuota segue i predefiniti: anche la prima dopo l'avvio, nata prima che config.json fosse letto.
  useEffect(() => {
    const defaults = store.chatDefaults(config);
    setCurrentState((c) => {
      if (c.messages.length || (c.memory === defaults.memory && c.approval === defaults.approval)) return c;
      liveApproval.set(c.id, defaults.approval ?? "ask");
      return { ...c, ...defaults };
    });
  }, [config.memoryDefault, config.autoApproveDefault]);
  const [running, setRunningIds] = useState<Set<string>>(new Set());
  const controllers = useRef(new Map<string, AbortController>());
  const [maintenance, setMaintenance] = useState("");
  const maintain = useCallback(async (message: string, action: () => Promise<void>, restart = false) => {
    if (controllers.current.size || store.maintaining) throw new Error(t.update.waitRunning);
    setMaintenance(message);
    try {
      await store.maintainData(action, restart);
    } finally {
      if (!store.maintaining) setMaintenance("");
    }
  }, []);
  const [queue, setQueue] = useState<PendingConfirm[]>([]);

  const reloadAssistants = useCallback(async () => setAssistants(await store.listAssistants()), []);
  const reloadKnowledge = useCallback(async () => setKnowledge(await store.listKnowledgeBases()), []);
  const reloadSkills = useCallback(async () => setSkills(await listSkills()), []);
  const reloadChats = useCallback(async () => setChats(await store.listChats()), []);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [spacePanel, openSpace] = useState<string | null>(null);
  const reloadSpaces = useCallback(async () => setSpaces(await store.listSpaces()), []);
  const reloadTasks = useCallback(async () => setTasks(await listTasks()), []);

  const reloadConfig = useCallback(async () => {
    const { config, errors } = await store.loadConfig();
    setConfig(config);
    setConfigErrors(errors);
    applyConfig(config);
  }, []);

  const saveConfig = useCallback(async (c: AppConfig) => {
    await store.saveConfig(c);
    setConfig(c);
    setConfigErrors([]);
    applyConfig(c);
  }, []);

  // I modelli si rileggono solo quando cambiano i provider, non a ogni salvataggio della configurazione.
  const providersKey = JSON.stringify(config.providers);
  const refreshModels = useCallback(async () => {
    const all = JSON.parse(providersKey) as ProviderConfig[];
    const providers = all.filter(isActive);
    const generation = ++modelsGeneration.current;
    setRetryingProviders(new Set());
    if (!providers.length) {
      setModels([]);
      setProviderErrors({});
      setModelsLoading(false);
      return;
    }
    setModelsLoading(true);
    // I provider si interrogano insieme: uno che non risponde non blocca gli altri.
    const results = await Promise.allSettled(providers.map((p) => fetchModelInfo(p)));
    if (generation !== modelsGeneration.current) return;
    const list: ModelOption[] = [];
    const byProvider: Record<string, string> = {};
    results.forEach((r, i) => {
      const p = providers[i];
      const name = providerLabel(p, all.indexOf(p));
      if (r.status === "fulfilled") {
        for (const m of r.value) list.push({ ref: modelRef(p.id, m.id), id: m.id, providerId: p.id, providerName: name, context: m.context });
      } else {
        byProvider[p.id] = r.reason instanceof Error ? r.reason.message : String(r.reason);
      }
    });
    setModels(list);
    setProviderErrors(byProvider);
    // Un provider tornato a funzionare non resta ignorato: se si guasta di nuovo, l'avviso ricompare.
    setIgnoredProviders((ignored) => Object.fromEntries(Object.entries(ignored).filter(([id]) => id in byProvider)));
    setModelsLoading(false);
  }, [providersKey]);

  const retryProvider = useCallback(async (id: string) => {
    const all = JSON.parse(providersKey) as ProviderConfig[];
    const index = all.findIndex((p) => p.id === id);
    const p = all[index];
    if (!p || !isActive(p)) return;
    const generation = modelsGeneration.current;
    setRetryingProviders((s) => new Set(s).add(id));
    let result: { ok: true; list: ModelOption[] } | { ok: false; message: string };
    try {
      const name = providerLabel(p, index);
      const info = await fetchModelInfo(p);
      result = { ok: true, list: info.map((m) => ({ ref: modelRef(p.id, m.id), id: m.id, providerId: p.id, providerName: name, context: m.context })) };
    } catch (e) {
      result = { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (generation !== modelsGeneration.current) return;
    setRetryingProviders((s) => {
      const next = new Set(s);
      next.delete(id);
      return next;
    });
    if (result.ok) {
      const list = result.list;
      setModels((models) => [...models.filter((m) => m.providerId !== id), ...list]);
      setProviderErrors(({ [id]: _, ...rest }) => rest);
      setIgnoredProviders(({ [id]: _, ...rest }) => rest);
    } else {
      const message = result.message;
      setProviderErrors((errors) => ({ ...errors, [id]: message }));
    }
  }, [providersKey]);

  const ignoreProvider = useCallback((id: string) => {
    const p = (JSON.parse(providersKey) as ProviderConfig[]).find((x) => x.id === id);
    if (p) setIgnoredProviders((ignored) => ({ ...ignored, [id]: JSON.stringify(p) }));
  }, [providersKey]);

  const providerAlerts = useMemo<ProviderAlert[]>(() => {
    const all = JSON.parse(providersKey) as ProviderConfig[];
    return all.flatMap((p, i) =>
      isActive(p) && providerErrors[p.id] && ignoredProviders[p.id] !== JSON.stringify(p)
        ? [{ id: p.id, name: providerLabel(p, i), message: providerErrors[p.id] }]
        : [],
    );
  }, [providersKey, providerErrors, ignoredProviders]);

  useEffect(() => {
    (async () => {
      const b = await backend();
      setDesktop(b.desktop);
      // I server Go Live restano attivi anche se l'interfaccia si ricarica.
      setLiveServers(Object.fromEntries((await b.liveList().catch(() => [])).map((l) => [l.root, l.port])));
      await reloadConfig();
      await Promise.all([reloadAssistants(), reloadKnowledge(), reloadSkills(), reloadChats(), reloadTasks(), reloadSpaces()]);
      setReady(true);
    })();
    return () => void mcp.stopAll();
  }, [reloadConfig, reloadAssistants, reloadKnowledge, reloadSkills, reloadChats, reloadTasks, reloadSpaces]);

  useEffect(() => {
    if (ready) void refreshModels();
  }, [ready, refreshModels]);

  const setCurrent = useCallback((chat: Chat) => setCurrentState(chat), []);
  const updateChat = useCallback(
    (chat: Chat) => setCurrentState((c) => (c.id === chat.id ? chat : c)),
    [],
  );

  const newChat = useCallback((opts?: { assistantId?: string; spaceId?: string }) => {
    setCurrentState(draft(configNow.current, opts));
    setView("chat");
  }, []);

  // ---------------------------------------------------------------- workspace

  // L'elenco più recente: due modifiche ravvicinate non si sovrascrivono.
  const spacesRef = useRef(spaces);
  spacesRef.current = spaces;
  const writeSpaces = useCallback(async (next: Space[]) => {
    spacesRef.current = next;
    setSpaces(next);
    await store.saveSpaces(next);
  }, []);

  const createSpace = useCallback(async (name: string) => {
    const now = Date.now();
    const space: Space = { id: store.newId(), name, createdAt: now, updatedAt: now };
    await writeSpaces([...spacesRef.current, space]);
    return space;
  }, [writeSpaces]);

  const saveSpace = useCallback(
    (patch: Partial<Space> & { id: string }) =>
      writeSpaces(spacesRef.current.map((s) => (s.id === patch.id ? { ...s, ...patch, updatedAt: Date.now() } : s))),
    [writeSpaces],
  );

  const moveChat = useCallback(async (chatId: string, spaceId: string | undefined) => {
    const chat = chatId === current.id ? current : await store.loadChat(chatId);
    if (!chat || chat.spaceId === spaceId) return;
    const next = { ...chat, spaceId };
    setCurrentState((c) => (c.id === chatId ? { ...c, spaceId } : c));
    if (next.messages.length) await store.saveChat(next);
    await reloadChats();
  }, [current, reloadChats]);

  const deleteSpace = useCallback(async (id: string) => {
    // Le chat del workspace restano: escono soltanto dal gruppo.
    for (const c of chats.filter((c) => c.spaceId === id)) {
      const chat = await store.loadChat(c.id);
      if (chat) await store.saveChat({ ...chat, spaceId: undefined });
    }
    setCurrentState((c) => (c.spaceId === id ? { ...c, spaceId: undefined } : c));
    await writeSpaces(spacesRef.current.filter((s) => s.id !== id));
    openSpace((open) => (open === id ? null : open));
    await reloadChats();
  }, [chats, writeSpaces, reloadChats]);

  const openChat = useCallback(async (id: string) => {
    const chat = await store.loadChat(id);
    if (chat) {
      setCurrentState(chat);
      setView("chat");
    }
  }, []);

  const removeChat = useCallback(
    async (id: string) => {
      controllers.current.get(id)?.abort();
      await store.deleteChat(id);
      await reloadChats();
      setCurrentState((c) => (c.id === id ? draft(configNow.current) : c));
    },
    [reloadChats],
  );

  const renameChat = useCallback(
    async (id: string, title: string) => {
      const clean = title.trim();
      const chat = id === current.id ? current : await store.loadChat(id);
      if (!clean || !chat) return;
      const next = { ...chat, title: clean };
      setCurrentState((c) => (c.id === id ? { ...c, title: clean } : c));
      await store.saveChat(next);
      await reloadChats();
    },
    [current, reloadChats],
  );

  const [runningSince, setRunningSince] = useState<Record<string, number>>({});
  const [liveServers, setLiveServers] = useState<Record<string, number>>({});

  const goLive = useCallback(async (root: string) => {
    const b = await backend();
    const port = await b.liveStart(root);
    setLiveServers((s) => ({ ...s, [root]: port }));
    await b.openUrl(`http://127.0.0.1:${port}/`);
  }, []);

  const noteLive = useCallback((root: string, port: number) => setLiveServers((s) => (s[root] === port ? s : { ...s, [root]: port })), []);

  const stopLive = useCallback(async (root: string) => {
    await (await backend()).liveStop(root);
    setLiveServers((s) => {
      const next = { ...s };
      delete next[root];
      return next;
    });
  }, []);
  // Funzionalità spente: si chiude la pagina che ne dipende e si fermano i server Go Live.
  const on = store.features(config);
  const viewFeature = VIEW_FEATURE[view];
  const viewHidden = !!viewFeature && !on[viewFeature];
  useEffect(() => {
    if (viewHidden) setView("chat");
  }, [viewHidden]);
  useEffect(() => {
    if (!on.goLive) for (const root of Object.keys(liveServers)) void stopLive(root).catch(() => {});
  }, [on.goLive, liveServers, stopLive]);

  const setRunning = useCallback((id: string, controller: AbortController | null) => {
    if (controller) controllers.current.set(id, controller);
    else controllers.current.delete(id);
    setRunningIds(new Set(controllers.current.keys()));
    setRunningSince((s) => {
      const next = { ...s };
      if (controller) next[id] = Date.now();
      else delete next[id];
      return next;
    });
  }, []);

  const stop = useCallback((id: string) => controllers.current.get(id)?.abort(), []);

  const confirm = useCallback(
    (req: ConfirmRequest, opts?: ConfirmOptions) => new Promise<boolean>((resolve) => {
      if (isPreapproved(req)) return resolve(true);
      if (opts?.signal?.aborted) return resolve(false);
      const item: PendingConfirm = {
        req,
        onAlways: opts?.onAlways,
        onStop: opts?.onStop,
        resolve: (ok) => {
          setQueue((q) => q.filter((x) => x !== item));
          resolve(ok);
        },
      };
      setQueue((q) => [...q, item]);
      opts?.signal?.addEventListener("abort", () => item.resolve(false), { once: true });
      opts?.handle?.(item.resolve);
      void notifyIfAway(t.notify.approvalTitle, approvalText(req), "attention");
    }),
    [],
  );

  // All'avvio riapre la chat di un loop rimasto attivo: ChatPage lo fa ripartire.
  useEffect(() => {
    if (!ready) return;
    void store.listChats().then((list) => {
      const looping = list.find((c) => c.looping);
      if (looping) void openChat(looping.id);
    });
  }, [ready, openChat]);

  // ---------------------------------------------------------------- attività pianificate

  // Il pianificatore legge sempre i valori aggiornati senza ricrearsi a ogni cambiamento.
  const latest = useRef({ config, skills, models });
  latest.current = { config, skills, models };
  const taskQueue = useRef<Promise<void>>(Promise.resolve());

  const runTaskNow = useCallback(
    (task: ScheduledTask) => {
      // Una attività alla volta: le esecuzioni si mettono in coda.
      const job = taskQueue.current.then(async () => {
        if (store.maintaining) return;
        const controller = new AbortController();
        setRunningTasks((s) => new Set(s).add(task.id));
        setRunning(task.chatId, controller);
        let error: string | undefined;
        try {
          const { config, skills, models } = latest.current;
          const final = await runTask(task, {
            config,
            skills,
            models,
            mcpNames: mcp.names(),
            signal: controller.signal,
            onUpdate: updateChat,
          });
          const reply = [...final.messages].reverse().find((m) => m.role === "assistant");
          if (reply?.error) error = reply.error;
          else void notifyIfAway(t.notify.taskDoneTitle(task.name), reply?.content || t.notify.noText, "done");
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        } finally {
          if (error) void notifyIfAway(t.notify.taskErrorTitle(task.name), error, "done");
          setRunning(task.chatId, null);
          setRunningTasks((s) => {
            const next = new Set(s);
            next.delete(task.id);
            return next;
          });
        }
        const now = Date.now();
        // Si rilegge l'attività: potrebbe essere stata modificata durante l'esecuzione.
        const fresh = (await listTasks()).find((t) => t.id === task.id);
        if (fresh) {
          await saveTask({ ...fresh, lastRunAt: now, lastError: error, nextRunAt: nextRunAfter(fresh, now), updatedAt: now });
        }
        await Promise.all([reloadTasks(), reloadChats()]);
      });
      taskQueue.current = job.catch(() => {});
      return job;
    },
    [setRunning, updateChat, reloadTasks, reloadChats],
  );

  useEffect(() => {
    if (!ready) return;
    let active = false;
    const tick = async () => {
      if (active || !hasProvider(latest.current.config) || !store.features(latest.current.config).tasks) return;
      active = true;
      try {
        const now = Date.now();
        for (const task of (await listTasks()).filter((t) => isDue(t, now))) await runTaskNow(task);
      } finally {
        active = false;
      }
    };
    void tick(); // all'avvio recupera una volta le esecuzioni saltate ad app chiusa
    const timer = setInterval(() => void tick(), 30_000);
    return () => clearInterval(timer);
  }, [ready, runTaskNow]);

  // ---------------------------------------------------------------- Telegram

  const [telegram, setTelegram] = useState<BotStatus>({ state: "off" });
  const [telegramNotice, setTelegramNotice] = useState("");
  const clearTelegramNotice = useCallback(() => setTelegramNotice(""), []);
  const bot = useRef<TelegramBot | null>(null);
  // Il bot legge sempre i valori aggiornati, senza ripartire a ogni cambiamento.
  const botView = useRef({ config, models, skills, assistants, spaces, chats, running });
  botView.current = { config, models, skills, assistants, spaces, chats, running };
  const botToken = ready && on.telegram ? config.telegram?.token ?? "" : "";
  // Cambia a ogni "Verifica connessione": il bot riparte da capo (nuovo getMe e nuovo long polling).
  const [botRun, setBotRun] = useState(0);
  // Chi aspetta l'esito della verifica: il primo stato dopo l'avvio (abbinamento, collegato o errore).
  const reconnectWait = useRef<((status: BotStatus) => void) | null>(null);

  useEffect(() => {
    if (!botToken) return;
    // Gli stati della vecchia istanza, che si sta fermando, non contano più.
    let alive = true;
    const instance = new TelegramBot(botToken, {
      get: () => botView.current,
      saveConfig,
      confirm: (req, opts) => confirm(req, opts),
      setRunning,
      stop,
      updateChat,
      reloadChats,
      onStatus: (status) => {
        if (!alive) return;
        setTelegram(status);
        if (status.state !== "starting" && status.state !== "off") {
          reconnectWait.current?.(status);
          reconnectWait.current = null;
        }
      },
      onNotice: (text) => {
        setTelegramNotice(text);
        void notifyIfAway(text, "", "attention");
      },
    });
    bot.current = instance;
    void instance.start();
    return () => {
      alive = false;
      instance.stop();
      bot.current = null;
      setTelegram({ state: "off" });
    };
  }, [botToken, botRun, saveConfig, confirm, setRunning, stop, updateChat, reloadChats]);

  // Abbinamento cambiato (dall'app, dal telefono o dal file): il bot ricalcola lo stato.
  const pairedChat = config.telegram?.chatId;
  useEffect(() => bot.current?.sync(), [pairedChat]);

  // Con Telegram collegato: PC sveglio e finestra che si chiude nell'area di notifica.
  const remote = telegram.state === "paired";
  const keepAwake = remote && config.telegram?.keepAwake !== false;
  useEffect(() => {
    void backend().then((b) => b.keepAwake(keepAwake)).catch(() => {});
  }, [keepAwake]);
  useEffect(() => {
    void backend().then((b) => b.setCloseToTray(remote)).catch(() => {});
  }, [remote]);

  const telegramNewCode = useCallback(() => bot.current?.newCode(), []);
  const telegramReconnect = useCallback(() => new Promise<BotStatus>((resolve) => {
    reconnectWait.current?.({ state: "off" });
    reconnectWait.current = resolve;
    setBotRun((n) => n + 1);
  }), []);
  const telegramUnpair = useCallback(async () => {
    if (bot.current) return bot.current.unpair();
    // Bot fermo (funzionalità spenta): si toglie solo l'abbinamento.
    const c = botView.current.config;
    if (c.telegram) await saveConfig({ ...c, telegram: { ...c.telegram, chatId: undefined, user: undefined } });
  }, [saveConfig]);

  // ---------------------------------------------------------------- elenco delle chat

  const toggleSidebar = useCallback(() => {
    const c = botView.current.config;
    void saveConfig({ ...c, sidebarHidden: c.sidebarHidden ? undefined : true });
  }, [saveConfig]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.repeat && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  // ---------------------------------------------------------------- aggiornamenti

  const [update, setUpdate] = useState<UpdateManifest | null>(null);
  const dismissUpdate = useCallback(() => setUpdate(null), []);
  const checkForUpdate = useCallback(async () => {
    const b = await backend();
    const found = await checkUpdate(await b.appVersion(), { url: (await b.updateUrlOverride()) ?? undefined });
    setUpdate(found);
    return found;
  }, []);
  // Solo all'avvio (non a ogni cambio della configurazione), solo nell'app desktop; senza rete non succede nulla.
  const autoUpdate = config.autoUpdate !== false;
  useEffect(() => {
    if (!ready || !desktop || !autoUpdate) return;
    void (async () => {
      const b = await backend();
      setUpdate(await checkUpdate(await b.appVersion(), { url: (await b.updateUrlOverride()) ?? undefined, quiet: true }));
    })();
  }, [ready, desktop]);

  const value = useMemo<AppState>(
    () => ({
      desktop, maintenance, maintain, view, setView, config, configErrors, saveConfig, reloadConfig,
      models, providerErrors, providerAlerts, retryingProviders, modelsLoading, refreshModels, retryProvider, ignoreProvider,
      assistants, reloadAssistants, knowledge, reloadKnowledge, skills, reloadSkills,
      chats, reloadChats, tasks, reloadTasks, runTaskNow, runningTasks,
      current, setCurrent, updateChat, newChat, openChat, removeChat, renameChat,
      spaces, createSpace, saveSpace, deleteSpace, moveChat, spacePanel, openSpace,
      running, runningSince, setRunning, stop, confirm, pendingConfirm: queue[0] ?? null,
      liveServers, goLive, stopLive, noteLive,
      telegram, telegramNewCode, telegramReconnect, telegramUnpair, telegramNotice, clearTelegramNotice,
      update, checkForUpdate, dismissUpdate, toggleSidebar,
    }),
    [desktop, maintenance, maintain, view, config, configErrors, saveConfig, reloadConfig, models, providerErrors, providerAlerts, retryingProviders, modelsLoading,
      refreshModels, retryProvider, ignoreProvider, assistants, reloadAssistants, knowledge, reloadKnowledge, skills, reloadSkills, chats,
      reloadChats, tasks, reloadTasks, runTaskNow, runningTasks, current, setCurrent, updateChat, newChat, openChat,
      removeChat, renameChat, running, runningSince, setRunning, liveServers, goLive, stopLive, noteLive, stop, confirm, queue,
      spaces, createSpace, saveSpace, deleteSpace, moveChat, spacePanel,
      telegram, telegramNewCode, telegramReconnect, telegramUnpair, telegramNotice, clearTelegramNotice,
      update, checkForUpdate, dismissUpdate, toggleSidebar],
  );

  if (!ready) return <div className="splash">{t.app.name}</div>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
