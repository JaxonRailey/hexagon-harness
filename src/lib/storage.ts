import type {
  AppConfig,
  Assistant,
  Chat,
  ChatSummary,
  Features,
  KnowledgeBase,
  KnowledgeDoc,
  KnowledgeFile,
  McpServerConfig,
  ProviderConfig,
  Space,
  TelegramConfig,
} from "../types";
import { t, pick } from "../i18n";
import { backend } from "./backend";
import { clampSidebar } from "./layout";
import { cleanParams } from "./params";
import { budgetKeys, validLimit } from "./budget";
import { ACCENTS, DEFAULT_ACCENT, isAccent, RENAMED_ACCENTS } from "./theme";

export function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
}

let queue: Promise<unknown> = Promise.resolve();
const pendingWrites = new Set<Promise<unknown>>();

export let maintaining = false;

/** Aspetta le scritture già accodate, incluso l'indice delle chat. */
export async function maintainData(action: () => Promise<void>, restart: boolean) {
  if (maintaining) throw new Error(t.update.waitRunning);
  maintaining = true;
  try {
    // La coda ordinaria continua dopo un errore. Un backup deve invece segnalare
    // anche un salvataggio fallito mentre stava aspettando il proprio turno.
    const pending = [...pendingWrites];
    await serial(async () => {
      await Promise.all(pending);
      await action();
    });
    maintaining = restart;
  } catch (e) {
    maintaining = false;
    throw e;
  }
}

/** Esegue le scritture una alla volta, così gli indici non si sovrascrivono a vicenda. */
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  pendingWrites.add(next);
  const done = () => { pendingWrites.delete(next); };
  queue = next.then(done, done);
  return next;
}

async function readJson<T>(path: string): Promise<T | null> {
  const text = await (await backend()).read(null, path);
  if (text === null) return null;
  return JSON.parse(text) as T;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await (await backend()).write(null, path, JSON.stringify(value, null, 2));
}

// ---------------------------------------------------------------- stato del bot Telegram

/** Stato del bot che cambia spesso: fuori da config.json per non riscriverlo a ogni messaggio. */
export interface TelegramState {
  /** Prossimo update_id da chiedere a Telegram. */
  offset?: number;
  /** Chat di Hexagon in cui vanno i messaggi da Telegram. */
  activeChat?: string;
}

const TELEGRAM_STATE = "telegram.json";

export async function loadTelegramState(): Promise<TelegramState> {
  return (await readJson<TelegramState>(TELEGRAM_STATE).catch(() => null)) ?? {};
}

export function saveTelegramState(state: TelegramState): Promise<void> {
  return serial(() => writeJson(TELEGRAM_STATE, state));
}

// ---------------------------------------------------------------- configurazione

export const CONFIG_FILE = "config.json";

export const DEFAULT_MAX_STEPS = 100;
export const DEFAULT_LOOP_TURNS = 50;
/** Massimo per i limiti di passaggi e giri nelle Impostazioni. */
export const MAX_LIMIT = 1000;

export const configTemplate: AppConfig = {
  providers: [{ id: "default", name: "", baseUrl: "", apiKey: "" }],
  defaultModel: "",
  mcpServers: {},
};

/** Identificativo leggibile per un nuovo provider, diverso da quelli già usati. */
export function providerId(name: string, taken: string[]): string {
  const base = name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "provider";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

function validateProvider(value: unknown, where: string, errors: string[]): Omit<ProviderConfig, "id"> & { id?: string } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push(pick(`«${where}» deve essere un oggetto.`, `"${where}" must be an object.`));
    return null;
  }
  const v = value as Record<string, unknown>;
  const out: Omit<ProviderConfig, "id"> & { id?: string } = { name: "", baseUrl: "", apiKey: "" };
  for (const key of ["name", "baseUrl", "apiKey"] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] !== "string") errors.push(pick(`«${where}.${key}» deve essere un testo.`, `"${where}.${key}" must be a text.`));
    else out[key] = v[key];
  }
  if (typeof v.id === "string" && v.id.trim() && !v.id.includes("::")) out.id = v.id.trim();
  if (v.disabled !== undefined) {
    if (typeof v.disabled !== "boolean") errors.push(pick(`«${where}.disabled» deve essere true o false.`, `"${where}.disabled" must be true or false.`));
    else if (v.disabled) out.disabled = true;
  }
  return out;
}

