import type { AccentId } from "./lib/theme";
export interface ProviderConfig {
  /** Identificativo stabile, usato nei riferimenti ai modelli ("<id>::<modello>"). */
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  /** Spento con lo switch: i suoi modelli non compaiono e non si usano. Assente = attivo. */
  disabled?: boolean;
}

/** Processo locale (`command`) oppure server HTTP già in esecuzione (`url`): mai entrambi. */
export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  transport?: string;
  disabled?: boolean;
}

export interface AppConfig {
  providers: ProviderConfig[];
  /** Riferimento al modello ("<id provider>::<modello>"). */
  defaultModel?: string;
  /** Istruzioni valide per tutte le chat, prima di quelle dell'assistente. */
  systemPrompt?: string;
  /** Strumento run_command (ogni comando chiede comunque conferma). Assente = attivo. */
  allowCommands?: boolean;
  /** Notifiche di sistema quando l'app non è in primo piano. Assente = attive. */
  notifications?: boolean;
  /** Suoni a compito finito o quando Hexagon aspetta l'utente. Assente = attivi. */
  sounds?: boolean;
  /** Elenco delle chat nascosto. Assente = visibile. */
  sidebarHidden?: boolean;
  /** Larghezza dell'elenco delle chat in pixel. Assente = quella iniziale. */
  sidebarWidth?: number;
  /** Ordine delle pagine nella barra di icone. Assente = quello iniziale. */
  railOrder?: string[];
  /** Chiede conferma prima di ogni modifica della memoria, anche con "Approva sempre". Assente = no. */
  memoryConfirm?: boolean;
  /** Memoria accesa nelle nuove chat. Assente = sì. */
  memoryDefault?: boolean;
  /** Auto approvazione accesa nelle nuove chat. Assente = no. */
  autoApproveDefault?: boolean;
  /** Cartelle delle skill spente con lo switch: non arrivano al modello. Assente = tutte attive. */
  disabledSkills?: string[];
  /** Controllo degli aggiornamenti all'avvio. Assente = attivo. */
  autoUpdate?: boolean;
  /** Colore d'accento dell'interfaccia (vedi `src/lib/theme.ts`). Assente = indaco. */
  accent?: AccentId;
  /** Finestra di contesto quando il provider non la comunica (token). */
  contextWindow?: number;
  /** Passaggi massimi con strumenti in un turno. Assente = 100. */
  maxSteps?: number;
  /** Giri massimi di un loop prima di fermarsi. Assente = 50. */
  maxLoopTurns?: number;
  loopBudget?: BudgetLimits;
  /** Funzionalità accese o spente dalle Impostazioni. Assente = attiva (vedi `features`). */
  features?: Partial<Features>;
  /** Parametri di generazione per tutte le chat (ogni chat può cambiarli). */
  modelParams?: ModelParams;
  /** Controllo remoto da Telegram. */
  telegram?: TelegramConfig;
  mcpServers: Record<string, McpServerConfig>;
}

/** Parametri di generazione; un campo assente non si invia e decide il provider. */
export interface ModelParams {
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  maxTokens?: number;
  seed?: number;
}

/** JSON Schema della chat, usato come Structured Outputs («response_format», sempre strict). */
export interface ChatSchema {
  name: string;
  /** Testo scritto dall'utente, conservato anche se non è valido. */
  text: string;
}

export interface Features {
  assistants: boolean;
  knowledge: boolean;
  /** Mostra Plan accanto a Build e Loop. */
  planMode: boolean;
  multiAgent: boolean;
  /** Richiamo a fine turno se il codice cambiato non è stato verificato. */
  verify: boolean;
  skills: boolean;
  tasks: boolean;
  mcp: boolean;
  /** Go Live e inspect_page. */
  goLive: boolean;
  /** Modello, modello usato e token sotto le risposte. */
  details: boolean;
  /** Parametri del modello, globali e per chat. */
  params: boolean;
  /** JSON Schema (Structured Outputs) per chat. */
  schema: boolean;
  /** Workspace: gruppi di chat con un contesto comune. */
  spaces: boolean;
  /** Controllo remoto da un bot Telegram. */
  telegram: boolean;
  /** Memoria globale e del progetto (MEMORY.md). */
  memory: boolean;
}

/** Bot Telegram dell'utente (uno per installazione) e chat abbinata. */
export interface TelegramConfig {
  token: string;
  /** Chat Telegram abbinata: l'unica da cui si accettano comandi. */
  chatId?: number;
  /** Nome dell'utente Telegram abbinato, per le Impostazioni. */
  user?: string;
  /** Impedisce la sospensione del PC mentre il bot è collegato. Assente = attivo. */
  keepAwake?: boolean;
}

