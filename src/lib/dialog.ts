/** Domande sì/no con la finestra dell'app (al posto di quelle del sistema), una alla volta. */

export interface AskOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Azione distruttiva (es. eliminare): pulsante rosso, fuoco su "Annulla". */
  danger?: boolean;
}

export interface DialogRequest extends AskOptions {
  id: number;
  message: string;
  resolve(ok: boolean): void;
}

let queue: DialogRequest[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export const dialog = {
  ask(message: string, opts: AskOptions = {}): Promise<boolean> {
    return new Promise((resolve) => {
      const req: DialogRequest = {
        ...opts,
        id: nextId++,
        message,
        resolve(ok) {
          queue = queue.filter((r) => r !== req);
          emit();
          resolve(ok);
        },
      };
      queue = [...queue, req];
      emit();
    });
  },

  /** Richiesta mostrata ora (la prima della coda). */
  current(): DialogRequest | null {
    return queue[0] ?? null;
  },

  subscribe(cb: () => void): () => void {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};
