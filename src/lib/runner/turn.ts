import type { AgentsFile, AppConfig, Assistant, Attachment, Chat, ChatMessage, ChatMode, ConfirmRequest, ImageRef, ProviderConfig, Skill, Space } from "../../types";
import { t } from "../../i18n";
import { features, newId } from "../storage";
import { plainText } from "../text";
import type { BudgetMeter } from "../budgetMeter";
import { type ToolContext } from "../tools";

/**
 * Impostazioni effettive di una chat. Prevale la chat, poi l'assistente, poi il workspace.
 * MCP e skill: quelli dell'assistente se c'è, altrimenti quelli scelti nel workspace, altrimenti tutti.
 */
export function effective(chat: Chat, assistant: Assistant | undefined, allSkills: Skill[], mcpNames: string[], space?: Space) {
  const skills = assistant?.skills ?? space?.skills;
  const servers = assistant?.mcpServers ?? space?.mcpServers;
  return {
    workspace: chat.workspace ?? assistant?.workspace ?? space?.workspace,
    // Una knowledge alla volta: quella scelta nella chat ("" = nessuna), poi assistente, poi workspace.
    knowledgeId: (chat.knowledgeId ?? assistant?.knowledgeId ?? space?.knowledgeId) || undefined,
    skills: skills ? allSkills.filter((s) => skills.includes(s.folder)) : allSkills,
    mcpServers: servers ? servers.filter((n) => mcpNames.includes(n)) : mcpNames,
  };
}

/** Assistente della chat: quello scelto nella chat, altrimenti quello del workspace. */
export function chatAssistantId(chat: Chat, space?: Space): string | undefined {
  return chat.assistantId ?? space?.assistantId;
}

/** File del workspace inviati a ogni messaggio: massimo complessivo di caratteri. */
export const MAX_SPACE_CHARS = 200_000;

/** Modalità della chat: con la Modalità Plan spenta nelle Impostazioni si lavora sempre in Build. */
export function chatMode(chat: Chat, config: AppConfig): ChatMode {
  return features(config).planMode ? chat.mode ?? "build" : "build";
}

/** File del workspace entro il limite complessivo (gli ultimi oltre il limite vengono troncati). */
export function spaceFiles(space?: Space): Attachment[] | undefined {
  if (!space?.attachments?.length) return undefined;
  let left = MAX_SPACE_CHARS;
  const out: Attachment[] = [];
  for (const f of space.attachments) {
    if (left <= 0) break;
    out.push(f.content.length > left ? { ...f, content: f.content.slice(0, left) + "\n[… troncato]" } : f);
    left -= f.content.length;
  }
  return out;
}

export function titleFrom(text: string): string {
  const line = plainText(text);
  return line.length > 60 ? line.slice(0, 57) + "…" : line || t.chat.untitled;
}

export interface SendOptions {
  chat: Chat;
  text: string;
  attachments?: Attachment[];
  /** Immagini già salvate nella cartella dati (incollate, trascinate, scelte o @immagine). */
  images?: ImageRef[];
  /** Messaggio inviato da un'attività pianificata. */
  task?: { id: string; name: string };
  /** Provider e modello già risolti (vedi `resolveModel`). */
  provider: ProviderConfig;
  model: string;
  config: AppConfig;
  assistant?: Assistant;
  /** Workspace della chat (solo se la funzionalità è accesa). */
  space?: Space;
  skills: Skill[];
  mcpNames: string[];
  confirm(req: ConfirmRequest, signal?: AbortSignal): Promise<boolean>;
  meter?: BudgetMeter;
  signal: AbortSignal;
  onUpdate(chat: Chat): void;
  onAgents?(files: AgentsFile[]): void;
  /** Passo della preparazione in corso, prima che il modello riceva la richiesta. */
  onPhase?(text: string): void;
  /** Go Live avviato da inspect_page (per aggiornare il pulsante); presente solo nelle chat interattive. */
  onLiveStarted?(root: string, port: number): void;
  /** Risposte alle domande di ask_user (modalità Plan); assente nelle attività pianificate. */
  askUser?: ToolContext["askUser"];
  /** Finestra di contesto del modello, per compattare fra un giro e l'altro del loop. */
  contextWindow?: number;
  /** Salvataggio della chat fra i giri del loop (predefinito saveChat). */
  save?(chat: Chat): Promise<void>;
}

/** Stato del turno condiviso fra gli agenti: ogni aggiornamento parte dall'ultima versione della chat. */
export interface Turn {
  chat: Chat;
  user: ChatMessage;
  set(chat: Chat): void;
}

export function startTurn(o: SendOptions, loop?: number): Turn {
  const user: ChatMessage = {
    ...(loop ? { loop } : {}),
    id: newId(),
    role: "user",
    content: o.text,
    attachments: o.attachments?.length ? o.attachments : undefined,
    images: o.images?.length ? o.images : undefined,
    task: o.task,
    createdAt: Date.now(),
  };
  const turn: Turn = {
    chat: {
      ...o.chat,
      title: o.chat.messages.length || o.chat.title ? o.chat.title : titleFrom(o.text),
      messages: [...o.chat.messages, user],
      updatedAt: Date.now(),
    },
    user,
    set(chat) {
      turn.chat = chat;
      o.onUpdate(chat);
    },
  };
  o.onUpdate(turn.chat);
  return turn;
}

export function loopAllowed(o: Omit<SendOptions, "text">): boolean {
  return !o.task && chatMode(o.chat, o.config) !== "plan" && !(o.chat.multi && features(o.config).multiAgent);
}