/**
 * Workspace (nell'interfaccia): gruppo di chat con un contesto comune.
 * Nel codice si chiama "space" perché "workspace" indica già la cartella di lavoro.
 */
export interface Space {
  id: string;
  name: string;
  /** Gruppo chiuso nella barra laterale. */
  collapsed?: boolean;
  /** Istruzioni per tutte le chat del workspace (dopo quelle globali, prima dell'assistente). */
  systemPrompt?: string;
  /** File di testo inviati come contesto a ogni messaggio delle chat del workspace. */
  attachments?: Attachment[];
  /** Assistente delle chat che non ne hanno scelto uno. */
  assistantId?: string;
  knowledgeId?: string;
  model?: string;
  /** Cartella di lavoro. */
  workspace?: string;
  /** Server MCP e skill disponibili; assente = tutti (se l'assistente non ne indica). */
  mcpServers?: string[];
  skills?: string[];
  params?: ModelParams;
  createdAt: number;
  updatedAt: number;
}

export type ChatMode = "plan" | "build" | "loop";

export type ApprovalMode = "ask" | "auto";

/** Una scrittura approvata in un file della cartella, per poterla annullare. */
export interface FileChange {
  /** Id del messaggio dell'utente che ha avviato il turno. */
  turnId: string;
  /** Cartella di lavoro in cui è avvenuta la modifica. */
  root: string;
  path: string;
  before: string | null;
  after: string;
  at: number;
}

/** Memoria globale (cartella dati) o del progetto (cartella di lavoro), entrambe in MEMORY.md. */
export type MemoryScope = "global" | "project";

/** Una modifica alla memoria fatta dal modello, per mostrarla a fine risposta e poterla annullare. */
export interface MemoryChange {
  /** Id del messaggio dell'utente che ha avviato il turno. */
  turnId: string;
  scope: MemoryScope;
  /** Cartella del progetto (solo per scope "project"). */
  root?: string;
  action: "add" | "update" | "remove";
  /** Ricordo nuovo (add/update) o cancellato (remove). */
  text: string;
  /** Ricordo sostituito (update). */
  previous?: string;
  /** Contenuto del file prima e dopo (null = file assente). */
  before: string | null;
  after: string | null;
  at: number;
  undone?: boolean;
}

/** Copia della cartella presa prima del primo comando di un turno, per annullarne gli effetti. */
export interface Snapshot {
  id: string;
  /** Id del messaggio dell'utente che ha avviato il turno. */
  turnId: string;
  root: string;
  at: number;
  /** Primo comando del turno (solo per mostrarlo). */
  command: string;
  files: number;
  /** false: cartella troppo grande, i comandi di questo turno non si possono annullare. */
  complete: boolean;
}

export interface ChatSummaryBlock {
  text: string;
  /** Ultimo messaggio incluso nel riassunto. */
  upToId: string;
  at: number;
}

export type RepeatUnit = "none" | "minutes" | "hours" | "days" | "weeks";

/** Attività pianificata: un prompt eseguito a orari stabiliti, con risposte nella sua conversazione. */
export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  /** Prima esecuzione (ms). */
  startAt: number;
  repeat: RepeatUnit;
  /** Ogni quante unità ripetere (ignorato se repeat = none). */
  every: number;
  /** Dopo questa data (ms) l'attività non viene più eseguita. Assente = nessuna fine. */
  endAt?: number;
  model?: string;
  knowledgeId?: string;
  /** Cartella che l'attività può leggere (in sola lettura, come in modalità Plan). */
  workspace?: string;
  mcpServers: string[];
  skills: string[];
  enabled: boolean;
  /** Conversazione in cui vengono aggiunte le esecuzioni. */
  chatId: string;
  nextRunAt?: number;
  lastRunAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

/** Immagine salvata nella cartella dati (`images/<chat>/<id>.<ext>`). */
export interface ImageRef {
  file: string;
  name: string;
  mime: string;
}

export interface Attachment {
  path: string;
  content: string;
}

