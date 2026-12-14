import { pick } from "../i18n";
import type { AgentsFile, FsEntry, McpServerConfig, SearchHit } from "../types";
import { fromBase64, toBase64 } from "./bytes";

export interface CheckpointDifference {
  path: string;
  current: string | null;
  saved: string | null;
}

export interface DataBackup {
  id: string;
  version: string;
  kind: "update" | "manual" | "restore";
  bytes: number;
  files: number;
}

/**
 * Accesso al sistema: nell'app desktop passa dai comandi Rust (con sandbox),
 * nel browser (solo sviluppo dell'interfaccia) usa una simulazione in memoria.
 */
export interface Backend {
  desktop: boolean;
  dataDir(): Promise<string>;
  listBackups(): Promise<DataBackup[]>;
  createBackup(): Promise<void>;
  restoreBackup(id: string): Promise<void>;
  openBackups(): Promise<void>;
  /** Apre nel file manager la cartella dati o una sua sottocartella. */
  openDataDir(path?: string): Promise<void>;
  openConfig(): Promise<void>;
  /** Apre MEMORY.md della cartella (null = cartella dati) o lo mostra in Esplora file. */
  openMemory(root: string | null, reveal: boolean): Promise<void>;
  /** `root` null = cartella dati dell'app. */
  list(root: string | null, path: string, recursive?: boolean): Promise<FsEntry[]>;
  read(root: string | null, path: string): Promise<string | null>;
  write(root: string | null, path: string, content: string): Promise<void>;
  /** Salva un file binario nella cartella dati. */
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  /** Legge un file binario (immagini); `root` null = cartella dati dell'app. */
  readBytes(root: string | null, path: string): Promise<Uint8Array>;
  remove(root: string | null, path: string): Promise<void>;
  search(root: string | null, query: string, limit: number): Promise<SearchHit[]>;
  findAgentsMd(root: string): Promise<AgentsFile[]>;
  installSkill(src: string): Promise<string>;
  pickFolder(title: string): Promise<string | null>;
  openUrl(url: string): Promise<void>;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  mcpStart(id: string, cfg: McpServerConfig): Promise<void>;
  mcpSend(id: string, message: string): Promise<void>;
  mcpStop(id: string): Promise<void>;
  onMcpEvent(cb: (event: McpEvent) => void): Promise<() => void>;
  /** Avvia una riga di comando nella cartella di lavoro (solo app desktop). */
  runCommand(id: string, root: string, command: string): Promise<void>;
  killCommand(id: string): Promise<void>;
  onCommandEvent(cb: (event: CommandEvent) => void): Promise<() => void>;
  /** Istantanee della cartella per annullare i comandi (solo app desktop). */
  snapshotCreate(root: string, chat: string, id: string): Promise<{ complete: boolean; files: number; bytes: number; skipped: number }>;
  checkpointFiles(root: string, chat: string, id: string, selected?: CheckpointDifference[], partial?: boolean): Promise<CheckpointDifference[]>;
  snapshotRestore(root: string, chat: string, id: string, dryRun: boolean): Promise<{ restored: string[]; deleted: string[] }>;
  snapshotDelete(chat: string, id: string): Promise<void>;
  /** Apre una pagina di Go Live in una finestra nascosta: rapporto JSON e screenshot PNG in base64 (Windows). */
  inspectPage(url: string, waitMs: number, screenshot: boolean): Promise<{ report: string | null; screenshot: string | null; screenshotError: string | null }>;
  /** Go Live: serve la cartella su http://127.0.0.1:<porta>/ (solo app desktop); restituisce la porta. */
  liveStart(root: string): Promise<number>;
  liveStop(root: string): Promise<void>;
  liveList(): Promise<{ root: string; port: number }[]>;
  /** true se la finestra non è in primo piano (altra app attiva, ridotta a icona o nascosta). */
  inBackground(): Promise<boolean>;
  /** Notifica di sistema; non fa nulla se l'utente non ha dato il permesso. */
  notify(title: string, body: string): Promise<void>;
  /** Impedisce la sospensione del PC (solo app desktop; lo schermo può spegnersi). */
  keepAwake(on: boolean): Promise<void>;
  /** Con true chiudere la finestra la nasconde nell'area di notifica invece di uscire. */
  setCloseToTray(on: boolean): Promise<void>;
  /** Versione installata dell'app ("" nel browser). */
  appVersion(): Promise<string>;
  /** Indirizzo del manifesto per le prove (variabile HEXAGON_UPDATE_URL), altrimenti null. */
  updateUrlOverride(): Promise<string | null>;
  /** Avvia l'installer già scaricato; Rust ricontrolla firma e hash, poi chiude Hexagon. */
  runUpdate(data: Uint8Array, m: { version: string; sha256: string; signature: string }): Promise<void>;
}

