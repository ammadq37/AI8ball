import test from 'node:test';
import assert from 'node:assert/strict';

import { CLOTHS, CUES, STARTING_CHIPS, getCueById } from '../src/data/catalog.js';
import { getAimMetricsForCue, getMaxSpeedForCue, getMaxSpinRadius } from '../src/physics/engine.js';
import { ProfileStore, decodeProfileBackup, encodeProfileBackup, sanitizeProfile } from '../src/game/store.js';

test('cheatAddChips and cheatSetChips update balance accurately and clamp invalid values', () => {
  const s = new ProfileStore();
  const initial = s.getChips();

  const addRes = s.cheatAddChips(1500);
  assert.equal(addRes.ok, true);
  assert.equal(addRes.added, 1500);
  assert.equal(s.getChips(), initial + 1500);

  const badAdd = s.cheatAddChips(-50);
  assert.equal(badAdd.ok, false);
  assert.equal(s.getChips(), initial + 1500);

  const hugeAdd = s.cheatAddChips(999999999);
  assert.equal(hugeAdd.ok, true);
  assert.equal(hugeAdd.added, 1000000);

  const setRes = s.cheatSetChips(777);
  assert.equal(setRes.ok, true);
  assert.equal(s.getChips(), 777);

  const clampNeg = s.cheatSetChips(-100);
  assert.equal(clampNeg.ok, true);
  assert.equal(s.getChips(), 0);
});

test('cheatSetCueStats overrides cue stats without mutating catalog and cheatResetCueStats restores defaults', () => {
  const s = new ProfileStore();
  const baseMaple = getCueById('maple-house');
  const origPower = baseMaple.power;
  const origAim = baseMaple.aim;

  const baseSpeed = getMaxSpeedForCue(s.getEquippedCue());
  const baseAimLen = getAimMetricsForCue(s.getEquippedCue()).objectLineLen;

  const upd = s.cheatSetCueStats('maple-house', { power: 100, aim: 100, spin: 25, control: 30 });
  assert.equal(upd.ok, true);
  assert.equal(s.hasCueOverride('maple-house'), true);

  const equipped = s.getEquippedCue();
  assert.equal(equipped.power, 100);
  assert.equal(equipped.aim, 100);
  assert.equal(equipped.spin, 25);
  assert.equal(equipped.control, 30);

  // Catalog entry must stay untouched
  assert.equal(getCueById('maple-house').power, origPower);
  assert.equal(getCueById('maple-house').aim, origAim);

  // Physics helpers reflect overrides immediately
  assert.ok(getMaxSpeedForCue(equipped) > baseSpeed + 2.5);
  assert.ok(getAimMetricsForCue(equipped).objectLineLen > baseAimLen + 0.4);
  assert.ok(getMaxSpinRadius(equipped) < 0.30, 'Low cheated spin (25) should reduce max spin radius smoothly');

  s.cheatResetCueStats('maple-house');
  assert.equal(s.hasCueOverride('maple-house'), false);
  assert.equal(s.getEquippedCue().power, origPower);
  assert.equal(s.getEquippedCue().aim, origAim);
});

test('cheatUnlockAll unlocks every cue and cloth', () => {
  const s = new ProfileStore();
  assert.equal(s.ownsCue('gilded-sovereign'), false);
  assert.equal(s.ownsCloth('burgundy-royal'), false);

  const res = s.cheatUnlockAll();
  assert.equal(res.ok, true);
  for (const cue of CUES) {
    assert.equal(s.ownsCue(cue.id), true, `Expected cue ${cue.id} to be unlocked`);
  }
  for (const cloth of CLOTHS) {
    assert.equal(s.ownsCloth(cloth.id), true, `Expected cloth ${cloth.id} to be unlocked`);
  }
});

