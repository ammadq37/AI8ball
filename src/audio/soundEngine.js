/**
 * Physical-modeling Web Audio API billiards acoustics engine (Aramith / 8 Ball Pool style):
 * - Pure deterministic sample-bank builders (testable in Node without DOM)
 * - Fixed-pitch phenolic ball modal synthesis (zero artificial frequency sweeps)
 * - Velocity-scaled round-robin banks: phenolic clacks, maple/carbon cue strikes,
 *   K-66 rubber cushions, tighter pocket jaws, and hollow leather pocket cups
 * - Explosive multi-ball break scatter cascade + subtle ball-on-ball tray clack
 * - Continuous velocity-driven felt rolling bed
 * - Wood-paneled parlor early-reflection ConvolverNode bus + soft dynamics control
 * - Tasteful parlor UI cues (ceramic chip clinks, wooden equip tap, marimba turn cue)
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeOnePoleLP(cutoffHz, sampleRate) {
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * Math.max(20, cutoffHz));
  const alpha = dt / (rc + dt);
  let y = 0;
  return (x) => {
    y += alpha * (x - y);
    return y;
  };
}

function applyTailFade(data, fadeSamples) {
  const n = data.length;
  const f = Math.min(n, Math.max(1, fadeSamples));
  for (let i = 0; i < f; i++) {
    const frac = i / f;
    data[n - f + i] *= Math.cos(frac * Math.PI * 0.5);
  }
}

function softNormalize(data, targetPeak = 0.94, drive = 1.25) {
  let maxAbs = 0;
  for (let i = 0; i < data.length; i++) {
    const v = Math.tanh(data[i] * drive);
    data[i] = v;
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    const scale = targetPeak / maxAbs;
    for (let i = 0; i < data.length; i++) {
      data[i] *= scale;
    }
  }
  return data;
}

function normalizeLinear(data, targetPeak = 0.94) {
  let maxAbs = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    const scale = targetPeak / maxAbs;
    for (let i = 0; i < data.length; i++) {
      data[i] *= scale;
    }
  }
  return data;
}

/**
 * Generates a crisp, clinky 48ms Aramith phenolic/ceramic ball-ball collision impulse:
 * zero-mean bipolar Hertzian dipole click + glassy spherical clink modes (2.7–9.4 kHz).
 */
export function generatePhenolicClackSamples(sampleRate = 44100, variant = 0) {
  const len = Math.max(128, Math.floor(sampleRate * 0.048));
  const data = new Float32Array(len);
  const rng = mulberry32(104729 + variant * 7919);
  const detune = 0.965 + ((variant % 4) * 0.025) + (rng() - 0.5) * 0.014;

  // Clean fixed-pitch ceramic/phenolic spherical clink modes (zero pitch sweep)
  const clinkModes = [
    { f: 1680 * detune, tau: 0.0042, amp: 0.18, ph: rng() * 0.25 },
    { f: 2740 * detune * (0.985 + rng() * 0.03), tau: 0.0085, amp: 0.48, ph: rng() * 0.3 },
    { f: 3920 * detune * (0.985 + rng() * 0.03), tau: 0.0074, amp: 0.65, ph: rng() * 0.3 },
    { f: 5380 * detune * (0.98 + rng() * 0.04), tau: 0.0058, amp: 0.54, ph: rng() * 0.35 },
    { f: 7180 * detune * (0.98 + rng() * 0.04), tau: 0.0040, amp: 0.36, ph: rng() * 0.35 },
    { f: 9350 * detune * (0.98 + rng() * 0.04), tau: 0.0024, amp: 0.20, ph: rng() * 0.35 }
  ];

  let prevNoise = 0;
  const dipoleDur = 0.00024;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    let s = 0;

    // Zero-mean bipolar Hertzian acoustic dipole wavelet (sharp contact click, zero DC pop)
    if (t < dipoleDur) {
      const u = t / dipoleDur;
      s += Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) * 0.80;
    }

    for (const m of clinkModes) {
      s += m.amp * Math.exp(-t / m.tau) * Math.sin(2 * Math.PI * m.f * t + m.ph);
    }

    // Tight high-passed contact micro-transient
    if (t < 0.009) {
      const white = rng() * 2 - 1;
      const hp = white - 0.85 * prevNoise;
      prevNoise = white;
      s += hp * 0.18 * Math.exp(-t / 0.0020);
    }

    data[i] = s;
  }

  normalizeLinear(data, 0.94);
  applyTailFade(data, Math.floor(sampleRate * 0.004));
  return data;
}

