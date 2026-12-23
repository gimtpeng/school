import type { AudioMode } from '../types/game';

/**
 * Zero-asset procedural Web Audio API sound synthesizer.
 * Works 100% offline in PWA and supports '교실 무음 / 저볼륨' mode!
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private mode: AudioMode = 'normal';
  private lastWhistleAt = 0;

  setMode(mode: AudioMode): void {
    this.mode = mode;
  }

  getMode(): AudioMode {
    return this.mode;
  }

  cycleMode(): AudioMode {
    const order: AudioMode[] = ['normal', 'low', 'classroom_silent'];
    const next = order[(order.indexOf(this.mode) + 1) % order.length];
    this.mode = next;
    return next;
  }

  private getVolume(): number {
    if (this.mode === 'classroom_silent') return 0;
    if (this.mode === 'low') return 0.22;
    return 0.78;
  }

  private ensureContext(): AudioContext | null {
    if (this.getVolume() <= 0) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playKick(power = 0.6): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const vol = this.getVolume() * (0.5 + power * 0.6);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = power > 0.65 ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(175 + power * 85, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.14);

    gain.gain.setValueAtTime(vol * 0.72, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);

    // Extra deep cannon sub-boom on power shots!
    if (power > 0.6) {
      const sub = ctx.createOscillator();
      const sGain = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(98, now);
      sub.frequency.exponentialRampToValueAtTime(28, now + 0.22);
      sGain.gain.setValueAtTime(vol * 0.65, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      sub.connect(sGain);
      sGain.connect(ctx.destination);
      sub.start(now);
      sub.stop(now + 0.25);
    }
  }

  playWhistle(style: 'short' | 'long' | 'double' | 'fulltime' = 'short'): void {
    const nowMs = performance.now();
    if (nowMs - this.lastWhistleAt < 280) return;
    this.lastWhistleAt = nowMs;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const vol = this.getVolume() * 0.32;

    const blow = (startOffset: number, dur: number, freq = 2680) => {
      const t0 = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);

      // Authentic referee pea-whistle warble
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(36, t0);
      lfoGain.gain.setValueAtTime(95, t0);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(vol, t0 + 0.02);
      gain.gain.setValueAtTime(vol, t0 + Math.max(0.03, dur - 0.03));
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      lfo.start(t0);
      osc.stop(t0 + dur + 0.01);
      lfo.stop(t0 + dur + 0.01);
    };

    if (style === 'short') blow(0, 0.22);
    else if (style === 'long') blow(0, 0.55);
    else if (style === 'double') {
      blow(0, 0.18);
      blow(0.26, 0.32);
    } else {
      blow(0, 0.18);
      blow(0.26, 0.18);
      blow(0.54, 0.62, 2760);
    }
  }

  playWoodwork(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const vol = this.getVolume() * 0.55;
    const now = ctx.currentTime;

    // Metallic crossbar/post clang!
    for (const freq of [390, 625, 980]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.92, now + 0.38);

      gain.gain.setValueAtTime(vol * 0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.4);
    }
  }

  playSave(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const vol = this.getVolume() * 0.45;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.16);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  playGoalCheer(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const vol = this.getVolume() * 0.42;
    const now = ctx.currentTime;

    // Uplifting stadium brass chord + filtered noise roar
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.055;
      osc.frequency.setValueAtTime(n, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(vol * 0.35, t0 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.85);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.9);
    });

    // Filtered crowd noise swell
    const bufferSize = Math.floor(ctx.sampleRate * 1.1);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.5;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(750, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.linearRampToValueAtTime(vol * 0.55, now + 0.18);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(ctx.destination);
    noise.start(now);
  }

  playCard(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const vol = this.getVolume() * 0.35;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.setValueAtTime(330, now + 0.12);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  }
}