test('applyCheatCode handles RICH, JACKPOT, MAXCUE, UNLOCKALL, RESET (including Chips), and rejects unknown codes', () => {
  const s = new ProfileStore();
  const start = s.getChips();
  assert.equal(start, STARTING_CHIPS);

  const rich = s.applyCheatCode('  rich ');
  assert.equal(rich.ok, true);
  assert.equal(s.getChips(), start + 1000);

  const jackpot = s.applyCheatCode('jackpot');
  assert.equal(jackpot.ok, true);
  assert.equal(s.getChips(), start + 11000);

  const maxCue = s.applyCheatCode('MAXCUE');
  assert.equal(maxCue.ok, true);
  assert.equal(s.getEquippedCue().power, 100);
  assert.equal(s.getEquippedCue().aim, 100);
  assert.equal(s.getEquippedCue().spin, 100);
  assert.equal(s.getEquippedCue().control, 100);

  const unlock = s.applyCheatCode('unlockall');
  assert.equal(unlock.ok, true);
  assert.equal(s.profile.ownedCues.length, CUES.length);
  assert.equal(s.profile.ownedCloths.length, CLOTHS.length);
  assert.equal(s.equipCue('gilded-sovereign').ok, true);
  assert.equal(s.equipCloth('pro-electric-blue').ok, true);

  const reset = s.applyCheatCode('reset');
  assert.equal(reset.ok, true);
  assert.equal(reset.kind, 'reset');
  assert.equal(reset.balance, STARTING_CHIPS);
  assert.equal(s.getChips(), STARTING_CHIPS);
  assert.deepEqual(s.profile.ownedCues, [CUES[0].id]);
  assert.deepEqual(s.profile.ownedCloths, [CLOTHS[0].id]);
  assert.equal(s.profile.equippedCueId, CUES[0].id);
  assert.equal(s.profile.equippedClothId, CLOTHS[0].id);
  assert.equal(s.ownsCue('gilded-sovereign'), false);
  assert.equal(s.ownsCloth('pro-electric-blue'), false);
  assert.equal(s.hasCueOverride('maple-house'), false);
  assert.equal(s.getEquippedCue().power, getCueById('maple-house').power);
  assert.equal(reset.cloth.id, CLOTHS[0].id);

  // Also resets Chips upward from 0 back to STARTING_CHIPS
  s.cheatSetChips(0);
  assert.equal(s.getChips(), 0);
  const resetFromZero = s.applyCheatCode('RESET');
  assert.equal(resetFromZero.ok, true);
  assert.equal(s.getChips(), STARTING_CHIPS);

  const bad = s.applyCheatCode('NOTACODE');
  assert.equal(bad.ok, false);
});

test('sanitizeProfile enforces valid gear, deduplication, and stats invariants', () => {
  const clean = sanitizeProfile({
    chips: -50,
    ownedCues: ['maple-house', 'maple-house', 'not-a-cue', 'rosewood-classic'],
    equippedCueId: 'gilded-sovereign', // not owned
    ownedCloths: ['bad-cloth'],
    equippedClothId: 'artisan-teal',
    cueStatOverrides: { 'maple-house': { power: 150, aim: 10 }, fake: { power: 99 } },
    stats: { played: 3, won: 9, streak: 5, bestStreak: 12, totalChipsEarned: -20 },
    playerName: '   '
  });

  assert.equal(clean.chips, 0);
  assert.deepEqual(clean.ownedCues, ['maple-house', 'rosewood-classic']);
  assert.equal(clean.equippedCueId, 'maple-house');
  assert.deepEqual(clean.ownedCloths, [CLOTHS[0].id]);
  assert.equal(clean.equippedClothId, CLOTHS[0].id);
  assert.deepEqual(clean.cueStatOverrides, { 'maple-house': { power: 100, aim: 20 } });
  assert.deepEqual(clean.stats, { played: 3, won: 3, streak: 3, bestStreak: 3, totalChipsEarned: 0 });
  assert.equal(clean.playerName, 'Player 1');
});

test('hydrateProfile skips persistenceHandler while subsequent saves persist to it', () => {
  const s = new ProfileStore();
  let saveCalls = 0;
  let lastSaved = null;
  let hydrateCalls = 0;

  s.setPersistenceHandler((p) => {
    saveCalls += 1;
    lastSaved = p;
  });
  s.onHydrate(() => {
    hydrateCalls += 1;
  });

  s.hydrateProfile({ chips: 2222, playerName: 'CloudAce', ownedCues: ['maple-house', 'ivory-crown'], equippedCueId: 'ivory-crown' });
  assert.equal(saveCalls, 0);
  assert.equal(hydrateCalls, 1);
  assert.equal(s.getChips(), 2222);
  assert.equal(s.profile.equippedCueId, 'ivory-crown');

  s.cheatAddChips(300);
  assert.equal(saveCalls, 1);
  assert.equal(lastSaved.chips, 2522);
});

test('encodeProfileBackup and decodeProfileBackup round-trip safely and reject bad input', () => {
  const profile = sanitizeProfile({
    chips: 4321,
    playerName: 'AceBreak',
    ownedCues: ['maple-house', 'rosewood-classic'],
    equippedCueId: 'rosewood-classic',
    ownedCloths: ['tournament-emerald', 'midnight-slate'],
    equippedClothId: 'midnight-slate',
    stats: { played: 10, won: 7, streak: 2, bestStreak: 4, totalChipsEarned: 1900 }
  });

  const code = encodeProfileBackup(profile);
  assert.ok(code.startsWith('AI8P-'));
  const restored = decodeProfileBackup(`  ${code}  `);
  assert.deepEqual(restored, profile);

  assert.throws(() => decodeProfileBackup('INVALID-CODE'), /Invalid backup code/);
  assert.throws(() => decodeProfileBackup('AI8P-!!!'), /Invalid backup code/);
});