const FEATURE_KEYS: (keyof Features)[] = [
  "assistants", "knowledge", "planMode", "multiAgent", "skills", "tasks", "mcp", "goLive", "details", "params", "schema", "spaces", "telegram", "memory", "verify",
];

/**
 * Impostazioni con cui nasce una chat (Impostazioni → Agente): si scrivono nella chat alla creazione,
 * così cambiare il predefinito non tocca le chat già esistenti.
 */
export function chatDefaults(config: Pick<AppConfig, "memoryDefault" | "autoApproveDefault">): Pick<Chat, "memory" | "approval"> {
  return {
    memory: config.memoryDefault === false ? false : undefined,
    approval: config.autoApproveDefault ? "auto" : undefined,
  };
}

/** Funzionalità effettive: quelle non indicate in `config.features` sono attive. */
export function features(config: Pick<AppConfig, "features">): Features {
  const out = {} as Features;
  for (const key of FEATURE_KEYS) out[key] = config.features?.[key] !== false;
  return out;
}

/** Controlla la forma del file di configurazione e restituisce gli errori in italiano. */
export function validateConfig(raw: unknown): { config: AppConfig; errors: string[] } {
  const errors: string[] = [];
  const config: AppConfig = structuredClone(configTemplate);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { config, errors: [pick("Il file deve contenere un oggetto JSON.", "The file must contain a JSON object.")] };
  }
  const obj = raw as Record<string, unknown>;

  // «providers» è un elenco; il vecchio «provider» (uno solo) diventa il primo elemento.
  const found: (Omit<ProviderConfig, "id"> & { id?: string })[] = [];
  if (obj.providers !== undefined) {
    if (!Array.isArray(obj.providers)) errors.push(pick("«providers» deve essere un elenco.", "\"providers\" must be a list."));
    else obj.providers.forEach((p, i) => {
      const parsed = validateProvider(p, `providers.${i}`, errors);
      if (parsed) found.push(parsed);
    });
  } else if (obj.provider !== undefined) {
    const parsed = validateProvider(obj.provider, "provider", errors);
    if (parsed) found.push({ ...parsed, id: parsed.id ?? "default" });
  }
  if (found.length) {
    const taken: string[] = [];
    config.providers = found.map((p) => {
      const id = p.id && !taken.includes(p.id) ? p.id : providerId(p.name, taken);
      taken.push(id);
      return { ...p, id };
    });
  }

  if (obj.defaultModel !== undefined) {
    if (typeof obj.defaultModel !== "string") errors.push(pick("«defaultModel» deve essere un testo.", "\"defaultModel\" must be a text."));
    else config.defaultModel = obj.defaultModel;
  }

  if (obj.systemPrompt !== undefined) {
    if (typeof obj.systemPrompt !== "string") errors.push(pick("«systemPrompt» deve essere un testo.", "\"systemPrompt\" must be a text."));
    else config.systemPrompt = obj.systemPrompt;
  }

  if (obj.notifications !== undefined) {
    if (typeof obj.notifications !== "boolean") errors.push(pick("«notifications» deve essere true o false.", "\"notifications\" must be true or false."));
    else config.notifications = obj.notifications;
  }

  if (obj.disabledSkills !== undefined) {
    if (!Array.isArray(obj.disabledSkills) || obj.disabledSkills.some((s) => typeof s !== "string")) errors.push(pick("«disabledSkills» deve essere un elenco di nomi di cartella.", "\"disabledSkills\" must be a list of folder names."));
    else if (obj.disabledSkills.length) config.disabledSkills = [...new Set(obj.disabledSkills as string[])];
  }

  for (const key of ["memoryDefault", "autoApproveDefault"] as const) {
    if (obj[key] === undefined) continue;
    if (typeof obj[key] !== "boolean") errors.push(pick(`«${key}» deve essere true o false.`, `"${key}" must be true or false.`));
    else config[key] = obj[key] as boolean;
  }

  if (obj.memoryConfirm !== undefined) {
    if (typeof obj.memoryConfirm !== "boolean") errors.push(pick("«memoryConfirm» deve essere true o false.", "\"memoryConfirm\" must be true or false."));
    else config.memoryConfirm = obj.memoryConfirm;
  }

  if (obj.accent !== undefined) {
    const accent = (typeof obj.accent === "string" && RENAMED_ACCENTS[obj.accent]) || obj.accent;
    if (!isAccent(accent)) errors.push(pick(`«accent» deve essere uno di: ${ACCENTS.map((a) => a.id).join(", ")}.`, `"accent" must be one of: ${ACCENTS.map((a) => a.id).join(", ")}.`));
    else if (accent !== DEFAULT_ACCENT) config.accent = accent;
  }

  if (obj.autoUpdate !== undefined) {
    if (typeof obj.autoUpdate !== "boolean") errors.push(pick("«autoUpdate» deve essere true o false.", "\"autoUpdate\" must be true or false."));
    else config.autoUpdate = obj.autoUpdate;
  }

  if (obj.sidebarHidden !== undefined) {
    if (typeof obj.sidebarHidden !== "boolean") errors.push(pick("«sidebarHidden» deve essere true o false.", "\"sidebarHidden\" must be true or false."));
    else config.sidebarHidden = obj.sidebarHidden;
  }

  if (obj.sidebarWidth !== undefined) {
    if (typeof obj.sidebarWidth !== "number" || !Number.isFinite(obj.sidebarWidth)) errors.push(pick("«sidebarWidth» deve essere un numero.", "\"sidebarWidth\" must be a number."));
    else config.sidebarWidth = clampSidebar(obj.sidebarWidth);
  }

  if (obj.railOrder !== undefined) {
    if (!Array.isArray(obj.railOrder) || obj.railOrder.some((v) => typeof v !== "string")) errors.push(pick("«railOrder» deve essere un elenco di testi.", "\"railOrder\" must be a list of texts."));
    else config.railOrder = obj.railOrder as string[];
  }

  if (obj.sounds !== undefined) {
    if (typeof obj.sounds !== "boolean") errors.push(pick("«sounds» deve essere true o false.", "\"sounds\" must be true or false."));
    else config.sounds = obj.sounds;
  }

  if (obj.allowCommands !== undefined) {
    if (typeof obj.allowCommands !== "boolean") errors.push(pick("«allowCommands» deve essere true o false.", "\"allowCommands\" must be true or false."));
    else config.allowCommands = obj.allowCommands;
  }

  if (obj.contextWindow !== undefined) {
    if (typeof obj.contextWindow !== "number" || !(obj.contextWindow > 0)) {
      errors.push(pick("«contextWindow» deve essere un numero positivo.", "\"contextWindow\" must be a positive number."));
    } else {
      config.contextWindow = Math.round(obj.contextWindow);
    }
  }

  for (const key of ["maxSteps", "maxLoopTurns"] as const) {
    const value = obj[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_LIMIT) errors.push(pick(`«${key}» deve essere un numero intero fra 1 e ${MAX_LIMIT}.`, `"${key}" must be an integer between 1 and ${MAX_LIMIT}.`));
    else config[key] = value as number;
  }

  if (obj.loopBudget !== undefined) {
    const limits = obj.loopBudget;
    if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
      errors.push(pick("Budget del loop non valido.", "Invalid loop budget."));
    } else {
      config.loopBudget = {};
      for (const key of budgetKeys) {
        const n = (limits as Record<string, unknown>)[key];
        if (n === undefined) continue;
        if (validLimit(key, n)) config.loopBudget[key] = n;
        else errors.push(pick(`Limite non valido: ${key}.`, `Invalid limit: ${key}.`));
      }
    }
  }
  if (obj.features !== undefined) {
    if (typeof obj.features !== "object" || obj.features === null || Array.isArray(obj.features)) {
      errors.push(pick("«features» deve essere un oggetto.", "\"features\" must be an object."));
    } else {
      const found: Partial<Features> = {};
      for (const [key, value] of Object.entries(obj.features as Record<string, unknown>)) {
        if (!FEATURE_KEYS.includes(key as keyof Features)) continue;
        if (typeof value !== "boolean") errors.push(pick(`«features.${key}» deve essere true o false.`, `"features.${key}" must be true or false.`));
        else found[key as keyof Features] = value;
      }
      config.features = found;
    }
  }

  if (obj.telegram !== undefined) {
    const tg = obj.telegram as Record<string, unknown> | null;
    if (typeof tg !== "object" || tg === null || Array.isArray(tg) || typeof tg.token !== "string") {
      errors.push(pick("«telegram» deve essere un oggetto con «token».", "\"telegram\" must be an object with \"token\"."));
    } else {
      const out: TelegramConfig = { token: tg.token.trim() };
      if (tg.chatId !== undefined) {
        if (typeof tg.chatId !== "number" || !Number.isInteger(tg.chatId)) errors.push(pick("«telegram.chatId» deve essere un numero intero.", "\"telegram.chatId\" must be an integer."));
        else out.chatId = tg.chatId;
      }
      if (typeof tg.user === "string") out.user = tg.user;
      if (tg.keepAwake !== undefined) {
        if (typeof tg.keepAwake !== "boolean") errors.push(pick("«telegram.keepAwake» deve essere true o false.", "\"telegram.keepAwake\" must be true or false."));
        else out.keepAwake = tg.keepAwake;
      }
      if (out.token) config.telegram = out;
    }
  }

  if (obj.modelParams !== undefined) {
    const { params, errors: paramErrors } = cleanParams(obj.modelParams);
    errors.push(...paramErrors);
    config.modelParams = params;
  }

  const servers = obj.mcpServers;
  if (servers !== undefined) {
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
      errors.push(pick("«mcpServers» deve essere un oggetto.", "\"mcpServers\" must be an object."));
    } else {
      for (const [name, value] of Object.entries(servers as Record<string, unknown>)) {
        const parsed = validateServer(name, value, errors);
        if (parsed) config.mcpServers[name] = parsed;
      }
    }
  }
  return { config, errors };
}

