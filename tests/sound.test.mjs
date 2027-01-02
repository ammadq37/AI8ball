import test from 'node:test';
import assert from 'node:assert/strict';

import {
  generateCueStrikeSamples,
  generateCushionThudSamples,
  generateJawKnockSamples,
  generatePhenolicClackSamples,
  generatePocketCupSamples,
  generateRollNoiseSamples,
  generateRoomIRSamples,
  soundEngine
} from '../src/audio/soundEngine.js';

const SR = 44100;

function stats(arr) {
  let maxAbs = 0;
  let zeroCrossings = 0;
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `Sample ${i} is not finite`);
    const a = Math.abs(arr[i]);
    if (a > maxAbs) maxAbs = a;
    if (i > 0 && ((arr[i - 1] < 0 && arr[i] >= 0) || (arr[i - 1] >= 0 && arr[i] < 0))) {
      zeroCrossings++;
    }
  }
  return { maxAbs, zcr: zeroCrossings / arr.length };
}

function tailMaxAbs(arr, tailMs) {
  const n = Math.min(arr.length, Math.floor((SR * tailMs) / 1000));
  let m = 0;
  for (let i = arr.length - n; i < arr.length; i++) {
    m = Math.max(m, Math.abs(arr[i]));
  }
  return m;
}

function rmsDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum / n);
}

test('all physical-modeling transient sample generators produce finite, normalized, cleanly decaying waveforms', () => {
  const builders = [
    ['clack', () => generatePhenolicClackSamples(SR, 0)],
    ['maple strike', () => generateCueStrikeSamples(SR, 0, 'maple')],
    ['carbon strike', () => generateCueStrikeSamples(SR, 0, 'carbon')],
    ['cushion thud', () => generateCushionThudSamples(SR, 0)],
    ['jaw knock', () => generateJawKnockSamples(SR, 0)],
    ['pocket cup', () => generatePocketCupSamples(SR, 0)]
  ];

  for (const [label, fn] of builders) {
    const buf = fn();
    assert.ok(buf instanceof Float32Array && buf.length > 500, `${label} should return non-empty Float32Array`);
    const s = stats(buf);
    assert.ok(s.maxAbs > 0.1 && s.maxAbs <= 1.0, `${label} peak out of range: ${s.maxAbs}`);
    const tail = tailMaxAbs(buf, 2);
    assert.ok(tail < 0.05, `${label} tail (last 2ms) should decay near zero, got ${tail}`);
  }
});

test('phenolic ball clack is crisper (higher ZCR) than deep cushion thud, and variants are distinct', () => {
  const clack0 = generatePhenolicClackSamples(SR, 0);
  const clack1 = generatePhenolicClackSamples(SR, 1);
  const cushion0 = generateCushionThudSamples(SR, 0);
  const cushion1 = generateCushionThudSamples(SR, 1);

  const clackStats = stats(clack0);
  const cushionStats = stats(cushion0);
  const mean = clack0.reduce((acc, v) => acc + v, 0) / clack0.length;

  assert.ok(clackStats.zcr > 0.12, `Expected clinky ball ZCR > 0.12, got ${clackStats.zcr.toFixed(4)}`);
  assert.ok(
    clackStats.zcr > cushionStats.zcr * 5.0,
    `Expected phenolic clack ZCR (${clackStats.zcr.toFixed(4)}) > 5x cushion ZCR (${cushionStats.zcr.toFixed(4)})`
  );
  assert.ok(Math.abs(mean) < 0.01, `Expected near-zero DC offset on clack, got ${mean.toFixed(5)}`);
  assert.ok(tailMaxAbs(clack0, 2) < 0.03, `Expected clean clack tail (< 0.03), got ${tailMaxAbs(clack0, 2).toFixed(4)}`);
  assert.ok(rmsDiff(clack0, clack1) > 0.05, 'Round-robin clack variants should differ');
  assert.ok(rmsDiff(cushion0, cushion1) > 0.02, 'Round-robin cushion variants should differ');
});

test('parlor room IR and looping roll noise buffer are valid and smoothly decaying / bounded', () => {
  const ir = generateRoomIRSamples(SR);
  assert.ok(ir.left instanceof Float32Array && ir.right instanceof Float32Array);
  assert.equal(ir.left.length, ir.right.length);
  assert.ok(stats(ir.left).maxAbs > 0.1 && stats(ir.left).maxAbs <= 1.0);
  assert.ok(stats(ir.right).maxAbs > 0.1 && stats(ir.right).maxAbs <= 1.0);
  assert.ok(tailMaxAbs(ir.left, 5) < 0.02, 'Room IR left tail should decay below 0.02');
  assert.ok(tailMaxAbs(ir.right, 5) < 0.02, 'Room IR right tail should decay below 0.02');
  assert.ok(rmsDiff(ir.left, ir.right) > 0.01, 'Room IR L/R should be decorrelated');

  const roll = generateRollNoiseSamples(SR);
  assert.ok(roll.length >= SR);
  const rStats = stats(roll);
  assert.ok(rStats.maxAbs > 0.1 && rStats.maxAbs <= 1.0);
});

test('soundEngine methods safely no-op in Node without DOM or Web Audio', () => {
  assert.doesNotThrow(() => {
    soundEngine.unlock();
    soundEngine.setMuted(false);
    soundEngine.playCueStrike(0.8, 0.3, 'maple');
    soundEngine.playCueStrike(0.6, 0.1, 'carbon');
    soundEngine.playBallClack(3.2, 0.2);
    soundEngine.playBreakScatter(5.4, 0.45);
    soundEngine.playCushionThud(2.5, -0.3, false);
    soundEngine.playCushionThud(2.5, -0.3, true);
    soundEngine.playPocketDrop(0.5, 1.8, 0);
    soundEngine.playPocketDrop(0.5, 1.8, 2);
    soundEngine.updateRollSound(5.0);
    soundEngine.updateRollSound(0);
    soundEngine.playTurnChange();
    soundEngine.playEquipSound();
    soundEngine.playChipChime(true);
    soundEngine.playWinChord();
    soundEngine.playFoulTone();
    soundEngine.setMuted(true);
  });
});
