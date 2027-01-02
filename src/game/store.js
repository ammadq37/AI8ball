import {
  CLOTHS,
  CUES,
  LOW_BALANCE_THRESHOLD,
  REFILL_AMOUNT,
  STARTING_CHIPS,
  getClothById,
  getCueById
} from '../data/catalog.js';

const STORAGE_KEY = 'ai8ball_profile_v1';
const MAX_CHIPS_BALANCE = 99999999;
const MAX_CHEAT_ADD = 1000000;
const CUE_STAT_KEYS = ['power', 'aim', 'spin', 'control'];

function clampInt(value, min, max, fallback = min) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeCueOverrides(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const clean = {};
  for (const [cueId, patch] of Object.entries(raw)) {
    if (!patch || typeof patch !== 'object') continue;
    const base = CUES.find((c) => c.id === cueId);
    if (!base) continue;
    const entry = {};
    for (const k of CUE_STAT_KEYS) {
      if (patch[k] !== undefined && Number.isFinite(Number(patch[k]))) {
        entry[k] = clampInt(patch[k], 20, 100, base[k]);
      }
    }
    if (Object.keys(entry).length > 0) {
      clean[cueId] = entry;
    }
  }
  return clean;
}

function defaultProfile() {
  return {
    chips: STARTING_CHIPS,
    ownedCues: [CUES[0].id],
    ownedCloths: [CLOTHS[0].id],
    equippedCueId: CUES[0].id,
    equippedClothId: CLOTHS[0].id,
    cueStatOverrides: {},
    muted: false,
    playerName: 'Player 1',
    stats: {
      played: 0,
      won: 0,
      streak: 0,
      bestStreak: 0,
      totalChipsEarned: 0
    },
    savedMatches: []
  };
}

export class ProfileStore {
  constructor() {
    this.listeners = new Set();
    this.profile = this.load();
  }

  load() {
    try {
      if (typeof window === 'undefined' || !window.localStorage) {
        return defaultProfile();
      }
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProfile();
      const parsed = JSON.parse(raw);
      const base = defaultProfile();
      return {
        ...base,
        ...parsed,
        ownedCues: Array.isArray(parsed.ownedCues) && parsed.ownedCues.length ? parsed.ownedCues : base.ownedCues,
        ownedCloths: Array.isArray(parsed.ownedCloths) && parsed.ownedCloths.length ? parsed.ownedCloths : base.ownedCloths,
        cueStatOverrides: sanitizeCueOverrides(parsed.cueStatOverrides),
        stats: { ...base.stats, ...(parsed.stats || {}) },
        savedMatches: Array.isArray(parsed.savedMatches) ? parsed.savedMatches : []
      };
    } catch {
      return defaultProfile();
    }
  }