/** Testo della configurazione MCP, controllato come in config.json; vuoto = nessun server. */
export function parseMcpServers(text: string): { servers: AppConfig["mcpServers"] } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim() || "{}");
  } catch (e) {
    return { error: `${t.settings.mcpInvalid}: ${e instanceof Error ? e.message : String(e)}` };
  }
  const { config, errors } = validateConfig({ mcpServers: raw });
  return errors.length ? { error: errors.join(" ") } : { servers: config.mcpServers };
}

function validateServer(name: string, value: unknown, errors: string[]): McpServerConfig | null {
  const where = `mcpServers.${name}`;
  if (typeof value !== "object" || value === null) {
    errors.push(pick(`«${where}» deve essere un oggetto.`, `"${where}" must be an object.`));
    return null;
  }
  const v = value as Record<string, unknown>;
  if (v.url !== undefined) return validateHttpServer(where, v, errors);
  if (typeof v.command !== "string" || !v.command.trim()) {
    errors.push(pick(`«${where}» deve avere «command» oppure «url».`, `"${where}" must have "command" or "url".`));
    return null;
  }
  const server: McpServerConfig = { command: v.command };
  if (v.args !== undefined) {
    if (!Array.isArray(v.args) || v.args.some((a) => typeof a !== "string")) {
      errors.push(pick(`«${where}.args» deve essere un elenco di testi.`, `"${where}.args" must be a list of texts.`));
      return null;
    }
    server.args = v.args as string[];
  }
  if (v.env !== undefined) {
    if (typeof v.env !== "object" || v.env === null || Object.values(v.env).some((x) => typeof x !== "string")) {
      errors.push(pick(`«${where}.env» deve essere un oggetto di testi.`, `"${where}.env" must be an object of texts.`));
      return null;
    }
    server.env = v.env as Record<string, string>;
  }
  if (typeof v.cwd === "string") server.cwd = v.cwd;
  if (v.disabled === true) server.disabled = true;
  return server;
}