export type CommandEvent =
  | { type: "output"; id: string; stream: "stdout" | "stderr"; line: string }
  | { type: "exit"; id: string; code: number | null };

export type McpEvent =
  | { type: "line"; id: string; line: string }
  | { type: "stderr"; id: string; line: string }
  | { type: "exit"; id: string };

const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function desktopBackend(): Promise<Backend> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  const { open } = await import("@tauri-apps/plugin-dialog");
  const http = await import("@tauri-apps/plugin-http");
  const opener = await import("@tauri-apps/plugin-opener");
  const notification = await import("@tauri-apps/plugin-notification");
  const { getCurrentWindow } = await import("@tauri-apps/api/window");

  return {
    desktop: true,
    dataDir: () => invoke("data_dir"),
    listBackups: () => invoke("backup_list"),
    createBackup: () => invoke("backup_create"),
    restoreBackup: (id) => invoke("backup_restore", { id }),
    openBackups: () => invoke("backup_open"),
    openDataDir: (path) => invoke("open_data_dir", { path: path ?? null }),
    openConfig: () => invoke("open_config"),
    openMemory: (root, reveal) => invoke("memory_open", { root, reveal }),
    list: (root, path, recursive = false) => invoke("fs_list", { root, path, recursive }),
    read: (root, path) => invoke("fs_read", { root, path }),
    write: (root, path, content) => invoke("fs_write", { root, path, content }),
    writeBytes: (path, data) => invoke("data_write_bytes", data, { headers: { path: encodeURIComponent(path) } }),
    readBytes: async (root, path) => new Uint8Array(await invoke<ArrayBuffer>("fs_read_bytes", { root, path })),
    remove: (root, path) => invoke("fs_delete", { root, path }),
    search: (root, query, limit) => invoke("fs_search", { root, query, limit }),
    findAgentsMd: (root) => invoke("find_agents_md", { root }),
    installSkill: (src) => invoke("skill_install", { src }),
    async pickFolder(title) {
      const picked = await open({ directory: true, multiple: false, title });
      return typeof picked === "string" ? picked : null;
    },
    openUrl: (url) => opener.openUrl(url),
    async inBackground() {
      const w = getCurrentWindow();
      const [focused, minimized, visible] = await Promise.all([w.isFocused(), w.isMinimized(), w.isVisible()]);
      return !focused || minimized || !visible;
    },
    async notify(title, body) {
      let granted = await notification.isPermissionGranted();
      if (!granted) granted = (await notification.requestPermission()) === "granted";
      if (granted) notification.sendNotification({ title, body });
    },
    fetch: (url, init) => http.fetch(url, init),
    keepAwake: (on) => invoke("keep_awake", { on }),
    setCloseToTray: (on) => invoke("set_close_to_tray", { on }),
    appVersion: async () => (await import("@tauri-apps/api/app")).getVersion(),
    updateUrlOverride: () => invoke("update_manifest_override"),
    runUpdate: (data, m) => invoke("update_run", data, { headers: { version: m.version, sha256: m.sha256, signature: m.signature } }),
    mcpStart: (id, cfg) =>
      invoke("mcp_start", { id, command: cfg.command, args: cfg.args ?? [], env: cfg.env ?? {}, cwd: cfg.cwd ?? null }),
    mcpSend: (id, message) => invoke("mcp_send", { id, message }),
    mcpStop: (id) => invoke("mcp_stop", { id }),
    async onMcpEvent(cb) {
      const offs = await Promise.all([
        listen<{ id: string; line: string }>("mcp-line", (e) => cb({ type: "line", ...e.payload })),
        listen<{ id: string; line: string }>("mcp-stderr", (e) => cb({ type: "stderr", ...e.payload })),
        listen<{ id: string }>("mcp-exit", (e) => cb({ type: "exit", ...e.payload })),
      ]);
      return () => offs.forEach((off) => off());
    },
    runCommand: (id, root, command) => invoke("cmd_run", { id, root, command }),
    killCommand: (id) => invoke("cmd_kill", { id }),
    snapshotCreate: (root, chat, id) => invoke("snapshot_create", { root, chat, id }),
    checkpointFiles: (root, chat, id, selected, partial = false) => invoke("checkpoint_files", { root, chat, id, selected: selected ?? null, partial }),
    snapshotRestore: (root, chat, id, dryRun) => invoke("snapshot_restore", { root, chat, id, dryRun }),
    snapshotDelete: (chat, id) => invoke("snapshot_delete", { chat, id }),
    inspectPage: (url, waitMs, screenshot) => invoke("page_inspect", { url, waitMs, screenshot }),
    liveStart: (root) => invoke("live_start", { root }),
    liveStop: (root) => invoke("live_stop", { root }),
    liveList: () => invoke("live_list"),
    async onCommandEvent(cb) {
      const offs = await Promise.all([
        listen<{ id: string; stream: "stdout" | "stderr"; line: string }>("cmd-output", (e) => cb({ type: "output", ...e.payload })),
        listen<{ id: string; code: number | null }>("cmd-exit", (e) => cb({ type: "exit", ...e.payload })),
      ]);
      return () => offs.forEach((off) => off());
    },
  };
}

