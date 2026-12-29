/**
 * Procedural Web Audio API sound synthesizer tuned for warm, bass-rich parlor acoustics:
 * - Shared master warmth bus: lowshelf boost (180Hz) -> lowpass (2600Hz) -> soft compressor
 * - Velocity-scaled, stereo-panned heavy phenolic ball knocks (body thump + muted harmonic)
 * - Cue leather tip strike (sub-bass mass thump + warm wood shaft knock)
 * - Deep rubber & hardwood cushion thuds
 * - Multi-tap hollow leather pocket drop & wooden return cascade
 * - Soft, low-register turn-change, equip, chip, win, and foul cues
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterIn = null;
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
        this.buildMasterBus();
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

  buildMasterBus() {
    const ctx = this.ctx;
    const lowShelf = ctx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 180;
    lowShelf.gain.value = 6.5;

    const warmthLp = ctx.createBiquadFilter();
    warmthLp.type = 'lowpass';
    warmthLp.frequency.value = 2600;
    warmthLp.Q.value = 0.65;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.12;

    lowShelf.connect(warmthLp);
    warmthLp.connect(comp);
    comp.connect(ctx.destination);
    this.masterIn = lowShelf;
  }

  createNoiseBuffer() {
    if (!this.ctx) return;
    const sampleRate = this.ctx.sampleRate;
    const len = Math.floor(sampleRate * 0.28);
    const buffer = this.ctx.createBuffer(1, len, sampleRate);
    const data = buffer.getChannelData(0);
    // Slightly smoothed noise to reduce harsh top-end hiss
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      prev = prev * 0.55 + white * 0.45;
      data[i] = prev;
    }
    this.noiseBuffer = buffer;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  getMasterOutput() {
    return this.masterIn || this.ctx?.destination || null;
  }

  createPanner(pan = 0) {
    if (!this.ctx) return null;
    const dest = this.getMasterOutput();
    const clamped = Math.max(-0.85, Math.min(0.85, pan));
    if (typeof this.ctx.createStereoPanner === 'function') {
      const p = this.ctx.createStereoPanner();
      p.pan.value = clamped;
      p.connect(dest);
      return p;
    }
    return dest;
  }

  playCueStrike(power = 0.5) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const p = Math.max(0, Math.min(1, power));
    const vol = 0.20 + p * 0.34;
    const out = this.getMasterOutput();

    // 1) Sub/bass cue-mass thump
    const bass = ctx.createOscillator();
    const bassG = ctx.createGain();
    bass.type = 'sine';
    bass.frequency.setValueAtTime(165 + p * 45, now);
    bass.frequency.exponentialRampToValueAtTime(58, now + 0.075);
    bassG.gain.setValueAtTime(vol * 0.9, now);
    bassG.gain.exponentialRampToValueAtTime(0.001, now + 0.088);
    bass.connect(bassG).connect(out);
    bass.start(now);
    bass.stop(now + 0.095);

    // 2) Warm maple/wood shaft knock
    const wood = ctx.createOscillator();
    const woodLp = ctx.createBiquadFilter();
    const woodG = ctx.createGain();
    wood.type = 'sine';
    wood.frequency.setValueAtTime(420 + p * 140, now);
    wood.frequency.exponentialRampToValueAtTime(180, now + 0.045);
    woodLp.type = 'lowpass';
    woodLp.frequency.value = 950;
    woodG.gain.setValueAtTime(vol * 0.55, now);
    woodG.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    wood.connect(woodLp).connect(woodG).connect(out);
    wood.start(now);
    wood.stop(now + 0.06);

    // 3) Muted chalked leather transient
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 750 + p * 280;
      bp.Q.value = 1.4;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.38, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
      noise.connect(bp).connect(ng).connect(out);
      noise.start(now);
      noise.stop(now + 0.032);
    }
  }

  playBallClack(speed, xNorm = 0) {
    const ctx = this.unlock();
    if (!ctx || speed < 0.03) return;
    const nowMs = performance.now();
    if (nowMs - this.lastBallSoundAt < 14) return;
    this.lastBallSoundAt = nowMs;

    const now = ctx.currentTime;
    const intensity = Math.min(1, Math.pow(speed / 6.2, 0.72));
    const vol = Math.max(0.03, intensity * 0.44);
    const out = this.createPanner(xNorm);

    // 1) Heavy 170g phenolic ball / slate body thump
    const body = ctx.createOscillator();
    const bg = ctx.createGain();
    body.type = 'sine';
    body.frequency.setValueAtTime(220 + Math.random() * 22, now);
    body.frequency.exponentialRampToValueAtTime(85, now + 0.036);
    bg.gain.setValueAtTime(vol * 0.65, now);
    bg.gain.exponentialRampToValueAtTime(0.0008, now + 0.044);
    body.connect(bg).connect(out);
    body.start(now);
    body.stop(now + 0.048);

    // 2) Solid mid-register phenolic knock (pure sines — warm, zero metallic ping)
    const f1 = 680 + Math.random() * 90;
    const f2 = 1250 + Math.random() * 140;

    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    o1.type = 'sine';
    o2.type = 'sine';
    o1.frequency.setValueAtTime(f1, now);
    o1.frequency.exponentialRampToValueAtTime(f1 * 0.68, now + 0.026);
    o2.frequency.setValueAtTime(f2, now);
    o2.frequency.exponentialRampToValueAtTime(f2 * 0.62, now + 0.018);

    g1.gain.setValueAtTime(vol * 0.48, now);
    g1.gain.exponentialRampToValueAtTime(0.0008, now + 0.032);
    g2.gain.setValueAtTime(vol * 0.24, now);
    g2.gain.exponentialRampToValueAtTime(0.0008, now + 0.022);

    o1.connect(g1).connect(out);
    o2.connect(g2).connect(out);
    o1.start(now);
    o2.start(now);
    o1.stop(now + 0.036);
    o2.stop(now + 0.026);

    // 3) Tight warm contact crack
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1350;
      bp.Q.value = 1.8;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.28, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.011);
      n.connect(bp).connect(ng).connect(out);
      n.start(now);
      n.stop(now + 0.014);
    }
  }

  playCushionThud(speed, xNorm = 0) {
    const ctx = this.unlock();
    if (!ctx || speed < 0.05) return;
    const now = ctx.currentTime;
    const intensity = Math.min(1, Math.pow(speed / 5.5, 0.8));
    const vol = Math.max(0.04, intensity * 0.48);
    const out = this.createPanner(xNorm);

    // Deep vulcanized rubber & rail sub-bass punch
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(105 + intensity * 35, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.115);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g).connect(out);
    osc.start(now);
    osc.stop(now + 0.14);

    // Warm wood rail thud body
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 240 + intensity * 140;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.46, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      n.connect(lp).connect(ng).connect(out);
      n.start(now);
      n.stop(now + 0.09);
    }
  }

  playPocketDrop(xNorm = 0) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.createPanner(xNorm);

    // 3-tap deep hollow leather pocket & wooden return cascade
    const taps = [
      { offset: 0, fStart: 92, fEnd: 36, gain: 0.38 },
      { offset: 0.085, fStart: 74, fEnd: 34, gain: 0.28 },
      { offset: 0.175, fStart: 64, fEnd: 32, gain: 0.19 }
    ];
    for (const tap of taps) {
      const t = now + tap.offset;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tap.fStart, t);
      osc.frequency.exponentialRampToValueAtTime(tap.fEnd, t + 0.12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(tap.gain, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.145);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + 0.155);
    }

    // Muffled leather cup rustle
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 260;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.18, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      n.connect(lp).connect(ng).connect(out);
      n.start(now);
      n.stop(now + 0.2);
    }
  }

  playTurnChange() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getMasterOutput();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 650;
    lp.connect(out);

    [196, 246.9].forEach((freq, idx) => {
      const t = now + idx * 0.065;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      osc.connect(g).connect(lp);
      osc.start(t);
      osc.stop(t + 0.16);
    });
  }

  playEquipSound() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getMasterOutput();

    // Tactile deep wooden click / thud
    const thud = ctx.createOscillator();
    const tg = ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(260, now);
    thud.frequency.exponentialRampToValueAtTime(115, now + 0.07);
    tg.gain.setValueAtTime(0.18, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    thud.connect(tg).connect(out);
    thud.start(now);
    thud.stop(now + 0.095);

    // Warm soft harmonic confirmation note
    const note = ctx.createOscillator();
    const ng = ctx.createGain();
    note.type = 'sine';
    note.frequency.setValueAtTime(392, now + 0.025);
    ng.gain.setValueAtTime(0.09, now + 0.025);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    note.connect(ng).connect(out);
    note.start(now + 0.025);
    note.stop(now + 0.19);
  }

  playChipChime(high = false) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getMasterOutput();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1100;
    lp.connect(out);

    // Warm bass undertone
    const root = ctx.createOscillator();
    const rg = ctx.createGain();
    root.type = 'sine';
    root.frequency.setValueAtTime(196, now);
    rg.gain.setValueAtTime(0.14, now);
    rg.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    root.connect(rg).connect(lp);
    root.start(now);
    root.stop(now + 0.36);

    const freqs = high ? [392, 494, 587] : [330, 440];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.06;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.10, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      osc.connect(g).connect(lp);
      osc.start(t);
      osc.stop(t + 0.26);
    });
  }

  playWinChord() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getMasterOutput();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1200;
    lp.connect(out);

    const notes = [
      { f: 98, t: 0, g: 0.22, d: 0.85 },
      { f: 196, t: 0.03, g: 0.14, d: 0.78 },
      { f: 246.9, t: 0.09, g: 0.12, d: 0.72 },
      { f: 293.7, t: 0.15, g: 0.12, d: 0.68 },
      { f: 392, t: 0.22, g: 0.11, d: 0.65 }
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      g.gain.setValueAtTime(n.g, now + n.t);
      g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.d);
      osc.connect(g).connect(lp);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.02);
    }
  }

  playFoulTone() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getMasterOutput();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 280;
    lp.connect(out);

    [0, 0.14].forEach((offset) => {
      const t = now + offset;
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      const g = ctx.createGain();
      o1.type = 'sine';
      o2.type = 'triangle';
      o1.frequency.setValueAtTime(130, t);
      o1.frequency.linearRampToValueAtTime(82, t + 0.14);
      o2.frequency.setValueAtTime(195, t);
      o2.frequency.linearRampToValueAtTime(123, t + 0.14);
      g.gain.setValueAtTime(0.16, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      o1.connect(g);
      o2.connect(g);
      g.connect(lp);
      o1.start(t);
      o2.start(t);
      o1.stop(t + 0.17);
      o2.stop(t + 0.17);
    });
  }
}

export const soundEngine = new SoundEngine();