/** Nomi di "Streamable HTTP" usati dai vari client, in `transport` o in `type`. */
const HTTP_TRANSPORTS = ["streamable-http", "streamable_http", "streamableHttp", "http"];

function validateHttpServer(where: string, v: Record<string, unknown>, errors: string[]): McpServerConfig | null {
  if (v.command !== undefined) {
    errors.push(pick(`«${where}»: usa «command» oppure «url», non entrambi.`, `"${where}": use "command" or "url", not both.`));
    return null;
  }
  let protocol = "";
  try {
    protocol = new URL(String(v.url)).protocol;
  } catch {
    // Resta vuoto: lo segnala il controllo qui sotto.
  }
  if (protocol !== "http:" && protocol !== "https:") {
    errors.push(pick(`«${where}.url» deve essere un indirizzo http o https.`, `"${where}.url" must be an http or https address.`));
    return null;
  }
  const transport = v.transport ?? v.type;
  if (transport === "sse") {
    errors.push(pick(`«${where}»: il vecchio trasporto SSE non è supportato, serve Streamable HTTP.`, `"${where}": the old SSE transport is not supported, Streamable HTTP is required.`));
    return null;
  }
  if (transport !== undefined && !HTTP_TRANSPORTS.includes(transport as string)) {
    errors.push(pick(`«${where}.transport» non è supportato: usa "streamable-http".`, `"${where}.transport" is not supported: use "streamable-http".`));
    return null;
  }
  const server: McpServerConfig = { url: String(v.url) };
  if (transport !== undefined) server.transport = transport as string;
  if (v.headers !== undefined) {
    if (typeof v.headers !== "object" || v.headers === null || Object.values(v.headers).some((x) => typeof x !== "string")) {
      errors.push(pick(`«${where}.headers» deve essere un oggetto di testi.`, `"${where}.headers" must be an object of texts.`));
      return null;
    }
    server.headers = v.headers as Record<string, string>;
  }
  if (v.disabled === true) server.disabled = true;
  return server;
}

