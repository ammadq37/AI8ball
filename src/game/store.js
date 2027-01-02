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

const CUE_IDS = new Set(CUES.map((c) => c.id));
const CLOTH_IDS = new Set(CLOTHS.map((c) => c.id));
const BACKUP_PREFIX = 'AI8P-';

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

export function defaultProfile() {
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

export function sanitizeProfile(raw) {
  const base = defaultProfile();
  if (!raw || typeof raw !== 'object') return base;

  const ownedCuesSet = new Set();
  if (Array.isArray(raw.ownedCues)) {
    for (const id of raw.ownedCues) {
      if (typeof id === 'string' && CUE_IDS.has(id)) ownedCuesSet.add(id);
    }
  }
  const ownedCues = ownedCuesSet.size > 0 ? Array.from(ownedCuesSet) : base.ownedCues;

  const ownedClothsSet = new Set();
  if (Array.isArray(raw.ownedCloths)) {
    for (const id of raw.ownedCloths) {
      if (typeof id === 'string' && CLOTH_IDS.has(id)) ownedClothsSet.add(id);
    }
  }
  const ownedCloths = ownedClothsSet.size > 0 ? Array.from(ownedClothsSet) : base.ownedCloths;

  const equippedCueId = (typeof raw.equippedCueId === 'string' && ownedCues.includes(raw.equippedCueId))
    ? raw.equippedCueId
    : ownedCues[0];
  const equippedClothId = (typeof raw.equippedClothId === 'string' && ownedCloths.includes(raw.equippedClothId))
    ? raw.equippedClothId
    : ownedCloths[0];

  const playerName = String(raw.playerName ?? base.playerName).trim().slice(0, 20) || base.playerName;

  const rawStats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const played = clampInt(rawStats.played, 0, 1000000, 0);
  const won = clampInt(rawStats.won, 0, played, 0);
  const bestStreak = clampInt(rawStats.bestStreak, 0, won, 0);
  const streak = clampInt(rawStats.streak, 0, bestStreak, 0);
  const totalChipsEarned = clampInt(rawStats.totalChipsEarned, 0, 1000000000, 0);

  return {
    chips: clampInt(raw.chips, 0, MAX_CHIPS_BALANCE, STARTING_CHIPS),
    ownedCues,
    ownedCloths,
    equippedCueId,
    equippedClothId,
    cueStatOverrides: sanitizeCueOverrides(raw.cueStatOverrides),
    muted: Boolean(raw.muted),
    playerName,
    stats: { played, won, streak, bestStreak, totalChipsEarned },
    savedMatches: Array.isArray(raw.savedMatches) ? raw.savedMatches.slice(0, 12) : []
  };
}

export function encodeProfileBackup(profile) {
  const clean = sanitizeProfile(profile);
  const json = JSON.stringify({ v: 1, profile: clean });
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return BACKUP_PREFIX + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeProfileBackup(rawCode) {
  const trimmed = String(rawCode || '').trim();
  if (!trimmed.startsWith(BACKUP_PREFIX)) {
    throw new Error('Invalid backup code.');
  }
  let payload = trimmed.slice(BACKUP_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
  if (!payload || !/^[A-Za-z0-9+/=]+$/.test(payload)) {
    throw new Error('Invalid backup code.');
  }
  while (payload.length % 4) payload += '=';
  try {
    const bin = atob(payload);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || !parsed.profile || typeof parsed.profile !== 'object') {
      throw new Error('Invalid backup code.');
    }
    return sanitizeProfile(parsed.profile);
  } catch {
    throw new Error('Invalid backup code.');
  }
}

export class ProfileStore {
  constructor() {
    this.listeners = new Set();
    this.hydrateListeners = new Set();
    this.persistenceHandler = null;
    this.profile = this.load();
  }

  load() {
    try {
      if (typeof window === 'undefined' || !window.localStorage) {
        return defaultProfile();
      }
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProfile();
      return sanitizeProfile(JSON.parse(raw));
    } catch {
      return defaultProfile();
    }
  }

  getSerializableProfile() {
    return sanitizeProfile(this.profile);
  }

  setPersistenceHandler(fn) {
    this.persistenceHandler = typeof fn === 'function' ? fn : null;
  }

  save() {
    if (this.persistenceHandler) {
      this.persistenceHandler(this.getSerializableProfile());
    } else {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.profile));
        }
      } catch {
        // ignore quota/private mode errors
      }
    }
    this.emit();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onHydrate(fn) {
    this.hydrateListeners.add(fn);
    return () => this.hydrateListeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      fn(this.profile);
    }
  }

  emitHydrate() {
    for (const fn of this.hydrateListeners) {
      fn(this.profile);
    }
  }

  hydrateProfile(raw) {
    this.profile = sanitizeProfile(raw);
    this.emit();
    this.emitHydrate();
  }

  loadGuestProfile() {
    this.persistenceHandler = null;
    this.profile = this.load();
    this.emit();
    this.emitHydrate();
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
      this.profile.cueStatOverrides = {};
      this.profile.chips = STARTING_CHIPS;
      this.profile.ownedCues = [CUES[0].id];
      this.profile.ownedCloths = [CLOTHS[0].id];
      this.profile.equippedCueId = CUES[0].id;
      this.profile.equippedClothId = CLOTHS[0].id;
      this.save();
      return {
        ok: true,
        kind: 'reset',
        cue: this.getEquippedCue(),
        cloth: this.getEquippedCloth(),
        balance: this.profile.chips,
        message: `Code ${code}: Cue stats, Chips, and owned gear reset to defaults (${STARTING_CHIPS.toLocaleString()} Chips).`
      };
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