/**
 * Generates a 65ms cue-tip strike impulse tuned for maple or carbon-fiber shafts.
 */
export function generateCueStrikeSamples(sampleRate = 44100, variant = 0, shaftType = 'maple') {
  const isCarbon = shaftType === 'carbon';
  const len = Math.max(128, Math.floor(sampleRate * 0.065));
  const data = new Float32Array(len);
  const rng = mulberry32((isCarbon ? 319993 : 219841) + variant * 6151);
  const detune = 0.97 + ((variant % 3) * 0.025) + (rng() - 0.5) * 0.014;

  const modes = isCarbon
    ? [
        { f: 190 * detune, tau: 0.012, amp: 0.42 },
        { f: 760 * detune, tau: 0.008, amp: 0.44 },
        { f: 1480 * detune, tau: 0.0045, amp: 0.36 },
        { f: 2450 * detune, tau: 0.0024, amp: 0.26 }
      ]
    : [
        { f: 175 * detune, tau: 0.015, amp: 0.48 },
        { f: 560 * detune, tau: 0.010, amp: 0.46 },
        { f: 1040 * detune, tau: 0.006, amp: 0.34 },
        { f: 1860 * detune, tau: 0.003, amp: 0.22 }
      ];

  const lpChalk = makeOnePoleLP(isCarbon ? 3600 : 2800, sampleRate);
  const snapDur = isCarbon ? 0.0009 : 0.0012;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    let s = 0;

    // Leather-tip-on-resin contact snap
    if (t < snapDur) {
      const u = Math.sin((Math.PI * t) / snapDur);
      s += u * 0.72;
    }

    for (const m of modes) {
      s += m.amp * Math.exp(-t / m.tau) * Math.sin(2 * Math.PI * m.f * t);
    }

    // Chalky friction micro-burst
    if (t < 0.02) {
      const chalk = lpChalk(rng() * 2 - 1);
      s += chalk * 0.34 * Math.exp(-t / 0.0038);
    }

    data[i] = s;
  }

  softNormalize(data, 0.94, 1.3);
  applyTailFade(data, Math.floor(sampleRate * 0.005));
  return data;
}

/**
 * Generates a 90ms damped K-66 vulcanized rubber & hardwood rail cushion thud.
 */
export function generateCushionThudSamples(sampleRate = 44100, variant = 0) {
  const len = Math.max(128, Math.floor(sampleRate * 0.090));
  const data = new Float32Array(len);
  const rng = mulberry32(411527 + variant * 4999);
  const detune = 0.95 + ((variant % 3) * 0.032) + (rng() - 0.5) * 0.02;

  const modes = [
    { f: 84 * detune, tau: 0.026, amp: 0.62 },
    { f: 152 * detune, tau: 0.017, amp: 0.42 },
    { f: 265 * detune, tau: 0.010, amp: 0.22 }
  ];
  const lpSlap = makeOnePoleLP(320, sampleRate);

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const attack = t < 0.0035 ? Math.sin((Math.PI * 0.5 * t) / 0.0035) : 1;
    let s = 0;
    for (const m of modes) {
      s += m.amp * Math.exp(-t / m.tau) * Math.sin(2 * Math.PI * m.f * t);
    }
    const slap = lpSlap(rng() * 2 - 1);
    s += slap * 0.48 * Math.exp(-t / 0.014);
    data[i] = s * attack;
  }

  softNormalize(data, 0.92, 1.25);
  applyTailFade(data, Math.floor(sampleRate * 0.008));
  return data;
}

/**
 * Generates a 65ms tighter hardwood/leather pocket jaw facing rattle knock.
 */