export async function loadConfig(): Promise<{ config: AppConfig; errors: string[] }> {
  const b = await backend();
  const text = await b.read(null, CONFIG_FILE);
  if (text === null) {
    await saveConfig(configTemplate);
    return { config: structuredClone(configTemplate), errors: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { config: structuredClone(configTemplate), errors: [pick(`config.json non è JSON valido: ${String(e)}`, `config.json is not valid JSON: ${String(e)}`)] };
  }
  const result = validateConfig(raw);
  // Un file nel vecchio formato si riscrive subito, così gli id dei provider restano stabili.
  const legacy = typeof raw === "object" && raw !== null && "provider" in raw && !("providers" in raw);
  if (legacy && !result.errors.length) await saveConfig(result.config);
  return result;
}

/** Copia di un config.json non valido, fatta prima di riscriverlo. */
export const configBackup = (now: number) => `config.backup-${now}.json`;

/**
 * Salva la configurazione. Se il file su disco non è valido (es. una virgola di troppo scritta a mano) la configurazione
 * in memoria non contiene tutto ciò che c'era: se ne tiene una copia, così provider, chiavi e token non si perdono.
 * Se la copia non riesce, il file non si tocca.
 */
export function saveConfig(config: AppConfig): Promise<void> {
  return serial(async () => {
    const text = await (await backend()).read(null, CONFIG_FILE);
    if (text?.trim()) {
      let valid = false;
      try {
        valid = !validateConfig(JSON.parse(text)).errors.length;
      } catch {
        // JSON non valido: serve la copia.
      }
      if (!valid) await (await backend()).write(null, configBackup(Date.now()), text);
    }
    await writeJson(CONFIG_FILE, config);
  });
}

// ---------------------------------------------------------------- chat

const CHAT_INDEX = "chats/index.json";

function summarize(chat: Chat): ChatSummary {
  return {
    id: chat.id, title: chat.title, assistantId: chat.assistantId, taskId: chat.taskId, spaceId: chat.spaceId,
    workspace: chat.workspace, looping: chat.loop?.status === "running" || undefined, updatedAt: chat.updatedAt,
  };
}

export async function listChats(): Promise<ChatSummary[]> {
  let index = await readJson<ChatSummary[]>(CHAT_INDEX).catch(() => null);
  if (!index) {
    // Indice mancante o rovinato: lo ricostruisce leggendo le chat.
    const b = await backend();
    const files = (await b.list(null, "chats")).filter((f) => !f.isDir && f.name !== "index.json");
    index = [];
    for (const f of files) {
      const chat = await readJson<Chat>(f.path).catch(() => null);
      if (chat?.id) index.push(summarize(chat));
    }
    await writeJson(CHAT_INDEX, index);
  }
  return index.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadChat(id: string): Promise<Chat | null> {
  return readJson<Chat>(`chats/${id}.json`);
}

export function saveChat(chat: Chat): Promise<void> {
  return serial(() => persistChat(chat));
}

/** Da chiamare nella coda di saveChat oppure dentro maintainData. */
export async function persistChat(chat: Chat) {
  await writeJson(`chats/${chat.id}.json`, chat);
  const index = (await listChats()).filter((c) => c.id !== chat.id);
  index.push(summarize(chat));
  await writeJson(CHAT_INDEX, index);
}

export function deleteChat(id: string): Promise<void> {
  return serial(async () => {
    const b = await backend();
    await b.remove(null, `chats/${id}.json`);
    // Immagini e istantanee della chat non servono più.
    await b.remove(null, `images/${id}`).catch(() => {});
    await b.remove(null, `snapshots/${id}`).catch(() => {});
    await writeJson(CHAT_INDEX, (await listChats()).filter((c) => c.id !== id));
  });
}

// ---------------------------------------------------------------- workspace

const SPACES_FILE = "spaces.json";

/** Workspace nell'ordine della barra laterale. */
export async function listSpaces(): Promise<Space[]> {
  const list = await readJson<Space[]>(SPACES_FILE).catch(() => null);
  return Array.isArray(list) ? list.filter((s) => s?.id && typeof s.name === "string") : [];
}

export function saveSpaces(spaces: Space[]): Promise<void> {
  return serial(() => writeJson(SPACES_FILE, spaces));
}

// ---------------------------------------------------------------- assistenti

export async function listAssistants(): Promise<Assistant[]> {
  const b = await backend();
  const files = (await b.list(null, "assistants")).filter((f) => !f.isDir && f.name.endsWith(".json"));
  const out: Assistant[] = [];
  for (const f of files) {
    const a = await readJson<Assistant>(f.path).catch(() => null);
    if (a?.id) out.push(a);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "it"));
}

export async function saveAssistant(assistant: Assistant): Promise<void> {
  await writeJson(`assistants/${assistant.id}.json`, assistant);
}

export async function deleteAssistant(id: string): Promise<void> {
  await (await backend()).remove(null, `assistants/${id}.json`);
}

// ---------------------------------------------------------------- knowledge

// Struttura su disco di una knowledge:
//   knowledge/<id>/knowledge.json   nome ed elenco dei file
//   knowledge/<id>/files/<nome>     file originali
//   knowledge/<id>/index/<docId>.json  testo estratto, diviso in parti

const kbDir = (id: string) => `knowledge/${id}`;
const kbMeta = (id: string) => `${kbDir(id)}/knowledge.json`;

/** Nome di file valido su Windows, macOS e Linux. */
export function safeFileName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim();
  return clean || "file";
}

