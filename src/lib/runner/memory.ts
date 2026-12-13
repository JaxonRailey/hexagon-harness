import type { ChatMode, MemoryChange, MemoryScope } from "../../types";
import { t, pick } from "../../i18n";
import { addMemory, cleanMemoryText, loadMemoryItems, readMemory, removeMemory, replaceMemory, resolveItem, rootOf, writeMemory } from "../memory";
import { type MemoryTools } from "../tools";
import type { SendOptions, Turn } from "./turn";

export async function prepareMemory(o: SendOptions, turn: Turn, workspace: string | undefined, mode: ChatMode, useMemory: boolean) {
  if (useMemory) o.onPhase?.(t.chat.phase.memory);
  // Una memoria che non si legge non ferma il turno, ma l'utente deve saperlo: altrimenti i ricordi spariscono in silenzio.
  const unread: string[] = [];
  const failed = (scope: MemoryScope) => (reason: string) => unread.push(t.memory.notRead(scope === "global" ? t.memory.scopeGlobal : t.memory.scopeProject, reason));
  const memoryRead = useMemory
    ? { global: await loadMemoryItems(null, failed("global")), project: workspace ? await loadMemoryItems(workspace, failed("project")) : undefined }
    : undefined;
  if (unread.length) {
    const notice = unread.join("\n");
    turn.set({ ...turn.chat, messages: turn.chat.messages.map((m) => (m.id === turn.user.id ? { ...m, notice } : m)) });
  }
  const memoryTools: MemoryTools | undefined = useMemory && !o.task ? {
    project: !!workspace,
    async change(op) {
      const root = rootOf(op.scope, workspace);
      const before = await readMemory(root);
      // Prima si calcola il risultato: un ricordo inesistente o ripetuto è un errore per il modello, non una domanda.
      const previous = op.action === "update" ? resolveItem(before, op.previous) : undefined;
      const removed = op.action === "remove" ? resolveItem(before, op.text) : undefined;
      const after = op.action === "add" ? addMemory(before, op.text)
        : op.action === "update" ? replaceMemory(before, op.previous, op.text)
        : removeMemory(before, op.text);
      const text = removed ?? cleanMemoryText(op.text);
      // "Chiedi prima" (o modalità Plan): la conferma non la salta neanche "Approva sempre".
      if (o.config.memoryConfirm || mode === "plan") {
        const ok = await o.confirm({ kind: "memory", action: op.action, scope: op.scope, text, previous });
        if (!ok) return pick("L'utente non ha approvato la modifica della memoria: non salvata.", "The user did not approve the memory change: not saved.");
      }
      await writeMemory(root, after);
      const change: MemoryChange = {
        turnId: turn.user.id, scope: op.scope, root: root ?? undefined, action: op.action, text, previous, before, after, at: Date.now(),
      };
      turn.set({ ...turn.chat, memoryChanges: [...(turn.chat.memoryChanges ?? []), change] });
      return op.action === "add" ? pick(`Ricordo salvato: ${text}`, `Memory saved: ${text}`) : op.action === "update" ? pick(`Ricordo aggiornato: ${text}`, `Memory updated: ${text}`) : pick(`Ricordo cancellato: ${text}`, `Memory deleted: ${text}`);
    },
  } : undefined;
  return { memoryRead, memoryTools };
}
