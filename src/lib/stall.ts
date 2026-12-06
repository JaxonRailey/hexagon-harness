import { t } from "../i18n";
/** Ripetizioni dopo le quali il modello riceve una nota. */
export const STALL_AT = 3;

const WRITES = new Set(["write_file", "edit_file"]);

/** true se il comando è finito con un codice diverso da 0 o per timeout (non se l'ha fermato o rifiutato l'utente). */
function commandFailed(output: string): boolean {
  return /^(?:Codice di uscita|Exit code): (?!0\b)|^(?:Comando interrotto dopo|Command interrupted after) /.test(output);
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
    if (WRITES.has(name) && /^(?:File creato|File aggiornato|File created|File updated): /.test(output)) this.same.clear();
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
      return t.prompt.stallSame(same);
    }
    if (hit(sameCommand)) {
      return t.prompt.stallCommand(sameCommand);
    }
    if (hit(this.errors)) {
      return t.prompt.stallErrors(this.errors);
    }
    return undefined;
  }
}