  save() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.profile));
      }
    } catch {
      // ignore quota/private mode errors
    }
    this.emit();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      fn(this.profile);
    }
  }

  getChips() {
    return this.profile.chips;
  }

  getCueWithOverrides(id) {
    const base = getCueById(id);
    const override = this.profile.cueStatOverrides?.[base.id];
    if (!override) return { ...base };
    return { ...base, ...override };
  }

  hasCueOverride(id) {
    const override = this.profile.cueStatOverrides?.[id];
    return Boolean(override && Object.keys(override).length > 0);
  }

  getEquippedCue() {
    return this.getCueWithOverrides(this.profile.equippedCueId);
  }

  getEquippedCloth() {
    return getClothById(this.profile.equippedClothId);
  }

  ownsCue(id) {
    return this.profile.ownedCues.includes(id);
  }

  ownsCloth(id) {
    return this.profile.ownedCloths.includes(id);
  }

  buyCue(id) {
    const cue = getCueById(id);
    if (!cue || cue.id !== id) return { ok: false, error: 'Cue not found.' };
    if (this.ownsCue(id)) return { ok: false, error: 'Already owned.' };
    if (this.profile.chips < cue.price) {
      return { ok: false, error: `Need ${cue.price - this.profile.chips} more Chips.` };
    }
    this.profile.chips -= cue.price;
    this.profile.ownedCues.push(id);
    this.profile.equippedCueId = id;
    this.save();
    return { ok: true, cue: this.getCueWithOverrides(id) };
  }

  equipCue(id) {
    if (!this.ownsCue(id)) return { ok: false, error: 'Purchase this cue first.' };
    this.profile.equippedCueId = id;
    this.save();
    return { ok: true, cue: this.getCueWithOverrides(id) };
  }

  buyCloth(id) {
    const cloth = getClothById(id);
    if (!cloth || cloth.id !== id) return { ok: false, error: 'Cloth not found.' };
    if (this.ownsCloth(id)) return { ok: false, error: 'Already owned.' };
    if (this.profile.chips < cloth.price) {
      return { ok: false, error: `Need ${cloth.price - this.profile.chips} more Chips.` };
    }
    this.profile.chips -= cloth.price;
    this.profile.ownedCloths.push(id);
    this.profile.equippedClothId = id;
    this.save();
    return { ok: true, cloth };
  }

  equipCloth(id) {
    if (!this.ownsCloth(id)) return { ok: false, error: 'Purchase this cloth first.' };
    this.profile.equippedClothId = id;
    this.save();
    return { ok: true, cloth: getClothById(id) };
  }

  awardChips(amount) {
    const delta = Math.max(0, Math.round(amount));
    if (delta === 0) return;
    this.profile.chips = Math.min(MAX_CHIPS_BALANCE, this.profile.chips + delta);
    this.profile.stats.totalChipsEarned += delta;
    this.save();
  }

  deductStake(amount) {
    const stake = Math.max(0, Math.round(amount));
    if (stake === 0) return true;
    if (this.profile.chips < stake) return false;
    this.profile.chips -= stake;
    this.save();
    return true;
  }

  canRefill() {
    return this.profile.chips < LOW_BALANCE_THRESHOLD;
  }

  claimHouseRefill() {
    if (!this.canRefill()) {
      return { ok: false, error: `Refill unlocks below ${LOW_BALANCE_THRESHOLD} Chips.` };
    }
    this.profile.chips = Math.min(MAX_CHIPS_BALANCE, this.profile.chips + REFILL_AMOUNT);
    this.save();
    return { ok: true, amount: REFILL_AMOUNT };
  }

  cheatAddChips(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || Math.round(num) <= 0) {
      return { ok: false, error: 'Enter a positive Chips amount.' };
    }
    const delta = clampInt(num, 1, MAX_CHEAT_ADD, 0);
    const prev = this.profile.chips;
    this.profile.chips = Math.min(MAX_CHIPS_BALANCE, prev + delta);
    const added = this.profile.chips - prev;
    this.save();
    return { ok: true, added, balance: this.profile.chips };
  }

  cheatSetChips(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) {
      return { ok: false, error: 'Enter a valid Chips balance.' };
    }
    this.profile.chips = clampInt(num, 0, MAX_CHIPS_BALANCE, 0);
    this.save();
    return { ok: true, balance: this.profile.chips };
  }

  cheatSetCueStats(cueId, patch = {}) {
    const base = CUES.find((c) => c.id === cueId);
    if (!base) return { ok: false, error: 'Cue not found.' };
    if (!this.profile.cueStatOverrides || typeof this.profile.cueStatOverrides !== 'object') {
      this.profile.cueStatOverrides = {};
    }
    const next = { ...(this.profile.cueStatOverrides[cueId] || {}) };
    let changed = false;
    for (const k of CUE_STAT_KEYS) {
      if (patch[k] !== undefined && Number.isFinite(Number(patch[k]))) {
        next[k] = clampInt(patch[k], 20, 100, base[k]);
        changed = true;
      }
    }
    if (!changed) {
      return { ok: false, error: 'No valid cue stats provided.' };
    }
    this.profile.cueStatOverrides[cueId] = next;
    this.save();
    return { ok: true, cue: this.getCueWithOverrides(cueId) };
  }

  cheatResetCueStats(cueId = null) {
    if (!this.profile.cueStatOverrides) {
      this.profile.cueStatOverrides = {};
    }
    if (cueId === null) {
      this.profile.cueStatOverrides = {};
    } else {
      delete this.profile.cueStatOverrides[cueId];
    }
    this.save();
    return { ok: true };
  }

  cheatUnlockAll() {
    const cues = new Set(this.profile.ownedCues);
    for (const c of CUES) cues.add(c.id);
    const cloths = new Set(this.profile.ownedCloths);
    for (const cl of CLOTHS) cloths.add(cl.id);
    this.profile.ownedCues = Array.from(cues);
    this.profile.ownedCloths = Array.from(cloths);
    this.save();
    return { ok: true };
  }

  applyCheatCode(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) {
      return { ok: false, error: 'Enter a cheat code first.' };
    }
    if (code === 'RICH' || code === 'COINS' || code === 'CHIPS') {
      const res = this.cheatAddChips(1000);
      return { ok: true, kind: 'chips', amount: res.added, message: `Code ${code}: +${res.added.toLocaleString()} Chips added!` };
    }
    if (code === 'JACKPOT' || code === 'MOTHERLODE') {
      const res = this.cheatAddChips(10000);
      return { ok: true, kind: 'chips', amount: res.added, message: `Code ${code}: +${res.added.toLocaleString()} Chips added!` };
    }
    if (code === 'MAXCUE' || code === 'GODMODE') {
      const res = this.cheatSetCueStats(this.profile.equippedCueId, {
        power: 100,
        aim: 100,
        spin: 100,
        control: 100
      });
      return { ok: true, kind: 'cue', cue: res.cue, message: `Code ${code}: ${res.cue.name} maxed to 100!` };
    }
    if (code === 'UNLOCKALL') {
      this.cheatUnlockAll();
      return { ok: true, kind: 'unlock', message: `Code ${code}: All cues & cloths unlocked!` };
    }
    if (code === 'RESET') {
      this.cheatResetCueStats(null);
      return { ok: true, kind: 'cue', cue: this.getEquippedCue(), message: `Code ${code}: All cue stats reset to defaults.` };
    }
    return { ok: false, error: `Unknown code "${code}". Try RICH, JACKPOT, MAXCUE, UNLOCKALL, or RESET.` };
  }

  recordMatchResult(didWin) {
    this.profile.stats.played += 1;
    if (didWin) {
      this.profile.stats.won += 1;
      this.profile.stats.streak += 1;
      this.profile.stats.bestStreak = Math.max(this.profile.stats.bestStreak, this.profile.stats.streak);
    } else {
      this.profile.stats.streak = 0;
    }
    this.save();
  }

  setMuted(muted) {
    this.profile.muted = Boolean(muted);
    this.save();
  }

  setPlayerName(name) {
    const clean = String(name || '').trim().slice(0, 20);
    if (clean) {
      this.profile.playerName = clean;
      this.save();
    }
  }

  saveMatch(match) {
    const idx = this.profile.savedMatches.findIndex((m) => m.id === match.id);
    if (idx >= 0) {
      this.profile.savedMatches[idx] = match;
    } else {
      this.profile.savedMatches.unshift(match);
      this.profile.savedMatches = this.profile.savedMatches.slice(0, 12);
    }
    this.save();
  }

  deleteMatch(id) {
    this.profile.savedMatches = this.profile.savedMatches.filter((m) => m.id !== id);
    this.save();
  }
}

export const store = new ProfileStore();
