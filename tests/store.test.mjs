import test from 'node:test';
import assert from 'node:assert/strict';

import { CLOTHS, CUES, getCueById } from '../src/data/catalog.js';
import { getAimMetricsForCue, getMaxSpeedForCue, getMaxSpinRadius } from '../src/physics/engine.js';
import { ProfileStore } from '../src/game/store.js';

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

test('applyCheatCode handles RICH, JACKPOT, MAXCUE, UNLOCKALL, RESET, and rejects unknown codes', () => {
  const s = new ProfileStore();
  const start = s.getChips();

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

  const reset = s.applyCheatCode('reset');
  assert.equal(reset.ok, true);
  assert.equal(s.hasCueOverride('maple-house'), false);
  assert.equal(s.getEquippedCue().power, getCueById('maple-house').power);

  const bad = s.applyCheatCode('NOTACODE');
  assert.equal(bad.ok, false);
});
