/** Short chimes made in the app (no sound files): one when an answer is done, another when the AI waits for the user. */
export type Chime = 'done' | 'ask';

const KEY = 'kodawa.sounds';

export function soundsOn(): boolean {
  return localStorage.getItem(KEY) !== 'off';
}

export function setSoundsOn(on: boolean): void {
  localStorage.setItem(KEY, on ? 'on' : 'off');
}

/** Notes of each chime: frequency in Hz, start and length in seconds. */
export const NOTES: Record<Chime, Array<{ hz: number; at: number; len: number }>> = {
  // Two soft notes going up: finished.
  done: [
    { hz: 659.25, at: 0, len: 0.22 },
    { hz: 987.77, at: 0.11, len: 0.34 },
  ],
  // The same higher note twice: your turn.
  ask: [
    { hz: 880, at: 0, len: 0.16 },
    { hz: 880, at: 0.2, len: 0.26 },
  ],
};

let ctx: AudioContext | null = null;
let lastAt = 0;

/** Plays a chime unless sounds are off; two chimes closer than a second apart play once. */
export function chime(kind: Chime, force = false): void {
  if (!force && !soundsOn()) return;
  const now = Date.now();
  if (!force && now - lastAt < 1000) return;
  lastAt = now;
  try {
    ctx ??= new AudioContext();
    const t0 = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.value = 0.16;
    master.connect(ctx.destination);
    for (const n of NOTES[kind]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = n.hz;
      // A quick rise and a soft fall, so the note has no click.
      gain.gain.setValueAtTime(0, t0 + n.at);
      gain.gain.linearRampToValueAtTime(1, t0 + n.at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + n.at + n.len);
      osc.connect(gain).connect(master);
      osc.start(t0 + n.at);
      osc.stop(t0 + n.at + n.len + 0.02);
    }
  } catch {
    // No audio device: stay silent.
  }
}
