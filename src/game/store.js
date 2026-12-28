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

function defaultProfile() {
  return {
    chips: STARTING_CHIPS,
    ownedCues: [CUES[0].id],
    ownedCloths: [CLOTHS[0].id],
    equippedCueId: CUES[0].id,
    equippedClothId: CLOTHS[0].id,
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

class ProfileStore {
  constructor() {
    this.listeners = new Set();
    this.profile = this.load();
  }

  load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProfile();
      const parsed = JSON.parse(raw);
      const base = defaultProfile();
      return {
        ...base,
        ...parsed,
        ownedCues: Array.isArray(parsed.ownedCues) && parsed.ownedCues.length ? parsed.ownedCues : base.ownedCues,
        ownedCloths: Array.isArray(parsed.ownedCloths) && parsed.ownedCloths.length ? parsed.ownedCloths : base.ownedCloths,
        stats: { ...base.stats, ...(parsed.stats || {}) },
        savedMatches: Array.isArray(parsed.savedMatches) ? parsed.savedMatches : []
      };
    } catch {
      return defaultProfile();
    }
  }

  save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.profile));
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

  getEquippedCue() {
    return getCueById(this.profile.equippedCueId);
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
    return { ok: true, cue };
  }

  equipCue(id) {
    if (!this.ownsCue(id)) return { ok: false, error: 'Purchase this cue first.' };
    this.profile.equippedCueId = id;
    this.save();
    return { ok: true, cue: getCueById(id) };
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
    this.profile.chips += delta;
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
    this.profile.chips += REFILL_AMOUNT;
    this.save();
    return { ok: true, amount: REFILL_AMOUNT };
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