/** Simulazione per lo sviluppo nel browser: i dati dell'app restano nel localStorage. */
function browserBackend(): Backend {
  const DATA = "harness-data:";
  const mem = new Map<string, string>();
  const demoRoot = pick("C:\\Demo\\progetto", "C:\\Demo\\project");
  mem.set(`${demoRoot}::README.md`, pick("# Progetto demo\n\nCartella di prova per l'anteprima nel browser.\n", "# Demo project\n\nTest folder for the browser preview.\n"));
  mem.set(`${demoRoot}::AGENTS.md`, pick("Rispondi sempre in italiano e in modo conciso.\n", "Always answer in English and keep it concise.\n"));
  mem.set(`${demoRoot}::src/index.js`, "console.log('ciao');\n");

  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\/+$/, "");
  const checkRel = (p: string) => {
    if (/^([a-z]:|\/)/i.test(p) || norm(p).split("/").includes("..")) {
      throw pick("Percorso fuori dalla cartella consentita: ", "Path outside the allowed folder: ") + p;
    }
    return norm(p);
  };
  const keys = (root: string | null): [string, string][] => {
    if (root === null) {
      const out: [string, string][] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)!;
        if (k.startsWith(DATA)) out.push([k.slice(DATA.length), localStorage.getItem(k) ?? ""]);
      }
      return out;
    }
    return [...mem.entries()]
      .filter(([k]) => k.startsWith(root + "::"))
      .map(([k, v]) => [k.slice(root.length + 2), v]);
  };
  const get = (root: string | null, p: string) =>
    root === null ? localStorage.getItem(DATA + p) : mem.get(`${root}::${p}`) ?? null;
  const set = (root: string | null, p: string, v: string) =>
    root === null ? localStorage.setItem(DATA + p, v) : void mem.set(`${root}::${p}`, v);
  const del = (root: string | null, p: string) =>
    root === null ? localStorage.removeItem(DATA + p) : void mem.delete(`${root}::${p}`);

  const unsupported = () => Promise.reject("Disponibile solo nell'app desktop");
  const BYTES = "base64:";

  return {
    desktop: false,
    dataDir: async () => "(browser) localStorage",
    openDataDir: unsupported,
    openConfig: unsupported,
    openMemory: unsupported,
    async list(root, path, recursive = false) {
      const base = checkRel(path);
      const prefix = base ? base + "/" : "";
      const seen = new Map<string, FsEntry>();
      for (const [p, v] of keys(root)) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length).split("/");
        const depth = recursive ? rest.length : 1;
        for (let d = 1; d <= depth; d++) {
          const rel = prefix + rest.slice(0, d).join("/");
          const isDir = d < rest.length;
          if (!seen.has(rel)) seen.set(rel, { name: rest[d - 1], path: rel, isDir, size: isDir ? 0 : v.length });
        }
      }
      return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
    },
    read: async (root, path) => get(root, checkRel(path)),
    write: async (root, path, content) => set(root, checkRel(path), content),
    // Nel browser si conservano solo le immagini (in base64); per gli altri file basta un segnaposto.
    writeBytes: async (path, data) =>
      set(null, checkRel(path), path.startsWith("images/") ? BYTES + toBase64(data) : `[${data.length} byte]`),
    async readBytes(root, path) {
      const v = get(root, checkRel(path));
      if (v === null || !v.startsWith(BYTES)) throw new Error(pick(`File non trovato: ${path}`, `File not found: ${path}`));
      return fromBase64(v.slice(BYTES.length));
    },
    async remove(root, path) {
      const p = checkRel(path);
      for (const [k] of keys(root)) if (k === p || k.startsWith(p + "/")) del(root, k);
    },
    async search(root, query, limit) {
      const hits: SearchHit[] = [];
      const q = query.toLowerCase();
      for (const [path, text] of keys(root)) {
        text.split("\n").forEach((line, i) => {
          if (hits.length < limit && line.toLowerCase().includes(q)) hits.push({ path, line: i + 1, text: line.trim() });
        });
      }
      return hits;
    },
    async findAgentsMd(root) {
      const content = mem.get(`${root}::AGENTS.md`);
      return content ? [{ path: `${root}\\AGENTS.md`, content }] : [];
    },
    async installSkill() {
      const name = "esempio-skill";
      set(null, `skills/${name}/SKILL.md`, pick("---\nname: esempio-skill\ndescription: Skill di esempio per l'anteprima nel browser.\n---\n\nQuando viene usata, rispondi con un elenco puntato.\n", "---\nname: example-skill\ndescription: Example skill for the browser preview.\n---\n\nWhen it is used, reply with a bulleted list.\n"));
      return name;
    },
    pickFolder: async () => demoRoot,
    openUrl: async (url) => void window.open(url, "_blank", "noopener"),
    inBackground: async () => document.visibilityState === "hidden" || !document.hasFocus(),
    async notify(title, body) {
      if (typeof Notification === "undefined") return;
      if (Notification.permission === "default") await Notification.requestPermission();
      if (Notification.permission === "granted") new Notification(title, { body, icon: "/icon.png" });
    },
    fetch: (url, init) => window.fetch(url, init),
    keepAwake: async () => {},
    setCloseToTray: async () => {},
    appVersion: async () => "",
    updateUrlOverride: async () => null,
    runUpdate: unsupported,
    listBackups: unsupported,
    createBackup: unsupported,
    restoreBackup: unsupported,
    openBackups: unsupported,
    mcpStart: unsupported,
    mcpSend: unsupported,
    mcpStop: async () => {},
    onMcpEvent: async () => () => {},
    runCommand: unsupported,
    killCommand: async () => {},
    snapshotCreate: unsupported,
    checkpointFiles: unsupported,
    snapshotRestore: unsupported,
    snapshotDelete: async () => {},
    inspectPage: unsupported,
    liveStart: unsupported,
    liveStop: async () => {},
    liveList: async () => [],
    onCommandEvent: async () => () => {},
  };
}

let instance: Promise<Backend> | null = null;

export function backend(): Promise<Backend> {
  instance ??= isDesktop ? desktopBackend() : Promise.resolve(browserBackend());
  return instance;
}
