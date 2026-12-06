import { t } from "../i18n";
import type { ConfirmRequest } from "../types";
import { backend } from "./backend";
import { playSound, type SoundKind } from "./sound";
import { plainText } from "./text";

/** Interruttore delle Impostazioni (aggiornato dallo stato dell'app). */
let enabled = true;

export function setNotificationsEnabled(on: boolean): void {
  enabled = on;
}

/** Testo breve per una notifica, su una riga. */
export function shortText(text: string, max = 140): string {
  const line = plainText(text);
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

/**
 * Suona (se indicato e se i suoni sono accesi) e invia la notifica solo se Hexagon non è in primo piano
 * (altra finestra attiva o app ridotta a icona).
 */
export async function notifyIfAway(title: string, body: string, sound?: SoundKind): Promise<void> {
  if (sound) playSound(sound);
  if (!enabled) return;
  try {
    const b = await backend();
    if (await b.inBackground()) await b.notify(title, shortText(body));
  } catch {
    // Le notifiche sono un aiuto: un errore qui non deve fermare il lavoro.
  }
}

/** Corpo della notifica per una richiesta di approvazione. */
export function approvalText(req: ConfirmRequest): string {
  if (req.kind === "write") return t.notify.write(req.path);
  if (req.kind === "command") return `$ ${req.command}`;
  if (req.kind === "memory") return t.memory.notify(req.text);
  return t.notify.mcp(req.server, req.tool);
}
