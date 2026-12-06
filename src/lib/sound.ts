/** Suoni brevi generati con Web Audio: nessun file da caricare. */
export type SoundKind = "done" | "attention";

/** Interruttore delle Impostazioni (aggiornato dallo stato dell'app). */
let enabled = true;
let ctx: AudioContext | null = null;

export function setSoundsEnabled(on: boolean): void {
  enabled = on;
}

/** Note (frequenza in Hz, inizio in secondi) di ogni suono. */
const NOTES: Record<SoundKind, [number, number][]> = {
  // Compito finito: due note ascendenti.
  done: [[660, 0], [880, 0.12]],
  // Hexagon aspetta l'utente: due note uguali, più acute.
  attention: [[988, 0], [988, 0.16]],
};

export function playSound(kind: SoundKind): void {
  if (!enabled) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    const now = ctx.currentTime;
    for (const [freq, at] of NOTES[kind]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + at;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.18, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    }
  } catch {
    // Un suono che non parte non deve fermare il lavoro.
  }
}