export function generateJawKnockSamples(sampleRate = 44100, variant = 0) {
  const len = Math.max(128, Math.floor(sampleRate * 0.065));
  const data = new Float32Array(len);
  const rng = mulberry32(522713 + variant * 5381);
  const detune = 0.95 + ((variant % 3) * 0.036) + (rng() - 0.5) * 0.018;

  const modes = [
    { f: 135 * detune, tau: 0.016, amp: 0.50 },
    { f: 360 * detune, tau: 0.010, amp: 0.40 },
    { f: 740 * detune, tau: 0.006, amp: 0.26 }
  ];
  const lpSlap = makeOnePoleLP(680, sampleRate);

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const attack = t < 0.0018 ? Math.sin((Math.PI * 0.5 * t) / 0.0018) : 1;
    let s = 0;
    for (const m of modes) {
      s += m.amp * Math.exp(-t / m.tau) * Math.sin(2 * Math.PI * m.f * t);
    }
    const slap = lpSlap(rng() * 2 - 1);
    s += slap * 0.42 * Math.exp(-t / 0.009);
    data[i] = s * attack;
  }

  softNormalize(data, 0.92, 1.25);
  applyTailFade(data, Math.floor(sampleRate * 0.006));
  return data;
}

/**
 * Generates a 110ms hollow pocket leather liner / return cup drop resonance.
 */
export function generatePocketCupSamples(sampleRate = 44100, variant = 0) {
  const len = Math.max(128, Math.floor(sampleRate * 0.110));
  const data = new Float32Array(len);
  const rng = mulberry32(633917 + variant * 6763);
  const detune = 0.94 + ((variant % 3) * 0.04) + (rng() - 0.5) * 0.02;

  const modes = [
    { f: 132 * detune, tau: 0.028, amp: 0.52 },
    { f: 285 * detune, tau: 0.019, amp: 0.36 },
    { f: 520 * detune, tau: 0.011, amp: 0.20 }
  ];
  const lpLeather = makeOnePoleLP(380, sampleRate);

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const attack = t < 0.0028 ? Math.sin((Math.PI * 0.5 * t) / 0.0028) : 1;
    let s = 0;
    for (const m of modes) {
      s += m.amp * Math.exp(-t / m.tau) * Math.sin(2 * Math.PI * m.f * t);
    }
    const leather = lpLeather(rng() * 2 - 1);
    s += leather * 0.52 * Math.exp(-t / 0.020);
    data[i] = s * attack;
  }

  softNormalize(data, 0.92, 1.2);
  applyTailFade(data, Math.floor(sampleRate * 0.010));
  return data;
}

/**
 * Generates a stereo 220ms wood-paneled parlor room impulse response
 * with decorrelated early reflections and a warm decaying tail (< -50 dB).
 */
export function generateRoomIRSamples(sampleRate = 44100) {
  const len = Math.max(256, Math.floor(sampleRate * 0.220));
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  const rngL = mulberry32(744101);
  const rngR = mulberry32(855209);
  const lpL = makeOnePoleLP(2600, sampleRate);
  const lpR = makeOnePoleLP(2450, sampleRate);

  const tapsL = [
    [0.0042, 0.42], [0.0098, 0.31], [0.0165, 0.24], [0.0242, 0.18], [0.0348, 0.12], [0.0442, 0.08]
  ];
  const tapsR = [
    [0.0056, 0.40], [0.0114, 0.29], [0.0189, 0.22], [0.0271, 0.17], [0.0385, 0.11], [0.0465, 0.08]
  ];

  for (const [sec, amp] of tapsL) {
    const idx = Math.min(len - 1, Math.floor(sec * sampleRate));
    left[idx] += amp;
  }
  for (const [sec, amp] of tapsR) {
    const idx = Math.min(len - 1, Math.floor(sec * sampleRate));
    right[idx] += amp;
  }

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const env = Math.exp(-t / 0.034); // reaches ~ -56 dB by 220ms
    left[i] = lpL(left[i] + (rngL() * 2 - 1) * 0.22 * env);
    right[i] = lpR(right[i] + (rngR() * 2 - 1) * 0.22 * env);
  }

  let peak = 0;
  for (let i = 0; i < len; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  if (peak > 1e-6) {
    const scale = 0.55 / peak;
    for (let i = 0; i < len; i++) {
      left[i] *= scale;
      right[i] *= scale;
    }
  }
  const fade = Math.floor(sampleRate * 0.015);
  applyTailFade(left, fade);
  applyTailFade(right, fade);
  return { left, right };
}