export async function listKnowledgeBases(): Promise<KnowledgeBase[]> {
  const b = await backend();
  const dirs = (await b.list(null, "knowledge")).filter((e) => e.isDir);
  const out: KnowledgeBase[] = [];
  for (const d of dirs) {
    const kb = await readJson<KnowledgeBase>(kbMeta(d.name)).catch(() => null);
    if (kb?.id) out.push(kb);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "it"));
}

export async function loadKnowledgeBase(id: string): Promise<KnowledgeBase | null> {
  return readJson<KnowledgeBase>(kbMeta(id)).catch(() => null);
}

export async function createKnowledgeBase(name: string): Promise<KnowledgeBase> {
  const kb: KnowledgeBase = { id: newId(), name: name.trim(), createdAt: Date.now(), files: [] };
  await writeJson(kbMeta(kb.id), kb);
  return kb;
}

export function renameKnowledgeBase(id: string, name: string): Promise<void> {
  return serial(async () => {
    const kb = await loadKnowledgeBase(id);
    if (kb) await writeJson(kbMeta(id), { ...kb, name: name.trim() });
  });
}

export async function deleteKnowledgeBase(id: string): Promise<void> {
  await (await backend()).remove(null, kbDir(id));
}

/** Aggiunge un file a una knowledge; un file con lo stesso nome viene sostituito. */
export function addKnowledgeFile(id: string, file: File, doc: KnowledgeDoc, data: Uint8Array): Promise<void> {
  return serial(async () => {
    const kb = await loadKnowledgeBase(id);
    if (!kb) throw new Error(pick("Knowledge non trovata", "Knowledge not found"));
    const b = await backend();
    const name = safeFileName(file.name);
    const old = kb.files.find((f) => f.name === name);
    if (old) await b.remove(null, `${kbDir(id)}/index/${old.id}.json`);
    await b.writeBytes(`${kbDir(id)}/files/${name}`, data);
    await writeJson(`${kbDir(id)}/index/${doc.id}.json`, { ...doc, name });
    const entry: KnowledgeFile = { id: doc.id, name, size: file.size, addedAt: doc.addedAt, chunkCount: doc.chunks.length };
    await writeJson(kbMeta(id), { ...kb, files: [...kb.files.filter((f) => f.name !== name), entry] });
  });
}

export function removeKnowledgeFile(id: string, fileId: string): Promise<void> {
  return serial(async () => {
    const kb = await loadKnowledgeBase(id);
    const entry = kb?.files.find((f) => f.id === fileId);
    if (!kb || !entry) return;
    const b = await backend();
    await b.remove(null, `${kbDir(id)}/files/${entry.name}`);
    await b.remove(null, `${kbDir(id)}/index/${fileId}.json`);
    await writeJson(kbMeta(id), { ...kb, files: kb.files.filter((f) => f.id !== fileId) });
  });
}

/** Tutti i documenti (testo diviso in parti) di una knowledge. */
export async function loadKnowledgeDocs(id: string): Promise<KnowledgeDoc[]> {
  const kb = await loadKnowledgeBase(id);
  if (!kb) return [];
  const docs = await Promise.all(
    kb.files.map((f) => readJson<KnowledgeDoc>(`${kbDir(id)}/index/${f.id}.json`).catch(() => null)),
  );
  return docs.filter((d): d is KnowledgeDoc => !!d);
}

export function knowledgeFolder(id: string): string {
  return kbDir(id);
}
