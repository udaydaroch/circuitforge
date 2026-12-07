// Plays a square-wave tone for each buzzer that is currently sounding.
let ctx: AudioContext | null = null;
const voices = new Map<string, { osc: OscillatorNode; gain: GainNode }>();
let muted = false;

export function unlockAudio() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

export function setMuted(m: boolean) {
  muted = m;
  if (m) updateBuzzers(new Map());
}

export function updateBuzzers(active: Map<string, number>) {
  if (!ctx) return;
  for (const [id, v] of voices) {
    if (!active.has(id) || muted) {
      v.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.01);
      v.osc.stop(ctx.currentTime + 0.05);
      voices.delete(id);
    }
  }
  if (muted) return;
  for (const [id, freq] of active) {
    const f = Math.max(20, Math.min(20000, freq));
    const v = voices.get(id);
    if (v) {
      if (Math.abs(v.osc.frequency.value - f) > 0.5) v.osc.frequency.setValueAtTime(f, ctx.currentTime);
      continue;
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = f;
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.04, ctx.currentTime, 0.01);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    voices.set(id, { osc, gain });
  }
}
