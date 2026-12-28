/**
 * Procedural Web Audio API sound synthesizer for realistic billiards audio:
 * - Velocity-scaled, stereo-panned phenolic resin ball clacks
 * - Cue leather tip strike (wood shaft resonance + tip transient)
 * - Cushion rubber thud (low-passed punch)
 * - Pocket leather drop & rattle
 * - Subtle Chips chime & purchase clicks
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuffer = null;
    this.lastBallSoundAt = 0;
  }

  unlock() {
    if (this.muted) return null;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        this.createNoiseBuffer();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  createNoiseBuffer() {
    if (!this.ctx) return;
    const sampleRate = this.ctx.sampleRate;
    const len = Math.floor(sampleRate * 0.25);
    const buffer = this.ctx.createBuffer(1, len, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  createPanner(pan = 0) {
    if (!this.ctx) return null;
    const clamped = Math.max(-0.85, Math.min(0.85, pan));
    if (typeof this.ctx.createStereoPanner === 'function') {
      const p = this.ctx.createStereoPanner();
      p.pan.value = clamped;
      p.connect(this.ctx.destination);
      return p;
    }
    return this.ctx.destination;
  }

  playCueStrike(power = 0.5) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const vol = 0.14 + Math.min(1, power) * 0.28;

    // Leather tip snap transient
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1100 + power * 360, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.045);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);

    // Subtle maple shaft hollow knock
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800 + power * 600;
      bp.Q.value = 2.4;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.5, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      noise.connect(bp).connect(ng).connect(ctx.destination);
      noise.start(now);
      noise.stop(now + 0.045);
    }
  }

  playBallClack(speed, xNorm = 0) {
    const ctx = this.unlock();
    if (!ctx || speed < 0.03) return;
    const nowMs = performance.now();
    if (nowMs - this.lastBallSoundAt < 12) return;
    this.lastBallSoundAt = nowMs;

    const now = ctx.currentTime;
    const intensity = Math.min(1, Math.pow(speed / 6.2, 0.72));
    const vol = Math.max(0.02, intensity * 0.42);
    const out = this.createPanner(xNorm);

    // Phenolic resin clack — bright dual-modal harmonic ping
    const f1 = 2350 + Math.random() * 260;
    const f2 = 4120 + Math.random() * 380;

    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const g = ctx.createGain();
    o1.type = 'sine';
    o2.type = 'triangle';
    o1.frequency.setValueAtTime(f1, now);
    o1.frequency.exponentialRampToValueAtTime(f1 * 0.82, now + 0.028);
    o2.frequency.setValueAtTime(f2, now);
    o2.frequency.exponentialRampToValueAtTime(f2 * 0.7, now + 0.02);

    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.036);

    o1.connect(g);
    o2.connect(g);
    g.connect(out);
    o1.start(now);
    o2.start(now);
    o1.stop(now + 0.04);
    o2.stop(now + 0.03);

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = 3400;
      hp.Q.value = 1.6;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.48, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
      n.connect(hp).connect(ng).connect(out);
      n.start(now);
      n.stop(now + 0.022);
    }
  }

  playCushionThud(speed, xNorm = 0) {
    const ctx = this.unlock();
    if (!ctx || speed < 0.05) return;
    const now = ctx.currentTime;
    const intensity = Math.min(1, Math.pow(speed / 5.5, 0.8));
    const vol = Math.max(0.03, intensity * 0.34);
    const out = this.createPanner(xNorm);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145 + intensity * 55, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g).connect(out);
    osc.start(now);
    osc.stop(now + 0.12);

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 380 + intensity * 260;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.42, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      n.connect(lp).connect(ng).connect(out);
      n.start(now);
      n.stop(now + 0.075);
    }
  }

  playPocketDrop(xNorm = 0) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.createPanner(xNorm);

    // Double leather/rail rattle thump
    [0, 0.095].forEach((offset, idx) => {
      const t = now + offset;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(idx === 0 ? 115 : 88, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(idx === 0 ? 0.28 : 0.16, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + 0.15);
    });
  }

  playChipChime(high = false) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = high ? [784, 1046.5, 1318.5] : [660, 880];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.19);
    });
  }

  playFoulTone() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.linearRampToValueAtTime(145, now + 0.28);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(lp).connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
  }
}

export const soundEngine = new SoundEngine();