/**
 * Generates a seamless 2.0s loopable worsted-cloth ball rolling texture.
 */
export function generateRollNoiseSamples(sampleRate = 44100) {
  const len = Math.max(1024, Math.floor(sampleRate * 2.0));
  const rawLen = len + Math.floor(sampleRate * 0.08);
  const raw = new Float32Array(rawLen);
  const rng = mulberry32(966307);
  const lp = makeOnePoleLP(520, sampleRate);
  let brown = 0;

  for (let i = 0; i < rawLen; i++) {
    const white = rng() * 2 - 1;
    brown = brown * 0.94 + white * 0.06;
    raw[i] = lp(brown * 1.4 + white * 0.16);
  }

  const data = new Float32Array(len);
  const xfade = rawLen - len;
  for (let i = 0; i < len; i++) {
    if (i < xfade) {
      const w = i / xfade;
      data[i] = raw[i] * w + raw[len + i] * (1 - w);
    } else {
      data[i] = raw[i];
    }
  }

  softNormalize(data, 0.80, 1.1);
  return data;
}

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.dryBus = null;
    this.reverbSend = null;
    this.masterOut = null;
    this.rollGain = null;
    this.rollSource = null;
    this.muted = false;
    this.banks = null;
    this.rr = { clack: 0, maple: 0, carbon: 0, cushion: 0, jaw: 0, cup: 0 };
    this.lastBallSoundAt = 0;
  }

  unlock() {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        this.buildMasterBus();
        this.buildSampleBanks();
        this.startRollBed();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  toAudioBuffer(samples) {
    const buf = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
    buf.getChannelData(0).set(samples);
    return buf;
  }

  buildMasterBus() {
    const ctx = this.ctx;
    this.dryBus = ctx.createGain();
    this.dryBus.gain.value = 0.92;

    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.15;

    const lowShelf = ctx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 140;
    lowShelf.gain.value = 2.0;

    const highShelf = ctx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.value = 8500;
    highShelf.gain.value = -1.0;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 14;
    comp.ratio.value = 4;
    comp.attack.value = 0.002;
    comp.release.value = 0.09;

    this.dryBus.connect(lowShelf);

    if (typeof ctx.createConvolver === 'function') {
      try {
        const ir = generateRoomIRSamples(ctx.sampleRate);
        const irBuf = ctx.createBuffer(2, ir.left.length, ctx.sampleRate);
        irBuf.getChannelData(0).set(ir.left);
        irBuf.getChannelData(1).set(ir.right);
        const convolver = ctx.createConvolver();
        convolver.buffer = irBuf;
        this.reverbSend.connect(convolver);
        convolver.connect(lowShelf);
      } catch {
        this.reverbSend.connect(lowShelf);
      }
    } else {
      this.reverbSend.connect(lowShelf);
    }

    lowShelf.connect(highShelf);
    highShelf.connect(comp);
    comp.connect(ctx.destination);
    this.masterOut = this.dryBus;
  }

  buildSampleBanks() {
    const sr = this.ctx.sampleRate;
    const chalkLen = Math.floor(sr * 0.04);
    const chalk = new Float32Array(chalkLen);
    const rng = mulberry32(123456);
    for (let i = 0; i < chalkLen; i++) {
      chalk[i] = rng() * 2 - 1;
    }

    this.banks = {
      clacks: [0, 1, 2, 3].map((v) => this.toAudioBuffer(generatePhenolicClackSamples(sr, v))),
      mapleStrikes: [0, 1, 2].map((v) => this.toAudioBuffer(generateCueStrikeSamples(sr, v, 'maple'))),
      carbonStrikes: [0, 1].map((v) => this.toAudioBuffer(generateCueStrikeSamples(sr, v, 'carbon'))),
      cushions: [0, 1, 2].map((v) => this.toAudioBuffer(generateCushionThudSamples(sr, v))),
      jaws: [0, 1, 2].map((v) => this.toAudioBuffer(generateJawKnockSamples(sr, v))),
      cups: [0, 1, 2].map((v) => this.toAudioBuffer(generatePocketCupSamples(sr, v))),
      roll: this.toAudioBuffer(generateRollNoiseSamples(sr)),
      chalk: this.toAudioBuffer(chalk)
    };
  }

  startRollBed() {
    if (!this.ctx || !this.banks?.roll || this.rollSource) return;
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = this.banks.roll;
      src.loop = true;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 260;
      bp.Q.value = 0.7;

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 540;

      const gain = this.ctx.createGain();
      gain.gain.value = 0;

      src.connect(bp);
      bp.connect(lp);
      lp.connect(gain);
      gain.connect(this.dryBus || this.ctx.destination);
      src.start();

      this.rollSource = src;
      this.rollGain = gain;
    } catch {
      this.rollSource = null;
      this.rollGain = null;
    }
  }

  pickNext(bank, key) {
    const idx = this.rr[key] % bank.length;
    this.rr[key] = (idx + 1) % bank.length;
    return bank[idx];
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted && this.rollGain && this.ctx) {
      try {
        this.rollGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
      } catch {
        this.rollGain.gain.value = 0;
      }
    }
  }

  createPanner(pan = 0, sendReverb = true) {
    if (!this.ctx) return null;
    const dry = this.dryBus || this.ctx.destination;
    const clamped = Math.max(-0.85, Math.min(0.85, pan));
    if (typeof this.ctx.createStereoPanner === 'function') {
      const p = this.ctx.createStereoPanner();
      p.pan.value = clamped;
      p.connect(dry);
      if (sendReverb && this.reverbSend) p.connect(this.reverbSend);
      return p;
    }
    return dry;
  }

  playBuffer(buffer, { gain = 0.5, pan = 0, playbackRate = 1, highpassHz = 0, lowpassHz = 0, delaySec = 0, sendReverb = true } = {}) {
    if (!this.ctx || !buffer) return;
    const t = this.ctx.currentTime + Math.max(0, delaySec);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = Math.max(0.5, Math.min(1.6, playbackRate));

    let node = src;
    if (highpassHz > 0) {
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = Math.max(40, Math.min(8000, highpassHz));
      hp.Q.value = 0.7;
      node.connect(hp);
      node = hp;
    }
    if (lowpassHz > 0) {
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.max(80, Math.min(18000, lowpassHz));
      lp.Q.value = 0.7;
      node.connect(lp);
      node = lp;
    }

    const g = this.ctx.createGain();
    g.gain.value = Math.max(0, gain);
    node.connect(g);
    g.connect(this.createPanner(pan, sendReverb));

    src.start(t);
  }

  playCueStrike(power = 0.5, spinMag = 0, shaftType = 'maple') {
    const ctx = this.unlock();
    if (!ctx || !this.banks) return;
    const p = Math.max(0, Math.min(1, power));
    const isCarbon = shaftType === 'carbon';
    const bank = isCarbon ? this.banks.carbonStrikes : this.banks.mapleStrikes;
    const buf = this.pickNext(bank, isCarbon ? 'carbon' : 'maple');

    this.playBuffer(buf, {
      gain: 0.22 + p * 0.52,
      pan: 0,
      playbackRate: 0.96 + p * 0.08 + (Math.random() - 0.5) * 0.03,
      lowpassHz: 1050 + p * 3800,
      sendReverb: true
    });

    // Subtle chalked-leather friction tick when applying significant English/draw/follow
    if (spinMag > 0.15 && this.banks.chalk) {
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.banks.chalk;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2200;
      bp.Q.value = 1.6;
      const g = ctx.createGain();
      const sVol = Math.min(1, spinMag / 0.62) * (0.08 + p * 0.12);
      g.gain.setValueAtTime(sVol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.009);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.createPanner(0, false));
      src.start(now);
      src.stop(now + 0.012);
    }
  }

  playBallClack(speed, xNorm = 0, delaySec = 0) {
    const ctx = this.unlock();
    if (!ctx || !this.banks || speed < 0.03) return;
    if (delaySec <= 0) {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowMs - this.lastBallSoundAt < 6) return;
      this.lastBallSoundAt = nowMs;
    }

    const intensity = Math.min(1, Math.pow(speed / 5.8, 0.72));
    const buf = this.pickNext(this.banks.clacks, 'clack');
    this.playBuffer(buf, {
      gain: 0.08 + intensity * 0.64,
      pan: xNorm,
      playbackRate: 0.97 + Math.random() * 0.08 + intensity * 0.03,
      highpassHz: 750,
      lowpassHz: 4200 + intensity * 9000,
      delaySec,
      sendReverb: true
    });
  }

  /**
   * Explosive 8 Ball Pool-style rack scatter played on first cue-to-rack impact during the break.
   */
  playBreakScatter(speed = 5.5, xNorm = 0.45) {
    const ctx = this.unlock();
    if (!ctx || !this.banks) return;
    const baseSpeed = Math.max(2.0, speed);
    // Strong lead phenolic crack at 0 ms
    this.playBallClack(baseSpeed * 1.08, xNorm, 0);

    // 6 organically staggered secondary rack impacts panning across the triangle
    const scatter = [
      { delay: 0.007, scale: 0.86, panOff: -0.14 },
      { delay: 0.015, scale: 0.78, panOff: 0.16 },
      { delay: 0.024, scale: 0.66, panOff: -0.22 },
      { delay: 0.036, scale: 0.56, panOff: 0.24 },
      { delay: 0.051, scale: 0.44, panOff: -0.10 },
      { delay: 0.069, scale: 0.34, panOff: 0.12 }
    ];
    for (const s of scatter) {
      this.playBallClack(baseSpeed * s.scale, xNorm + s.panOff, s.delay);
    }
  }

  playCushionThud(speed, xNorm = 0, isJaw = false) {
    const ctx = this.unlock();
    if (!ctx || !this.banks || speed < 0.05) return;
    const intensity = Math.min(1, Math.pow(speed / 5.2, 0.78));
    const buf = isJaw
      ? this.pickNext(this.banks.jaws, 'jaw')
      : this.pickNext(this.banks.cushions, 'cushion');

    this.playBuffer(buf, {
      gain: isJaw ? (0.08 + intensity * 0.46) : (0.08 + intensity * 0.52),
      pan: xNorm,
      playbackRate: 0.94 + Math.random() * 0.12,
      lowpassHz: isJaw ? (420 + intensity * 1200) : (220 + intensity * 650),
      sendReverb: true
    });
  }

  playPocketDrop(xNorm = 0, speed = 1.5, alreadyPocketedCount = 0) {
    const ctx = this.unlock();
    if (!ctx || !this.banks) return;
    const intensity = Math.min(1, Math.max(0.25, speed / 3.2));

    // Stage 1: soft leather pocket lip catch
    this.playBuffer(this.pickNext(this.banks.jaws, 'jaw'), {
      gain: 0.14 + intensity * 0.12,
      pan: xNorm,
      playbackRate: 0.88 + Math.random() * 0.08,
      lowpassHz: 520,
      delaySec: 0,
      sendReverb: true
    });

    // Stage 2: hollow leather cup drop
    this.playBuffer(this.pickNext(this.banks.cups, 'cup'), {
      gain: 0.30 + intensity * 0.22,
      pan: xNorm,
      playbackRate: 0.96 + Math.random() * 0.08,
      lowpassHz: 1400,
      delaySec: 0.048,
      sendReverb: true
    });

    // Stage 3: return track settle + muted phenolic tray clack if another ball is already down
    this.playBuffer(this.pickNext(this.banks.cups, 'cup'), {
      gain: 0.20,
      pan: xNorm * 0.8,
      playbackRate: 0.86,
      lowpassHz: 900,
      delaySec: 0.132,
      sendReverb: true
    });
    this.playBuffer(this.pickNext(this.banks.cups, 'cup'), {
      gain: 0.11,
      pan: xNorm * 0.65,
      playbackRate: 0.78,
      lowpassHz: 680,
      delaySec: 0.198,
      sendReverb: true
    });

    if (alreadyPocketedCount > 0) {
      this.playBallClack(0.95, xNorm * 0.7, 0.138);
    }
  }

  updateRollSound(totalSpeed = 0) {
    if (!this.rollGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    const target = (this.muted || totalSpeed < 0.05)
      ? 0
      : Math.min(0.052, (totalSpeed / 14) * 0.052);
    try {
      this.rollGain.gain.setTargetAtTime(target, now, target > 0 ? 0.05 : 0.08);
    } catch {
      this.rollGain.gain.value = target;
    }
  }

  playTurnChange() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dest = this.createPanner(0, true);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1100;
    lp.connect(dest);

    [293.7, 392.0].forEach((freq, idx) => {
      const t = now + idx * 0.07;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.095, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.18);
      osc.connect(g);
      g.connect(lp);
      osc.start(t);
      osc.stop(t + 0.2);
    });
  }

  playEquipSound() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (this.banks?.mapleStrikes) {
      this.playBuffer(this.pickNext(this.banks.mapleStrikes, 'maple'), {
        gain: 0.24,
        pan: 0,
        playbackRate: 1.18,
        lowpassHz: 1850,
        sendReverb: false
      });
    }
    const note = ctx.createOscillator();
    const g = ctx.createGain();
    note.type = 'sine';
    note.frequency.setValueAtTime(392, now + 0.028);
    g.gain.setValueAtTime(0.085, now + 0.028);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.19);
    note.connect(g);
    g.connect(this.createPanner(0, true));
    note.start(now + 0.028);
    note.stop(now + 0.21);
  }

  playChipChime(high = false) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dest = this.createPanner(0, true);
    const offsets = high ? [0, 0.048, 0.098] : [0, 0.056];

    offsets.forEach((off, idx) => {
      const t = now + off;
      const shift = 1 + idx * 0.055;
      // Crisp short ceramic poker-chip click partials
      [
        { f: 420 * shift, d: 0.026, vol: 0.09 },
        { f: 1880 * shift, d: 0.017, vol: 0.08 },
        { f: 2760 * shift, d: 0.013, vol: 0.055 }
      ].forEach((part) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(part.f, t);
        g.gain.setValueAtTime(part.vol, t);
        g.gain.exponentialRampToValueAtTime(0.0008, t + part.d);
        osc.connect(g);
        g.connect(dest);
        osc.start(t);
        osc.stop(t + part.d + 0.005);
      });
    });
  }

  playWinChord() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dest = this.createPanner(0, true);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1450;
    lp.connect(dest);

    const notes = [
      { f: 98.0, t: 0.0, g: 0.19, d: 0.92 },
      { f: 196.0, t: 0.03, g: 0.13, d: 0.84 },
      { f: 246.9, t: 0.09, g: 0.11, d: 0.78 },
      { f: 293.7, t: 0.15, g: 0.11, d: 0.74 },
      { f: 392.0, t: 0.22, g: 0.10, d: 0.70 }
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      g.gain.setValueAtTime(n.g, now + n.t);
      g.gain.exponentialRampToValueAtTime(0.0008, now + n.t + n.d);
      osc.connect(g);
      g.connect(lp);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.02);
    }
  }

  playFoulTone() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dest = this.createPanner(0, false);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 360;
    lp.connect(dest);

    [
      { off: 0, f: 155 },
      { off: 0.125, f: 120 }
    ].forEach((hit) => {
      const t = now + hit.off;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(hit.f, t);
      g.gain.setValueAtTime(0.16, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.11);
      osc.connect(g);
      g.connect(lp);
      osc.start(t);
      osc.stop(t + 0.13);
    });
  }
}

export const soundEngine = new SoundEngine();
