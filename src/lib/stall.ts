/** Ripetizioni dopo le quali il modello riceve una nota. */
export const STALL_AT = 3;

const WRITES = new Set(["write_file", "edit_file"]);

/** true se il comando è finito con un codice diverso da 0 o per timeout (non se l'ha fermato o rifiutato l'utente). */
function commandFailed(output: string): boolean {
  return /^Codice di uscita: (?!0\b)|^Comando interrotto dopo /.test(output);
}

/**
 * Si accorge quando il modello gira a vuoto e restituisce una nota da aggiungere al risultato dello strumento.
 * Non blocca nulla. Vale per un turno.
 */
export class StallDetector {
  private same = new Map<string, number>();
  private failedCommands = new Map<string, number>();
  private errors = 0;

  check(name: string, args: string, output: string, error: boolean): string | undefined {
    const isCommand = name === "run_command";
    const failed = error || (isCommand && commandFailed(output));
    const hit = (n: number) => n > 0 && n % STALL_AT === 0;

    // Un file modificato cambia la situazione: rileggere o ripetere un controllo torna sensato.
    if (WRITES.has(name) && /^File (?:creato|aggiornato): /.test(output)) this.same.clear();
    const key = `${name}\0${args}\0${output}`;
    const same = (this.same.get(key) ?? 0) + 1;
    this.same.set(key, same);

    // Lo stesso comando che continua a fallire, anche con modifiche in mezzo.
    let sameCommand = 0;
    if (isCommand) {
      sameCommand = failed ? (this.failedCommands.get(args) ?? 0) + 1 : 0;
      this.failedCommands.set(args, sameCommand);
    }
    this.errors = failed ? this.errors + 1 : 0;

    if (hit(same)) {
      return `Hai ripetuto ${same} volte la stessa chiamata con lo stesso esito: se non stai aspettando qualcosa, rifarla non cambierà nulla. Cambia approccio oppure concludi spiegando cosa ti blocca.`;
    }
    if (hit(sameCommand)) {
      return (
        `Questo comando è fallito ${sameCommand} volte di fila: l'ipotesi su cui lavori è probabilmente sbagliata. ` +
        "Rileggi l'errore per intero, isola il caso più piccolo che fallisce e verifica la causa prima di modificare altro."
      );
    }
    if (hit(this.errors)) {
      return `${this.errors} operazioni di fila non riuscite. Fermati e controlla lo stato reale (percorsi, contenuto dei file, messaggio d'errore) prima di riprovare.`;
    }
    return undefined;
  }
}