export interface Assistant {
  id: string;
  name: string;
  /** Breve descrizione, mostrata nelle anteprime. */
  description?: string;
  systemPrompt: string;
  model?: string;
  workspace?: string;
  skills: string[];
  mcpServers: string[];
  /** Knowledge predefinita delle chat di questo assistente. */
  knowledgeId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface Source {
  n: number;
  docId: string;
  docName: string;
  chunk: number;
  text: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  /** Ragionamento del modello: si mostra nella chat ma non torna al modello. */
  reasoning?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  commandStatus?: "passed" | "failed" | "denied";
  writtenPath?: string;
  goalReview?: GoalReview;
  finalPlan?: LoopTask[];
  sources?: Source[];
  /** File della cartella allegati con @percorso (messaggi dell'utente). */
  attachments?: Attachment[];
  /** Immagini: allegate dall'utente o restituite da uno strumento (es. screenshot della pagina). */
  images?: ImageRef[];
  /** Strumento ancora in esecuzione (es. comando con output in arrivo). */
  running?: boolean;
  /** Messaggio inviato da un'attività pianificata. */
  task?: { id: string; name: string };
  /** Avviso per l'utente su questo messaggio (es. memoria non letta). Non arriva al modello. */
  notice?: string;
  /** Messaggio automatico del loop: numero del giro. */
  loop?: number;
  error?: string;
  /** Tipo di errore, per il loop: "limit" = passaggi finiti, "retry" = temporaneo. */
  errorKind?: "limit" | "retry";
  /** Richiamo inviato al modello dopo questa risposta: ha cambiato codice senza verificarlo (vedi verify.ts). */
  nudge?: string;
  /** Elementi vecchi accorciati nella richiesta al modello, perché il contesto era quasi pieno. */
  trimmed?: number;
  model?: string;
  /** Modello che ha davvero generato la risposta, secondo il provider (intestazione `x-routed-via`). */
  routedVia?: string;
  /** Token consumati dall'intero turno (tutti i passaggi con strumenti), sull'ultimo messaggio. */
  usage?: TokenUsage;
  /** Fine del turno (ms), sull'ultimo messaggio: serve alla durata nel riepilogo. */
  endedAt?: number;
  /** Operazione con più agenti (coordinatore, sotto-agenti, revisore). */
  multi?: MultiRun;
  /** Risposta generata con uno JSON Schema (Structured Outputs): si mostra come JSON. */
  structured?: boolean;
  createdAt: number;
}

export type AgentStatus = "waiting" | "running" | "done" | "error" | "cancelled";

/** Lavoro di un agente: i passaggi fatti e il testo che sta producendo (vuoto a lavoro finito). */
export interface AgentTrace {
  steps: string[];
  text: string;
}

/** Sotto-task assegnato a un agente. */
export interface SubTask {
  id: string;
  title: string;
  instructions: string;
  /** File e cartelle che l'agente può modificare (relativi); vuota = sola lettura. */
  area: string[];
  /** Ciò che il coordinatore ha già scoperto, per non riesplorare. */
  context?: string;
  status: AgentStatus;
  /** Cosa sta facendo ora (es. "Modifica src/a.ts"). */
  activity?: string;
  trace?: AgentTrace;
  /** Resoconto finale dell'agente. */
  result?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
}

export type MultiStatus =
  | "analyzing" | "proposal" | "running" | "reviewing" | "done" | "partial" | "cancelled" | "error"
  /** Eseguito con un solo agente: proposta rifiutata o niente da parallelizzare. */
  | "single";

export interface MultiRun {
  status: MultiStatus;
  /** Perché si è passati all'agente singolo. */
  singleReason?: "declined" | "notParallel";
  /** Regole comuni che i pezzi devono rispettare per combaciare. */
  contracts?: string;
  tasks: SubTask[];
  reviewer?: { status: AgentStatus; activity?: string; startedAt?: number; endedAt?: number };
  /** Lavoro del coordinatore durante l'analisi. */
  activity?: string;
  trace?: AgentTrace;
  error?: string;
  startedAt: number;
  endedAt?: number;
}

export interface TokenUsage {
  input: number;
  output: number;
  /** Token in ingresso dell'ultima richiesta del turno: quanto è piena la finestra di contesto. */
  context?: number;
  /** Token in ingresso letti dalla cache del provider (compresi in `input`), se li comunica. */
  cached?: number;
  /** true se il provider non ha comunicato i token e il valore è stimato. */
  estimated?: boolean;
}

/** Appunti di lavoro della singola chat, mai esportati in MEMORY.md. */
export interface LoopNotes {
  decisions?: { choice: string; reason: string }[];
  attempts?: { approach: string; result: string; failed: boolean }[];
  issues?: { problem: string; solution?: string }[];
  files?: string[];
  written?: string[];
  checks?: { round: number; status: NonNullable<ChatMessage["commandStatus"]> }[];
  next?: string;
}

export interface LoopTask {
  title: string;
  criteria: string[];
  dependsOn?: number[];
  notes?: LoopNotes;
  /** Una prova per criterio, nell'ordine del piano. */
  evidence?: string[];
  review?: GoalReview;
}

export interface GoalReview {
  findings?: string[];
  outcome: "verified" | "revise" | "blocked" | "failed" | "unchecked" | "unavailable";
  detail: string;
}

/** Loop agentico della chat: le istruzioni vengono dalla skill, Hexagon rilancia il modello fino a `loop_finish`. */
export interface BudgetLimits {
  tokens?: number;
  minutes?: number;
  calls?: number;
}

export interface LoopBudget {
  limits: BudgetLimits;
  calls: number;
  elapsedMs: number;
  tokens: number;
  estimated?: boolean;
}

export interface LoopCheckpoint {
  id: string;
  root: string;
  at: number;
  task: number;
  files: number;
  bytes: number;
  skipped: number;
}

export interface ChatLoop {
  /** Presente solo mentre Loop aspetta il piano iniziale. */
  planningAttempts?: number;
  checkpoints?: LoopCheckpoint[];
  checkpointIssue?: "large" | "failed";
  restoredTask?: number;
  restoredAfter?: string;
  budget?: LoopBudget;
  /** Finestra di osservazione dello stallo, limitata al compito corrente. */
  watch?: LoopWatch;
  plan?: LoopTask[];
  startId?: string;
  revisions?: number;
  review?: GoalReview;
  /** Cartella della skill ciclica, vuota per il loop generico. */
  skill: string;
  goal: string;
  /** Giri fatti. */
  turns: number;
  /** Giri oltre i quali il loop si ferma. */
  limit: number;
  status: "running" | "paused" | "done";
  /** Perché è fermo: l'utente, il limite di giri o un errore. */
  reason?: "user" | "limit" | "error" | "stalled" | "budget";
  error?: string;
}

export type StallCause = "failure" | "reversal" | "repeat" | "tokens" | "reply";

export interface LoopWatch {
  failures?: { command: number; diagnostic: number }[];
  reads?: number[];
  edits?: { file: number; from: number; to: number; reversals: number }[];
  idle?: { steps: number; tokens: number };
  text?: number[];
  warning?: StallCause;
}

export interface Chat {
  id: string;
  title: string;
  assistantId?: string;
  model?: string;
  workspace?: string;
  /** Una knowledge alla volta: assente = quella dell'assistente, "" = nessuna. */
  knowledgeId?: string;
  /** Assente = build. */
  mode?: ChatMode;
  /** "auto": scritture, comandi e strumenti MCP approvati senza chiedere. Assente = chiedi ogni volta. */
  approval?: ApprovalMode;
  /** Modalità "Più agenti": ogni richiesta passa prima dal coordinatore. */
  multi?: boolean;
  /** false = memoria spenta in questa chat (né letta né modificata). Assente = accesa. */
  memory?: boolean;
  /** Parametri del modello di questa chat: prevalgono su quelli globali, campo per campo. */
  params?: ModelParams;
  /** JSON Schema della risposta (Structured Outputs). */
  schema?: ChatSchema;
  /** Conversazione di un'attività pianificata. */
  taskId?: string;
  /** Workspace a cui appartiene la chat. */
  spaceId?: string;
  changes?: FileChange[];
  memoryChanges?: MemoryChange[];
  snapshots?: Snapshot[];
  summary?: ChatSummaryBlock;
  loop?: ChatLoop;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatSummary {
  id: string;
  title: string;
  assistantId?: string;
  taskId?: string;
  spaceId?: string;
  /** Cartella di lavoro della chat (per la memoria dei progetti). */
  workspace?: string;
  /** Loop attivo: all'avvio riprende da solo. */
  looping?: boolean;
  updatedAt: number;
}

export interface KnowledgeChunk {
  i: number;
  text: string;
}

/** Testo estratto da un file, diviso in parti (`knowledge/<id>/index/<docId>.json`). */
export interface KnowledgeDoc {
  id: string;
  name: string;
  size: number;
  addedAt: number;
  chunks: KnowledgeChunk[];
}

export interface KnowledgeFile {
  id: string;
  name: string;
  size: number;
  addedAt: number;
  chunkCount: number;
}

/** Una knowledge è una cartella `knowledge/<id>/` con i file originali in `files/`. */
export interface KnowledgeBase {
  id: string;
  name: string;
  createdAt: number;
  files: KnowledgeFile[];
}

export interface Skill {
  name: string;
  description: string;
  body: string;
  folder: string;
  /** Skill ciclica (`loop: true`): il corpo spiega come eseguire un loop agentico. */
  loop?: boolean;
}

export interface AgentsFile {
  path: string;
  content: string;
}

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/** Richiesta di conferma mostrata all'utente prima di un'azione con effetti. */
export type ConfirmRequest = (
  /** `memory`: è un MEMORY.md con "Chiedi prima di modificare la memoria" attivo; mai approvata da "Approva sempre". */
  | { kind: "write"; path: string; before: string | null; after: string; memory?: true }
  | { kind: "mcp"; server: string; tool: string; args: unknown }
  | { kind: "command"; command: string; cwd: string }
  /** Modifica della memoria: mai approvata da "Approva sempre". */
  | { kind: "memory"; action: MemoryChange["action"]; scope: MemoryScope; text: string; previous?: string }
) & {
  /** Agente che chiede (modalità "Più agenti"). */
  agent?: string;
};
