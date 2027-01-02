import test from 'node:test';
import assert from 'node:assert/strict';

import { BALL_DIAMETER, DEFAULT_TABLE_GEOMETRY, FIXED_DT, HX, HY } from '../src/physics/constants.js';
import {
  areBallsMoving,
  computeAimPreview,
  createBall,
  getAimMetricsForCue,
  getMaxSpeedForCue,
  integrateBall,
  stepPhysics,
  strikeCueBall
} from '../src/physics/engine.js';
import { CLOTHS, CUES, getClothById, getCueById } from '../src/data/catalog.js';
import { createInitialGameState, createRack, evaluateShot } from '../src/game/rules.js';

function runUntilStopped(balls, cloth, maxSteps = 2400) {
  let steps = 0;
  while (steps < maxSteps) {
    stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
    steps++;
    if (steps > 8 && !areBallsMoving(balls)) break;
  }
  return steps;
}

test('stun shot (zero initial spin) transitions analytically to ~5/7 of initial velocity', () => {
  const cloth = getClothById('tournament-emerald');
  const b = createBall(0, -0.8, 0);
  const v0 = 2.1;
  b.vx = v0;
  b.vy = 0;
  b.wx = 0;
  b.wy = 0;

  // Slip decays at 3.5 * muSlide * g => tRoll = v0 / (3.5 * 0.27 * 9.81) ≈ 0.2265s
  const dt = 0.24;
  integrateBall(b, dt, cloth);
  const expectedRolling = (5 / 7) * v0; // minus tiny rolling drag over extra ~0.0135s
  assert.ok(Math.abs(b.vx - expectedRolling) < 0.05, `Expected ~${expectedRolling.toFixed(3)}, got ${b.vx.toFixed(3)}`);
  assert.ok(Math.abs(b.wy - b.vx / 0.028575) < 0.05, 'Should be in pure rolling after transition');
});

test('straight-on draw shot reverses cue ball velocity (vx < 0)', () => {
  const cloth = getClothById('tournament-emerald');
  const cue = createBall(0, -0.4, 0);
  const obj = createBall(1, -0.4 + 0.35, 0);
  const balls = [cue, obj];

  strikeCueBall(balls, 0, 0.55, 0, -0.45, { power: 82, spin: 85, control: 85 });

  let minCueVx = Infinity;
  let maxObjVx = -Infinity;
  for (let i = 0; i < 240; i++) {
    stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
    minCueVx = Math.min(minCueVx, cue.vx);
    maxObjVx = Math.max(maxObjVx, obj.vx);
  }
  assert.ok(minCueVx < -0.15, `Expected cue ball to draw backwards (vx < -0.15), got minVx=${minCueVx.toFixed(3)}`);
  assert.ok(maxObjVx > 0.5, `Expected object ball to drive forward, got maxObjVx=${maxObjVx.toFixed(3)}`);
});

test('straight-on follow shot drives cue ball forward (vx > 0.3)', () => {
  const cloth = getClothById('tournament-emerald');
  const cue = createBall(0, -0.4, 0);
  const obj = createBall(1, -0.4 + 0.35, 0);
  const balls = [cue, obj];

  strikeCueBall(balls, 0, 0.55, 0, 0.45, { power: 82, spin: 85, control: 85 });

  let postImpactCueVx = 0;
  let contacted = false;
  for (let i = 0; i < 240; i++) {
    const events = stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
    if (events.some((e) => e.type === 'ball')) contacted = true;
    if (contacted && i > 60) {
      postImpactCueVx = Math.max(postImpactCueVx, cue.vx);
    }
  }
  assert.ok(contacted, 'Cue ball should strike object ball');
  assert.ok(postImpactCueVx > 0.3, `Expected follow shot to keep cue ball moving forward > 0.3, got ${postImpactCueVx.toFixed(3)}`);
});

test('running English vs check English off top cushion yields measurably different vx', () => {
  const cloth = getClothById('tournament-emerald');
  const shootWithEnglish = (spinX) => {
    const cue = createBall(0, -0.2, 0.15);
    const balls = [cue];
    // Shoot upward-right (~55 deg) into top cushion (+HY)
    const angle = (55 * Math.PI) / 180;
    strikeCueBall(balls, angle, 0.55, spinX, 0.1, { power: 82, spin: 92, control: 95 });
    for (let i = 0; i < 180; i++) {
      const evs = stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
      if (evs.some((e) => e.type === 'cushion')) {
        // Sample right after cushion rebound
        stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
        return cue.vx;
      }
    }
    throw new Error('Did not hit top cushion');
  };

  const vxRunning = shootWithEnglish(0.5);   // Right English (+wz CCW) kicks +x on top rail
  const vxCenter = shootWithEnglish(0);
  const vxCheck = shootWithEnglish(-0.5);    // Left English (-wz CW) checks -x on top rail
  assert.ok(vxRunning > vxCenter, `Expected running (${vxRunning.toFixed(3)}) > center (${vxCenter.toFixed(3)})`);
  assert.ok(vxCenter > vxCheck, `Expected center (${vxCenter.toFixed(3)}) > check (${vxCheck.toFixed(3)})`);
});

test('spin-induced throw deflects object ball measurably on dead-straight hit', () => {
  const cloth = getClothById('tournament-emerald');
  const shootThrow = (spinX) => {
    const cue = createBall(0, -0.3, 0);
    const obj = createBall(1, -0.3 + 0.18, 0);
    const balls = [cue, obj];
    strikeCueBall(balls, 0, 0.45, spinX, 0, { power: 80, spin: 90, control: 98 });
    for (let i = 0; i < 100; i++) {
      const evs = stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
      if (evs.some((e) => e.type === 'ball')) {
        return obj.vy;
      }
    }
    throw new Error('Did not contact object ball');
  };

  const vyRight = shootThrow(0.45);
  const vyLeft = shootThrow(-0.45);
  assert.ok(vyRight > 0.02, `Right English should throw object ball +y, got ${vyRight.toFixed(4)}`);
  assert.ok(vyLeft < -0.02, `Left English should throw object ball -y, got ${vyLeft.toFixed(4)}`);
});

test('full-power flagship break (~8.4 m/s) on 15-ball rack stays finite, in-bounds, and scatters balls', () => {
  const cloth = getClothById('tournament-emerald');
  const balls = createRack();
  const initialPos = balls.map((b) => ({ x: b.x, y: b.y }));

  strikeCueBall(balls, 0, 1.0, 0, 0.1, { power: 96, spin: 94, control: 95 });
  for (let i = 0; i < 400; i++) {
    stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY, { isBreak: true });
  }

  let movedCount = 0;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.vx) && Number.isFinite(b.vy), `Ball ${b.id} became NaN`);
    assert.ok(b.x >= -HX - 0.15 && b.x <= HX + 0.15, `Ball ${b.id} escaped X: ${b.x}`);
    assert.ok(b.y >= -HY - 0.15 && b.y <= HY + 0.15, `Ball ${b.id} escaped Y: ${b.y}`);
    if (b.state !== 'active' || Math.hypot(b.x - initialPos[i].x, b.y - initialPos[i].y) > BALL_DIAMETER) {
      movedCount++;
    }
  }
  assert.ok(movedCount >= 10, `Expected lively break scatter (>=10 moved balls), got ${movedCount}`);
});

test('distinct cloth designs produce measurably different roll distances', () => {
  const fastCloth = getClothById('pro-electric-blue');
  const plushCloth = getClothById('burgundy-royal');
  assert.ok(CLOTHS.length >= 6);

  const measureRoll = (cloth) => {
    const b = createBall(0, -1.0, 0);
    b.vx = 0.75;
    b.wy = 0.75 / 0.028575;
    runUntilStopped([b], cloth, 2400);
    return b.x - -1.0;
  };

  const dFast = measureRoll(fastCloth);
  const dPlush = measureRoll(plushCloth);
  assert.ok(dFast > dPlush + 0.2, `Expected fast cloth (${dFast.toFixed(3)}m) > plush cloth (${dPlush.toFixed(3)}m)`);
});

test('cushion collisions measurably reduce speed and energy (head-on and 45 deg oblique)', () => {
  const cloth = getClothById('tournament-emerald');

  // 1) Head-on rail hit against right cushion (+HX)
  const headOn = createBall(0, HX - 0.12, 0);
  headOn.vx = 2.5;
  headOn.wy = 2.5 / 0.028575;
  let preSpeedHead = 0;
  let postSpeedHead = 0;
  for (let i = 0; i < 60; i++) {
    const prev = Math.hypot(headOn.vx, headOn.vy);
    const evs = stepPhysics([headOn], FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
    if (evs.some((e) => e.type === 'cushion')) {
      preSpeedHead = prev;
      postSpeedHead = Math.hypot(headOn.vx, headOn.vy);
      break;
    }
  }
  assert.ok(preSpeedHead > 0, 'Expected head-on cushion collision');
  const ratioHead = postSpeedHead / preSpeedHead;
  assert.ok(
    ratioHead >= 0.46 && ratioHead <= 0.64,
    `Expected head-on rail rebound ratio in [0.46, 0.64], got ${ratioHead.toFixed(3)}`
  );

  // 2) 45 deg oblique hit against top cushion (+HY)
  const oblique = createBall(0, -0.3, HY - 0.12);
  const vComp = 2.2 / Math.SQRT2;
  oblique.vx = vComp;
  oblique.vy = vComp;
  oblique.wx = -vComp / 0.028575;
  oblique.wy = vComp / 0.028575;
  let preSpeedObl = 0;
  let postSpeedObl = 0;
  for (let i = 0; i < 80; i++) {
    const prev = Math.hypot(oblique.vx, oblique.vy);
    const evs = stepPhysics([oblique], FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
    if (evs.some((e) => e.type === 'cushion')) {
      preSpeedObl = prev;
      postSpeedObl = Math.hypot(oblique.vx, oblique.vy);
      break;
    }
  }
  assert.ok(preSpeedObl > 0, 'Expected oblique cushion collision');
  assert.ok(
    postSpeedObl < preSpeedObl * 0.82,
    `Expected oblique rail speed loss (<82%), got ${(postSpeedObl / preSpeedObl * 100).toFixed(1)}%`
  );
});

test('ball-ball collision dissipates realistic kinetic energy while conserving linear momentum', () => {
  const cloth = getClothById('tournament-emerald');
  // Place balls virtually touching so rolling drag between steps is negligible
  const a = createBall(0, 0, 0);
  const b = createBall(1, BALL_DIAMETER + 0.002, 0);
  a.vx = 3.0;
  b.vx = 0;

  let prevP = a.vx + b.vx;
  let prevKE = 0.5 * (a.vx * a.vx + a.vy * a.vy + b.vx * b.vx + b.vy * b.vy);
  let hit = false;
  let postP = 0;
  let postKE = 0;
  for (let i = 0; i < 20; i++) {
    const pBefore = a.vx + b.vx;
    const keBefore = 0.5 * (a.vx * a.vx + a.vy * a.vy + b.vx * b.vx + b.vy * b.vy);
    const evs = stepPhysics([a, b], FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
    if (evs.some((e) => e.type === 'ball')) {
      prevP = pBefore;
      prevKE = keBefore;
      postP = a.vx + b.vx;
      postKE = 0.5 * (a.vx * a.vx + a.vy * a.vy + b.vx * b.vx + b.vy * b.vy);
      hit = true;
      break;
    }
  }
  assert.ok(hit, 'Expected ball-ball collision');
  const keRatio = postKE / prevKE;
  assert.ok(keRatio > 0.80 && keRatio < 0.94, `Expected KE ratio in (0.80, 0.94), got ${keRatio.toFixed(4)}`);
  // Note: both balls slide under cloth friction during the tick at muSlide=0.27
  // (up to 2 * muSlide * g * FIXED_DT ≈ 0.0221 m/s drag delta).
  assert.ok(Math.abs(postP - prevP) < 0.025, `Expected linear momentum conserved across tick, delta=${Math.abs(postP - prevP).toFixed(5)}`);
});

test('WPA 8-ball rules: break, open table, group assignment, scratch, no-rail foul, early 8 loss, called 8 win', () => {
  const balls = createRack();
  let state = createInitialGameState(['Alice', 'Bob'], 50);

  // Legal break pocketing solid #1 keeps turn, table remains open
  const breakRes = evaluateShot(state, {
    firstContactId: 1,
    allRailBallIds: [1, 2, 3, 4, 5],
    railAfterContactIds: [1, 2, 3],
    pocketed: [{ ballId: 1, pocketId: 2 }]
  }, balls);
  assert.equal(breakRes.keepTurn, true);
  assert.equal(breakRes.tableOpen, true);
  assert.equal(breakRes.foul, false);

  state = { ...state, ...breakRes, turnIndex: breakRes.nextTurnIndex };

  // Legal solid pocket assigns Solids to Alice
  const assignRes = evaluateShot(state, {
    firstContactId: 2,
    allRailBallIds: [2],
    railAfterContactIds: [2],
    pocketed: [{ ballId: 2, pocketId: 5 }]
  }, balls);
  assert.equal(assignRes.tableOpen, false);
  assert.deepEqual(assignRes.playerGroups, ['solids', 'stripes']);
  assert.equal(assignRes.keepTurn, true);

  state = { ...state, ...assignRes, turnIndex: assignRes.nextTurnIndex };

  // Scratch gives ball in hand to opponent
  const scratchRes = evaluateShot(state, {
    firstContactId: 3,
    allRailBallIds: [3],
    railAfterContactIds: [3],
    pocketed: [{ ballId: 0, pocketId: 0 }]
  }, balls);
  assert.equal(scratchRes.foul, true);
  assert.equal(scratchRes.ballInHand, true);
  assert.equal(scratchRes.nextTurnIndex, 1);

  // No-rail foul after contact
  const noRailRes = evaluateShot(state, {
    firstContactId: 3,
    allRailBallIds: [],
    railAfterContactIds: [],
    pocketed: []
  }, balls);
  assert.equal(noRailRes.foul, true);
  assert.equal(noRailRes.ballInHand, true);

  // Early 8-ball loss while solids remain active
  const earlyEightRes = evaluateShot(state, {
    firstContactId: 3,
    allRailBallIds: [8],
    railAfterContactIds: [8],
    pocketed: [{ ballId: 8, pocketId: 2 }]
  }, balls);
  assert.equal(earlyEightRes.winner, 1);

  // Clear all solids -> called-pocket 8-ball win
  for (const b of balls) {
    if (b.id >= 1 && b.id <= 7) b.state = 'pocketed';
  }
  state = { ...state, calledPocketId: 5 };
  const winEightRes = evaluateShot(state, {
    firstContactId: 8,
    allRailBallIds: [8],
    railAfterContactIds: [8],
    pocketed: [{ ballId: 8, pocketId: 5 }]
  }, balls);
  assert.equal(winEightRes.winner, 0);

  // Wrong pocket on 8-ball loses
  const wrongPocketRes = evaluateShot(state, {
    firstContactId: 8,
    allRailBallIds: [8],
    railAfterContactIds: [8],
    pocketed: [{ ballId: 8, pocketId: 2 }]
  }, balls);
  assert.equal(wrongPocketRes.winner, 1);
});

test('tightened corner and side pockets accept clean shots and clear rail-hugging rolls', () => {
  const cloth = getClothById('tournament-emerald');
  const radius = BALL_DIAMETER * 0.5;

  // 0) Confirm tightened pro-cut drop radii
  const cornerPocket = DEFAULT_TABLE_GEOMETRY.pockets.find((p) => p.id === 2);
  const sidePocket = DEFAULT_TABLE_GEOMETRY.pockets.find((p) => p.id === 1);
  assert.ok(cornerPocket.dropRadius <= 0.046, `Expected corner dropRadius <= 0.046, got ${cornerPocket.dropRadius}`);
  assert.ok(sidePocket.dropRadius <= 0.044, `Expected side dropRadius <= 0.044, got ${sidePocket.dropRadius}`);

  // 1) Clean shot into Top-Right corner pocket (id 2)
  const cBall = createBall(1, HX - 0.35, HY - 0.35);
  const cAngle = Math.atan2(cornerPocket.y - cBall.y, cornerPocket.x - cBall.x);
  cBall.vx = Math.cos(cAngle) * 1.8;
  cBall.vy = Math.sin(cAngle) * 1.8;
  cBall.wx = -cBall.vy / radius;
  cBall.wy = cBall.vx / radius;
  runUntilStopped([cBall], cloth, 600);
  assert.notEqual(cBall.state, 'active', 'Clean corner shot should drop into tightened corner pocket');
  assert.equal(cBall.pocketId, 2);

  // 1b) Off-center corner shot (24mm off) should rattle out off the tighter jaw
  const missBall = createBall(4, HX - 0.35, HY - 0.35);
  const missAngle = Math.atan2(cornerPocket.y + 0.024 - missBall.y, cornerPocket.x - 0.024 - missBall.x);
  missBall.vx = Math.cos(missAngle) * 1.8;
  missBall.vy = Math.sin(missAngle) * 1.8;
  missBall.wx = -missBall.vy / radius;
  missBall.wy = missBall.vx / radius;
  runUntilStopped([missBall], cloth, 600);
  assert.equal(missBall.state, 'active', '24mm off-center corner shot should be rejected by tightened corner jaws');

  // 2) Clean shot into Top-Side pocket (id 1)
  const sBall = createBall(2, 0, HY - 0.35);
  sBall.vx = 0;
  sBall.vy = 1.6;
  sBall.wx = -1.6 / radius;
  runUntilStopped([sBall], cloth, 600);
  assert.notEqual(sBall.state, 'active', 'Clean side shot should drop into tightened side pocket');
  assert.equal(sBall.pocketId, sidePocket.id);

  // 3) Ball rolling straight parallel along the top rail should clear the side pocket mouth
  const railBall = createBall(3, -0.35, HY - radius - 0.002);
  railBall.vx = 1.8;
  railBall.wy = 1.8 / radius;
  for (let i = 0; i < 160; i++) {
    stepPhysics([railBall], FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
  }
  assert.equal(railBall.state, 'active', 'Ball rolling parallel along top rail should glide past side pocket');
  assert.ok(railBall.x > 0.25, `Expected rail ball to clear past side pocket x>0.25, got ${railBall.x.toFixed(3)}`);
});

test('break-only lower resistance produces a legal >=4-rail break without altering post-break physics', () => {
  const cloth = getClothById('tournament-emerald');
  const balls = createRack();
  strikeCueBall(balls, 0, 0.90, 0, 0.05, getCueById('maple-house'));

  const railObjIds = new Set();
  for (let i = 0; i < 4800; i++) {
    const evs = stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY, { isBreak: true });
    for (const e of evs) {
      if (e.type === 'cushion' && e.ballId > 0) railObjIds.add(e.ballId);
    }
    if (i > 10 && !areBallsMoving(balls)) break;
  }

  for (const b of balls) {
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.vx) && Number.isFinite(b.vy), `Ball ${b.id} became NaN`);
    assert.ok(b.x >= -HX - 0.15 && b.x <= HX + 0.15, `Ball ${b.id} escaped X: ${b.x}`);
    assert.ok(b.y >= -HY - 0.15 && b.y <= HY + 0.15, `Ball ${b.id} escaped Y: ${b.y}`);
  }
  assert.ok(railObjIds.size >= 4, `Expected legal break (>=4 object balls hitting rails), got ${railObjIds.size}`);

  // Confirm post-break shot (isBreak: false) retains high cushion damping and cloth friction unchanged
  const headOn = createBall(0, HX - 0.12, 0);
  headOn.vx = 2.5;
  headOn.wy = 2.5 / 0.028575;
  let ratioHead = 0;
  for (let i = 0; i < 60; i++) {
    const prev = Math.hypot(headOn.vx, headOn.vy);
    const evs = stepPhysics([headOn], FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY, { isBreak: false });
    if (evs.some((e) => e.type === 'cushion')) {
      ratioHead = Math.hypot(headOn.vx, headOn.vy) / prev;
      break;
    }
  }
  assert.ok(ratioHead >= 0.46 && ratioHead <= 0.64, `Expected normal post-break rail ratio in [0.46, 0.64], got ${ratioHead.toFixed(3)}`);
});

test('primary sightline always reaches target balls while directional lines and max power scale with cue upgrades', () => {
  const maple = getCueById('maple-house');
  const rosewood = getCueById('rosewood-classic');
  const ivory = getCueById('ivory-crown');
  const sapphire = getCueById('sapphire-tour');
  const crimson = getCueById('crimson-butterfly');
  const obsidian = getCueById('obsidian-carbon');
  const sovereign = getCueById('gilded-sovereign');

  assert.ok(CUES.length === 7);

  // Starter metrics keep modest power and compact post-impact directional lines
  const mapleMetrics = getAimMetricsForCue(maple);
  const mapleMaxSpeed = getMaxSpeedForCue(maple);
  assert.ok(mapleMaxSpeed < 5.8, `Expected Maple House max speed < 5.8 m/s, got ${mapleMaxSpeed.toFixed(2)}`);
  assert.ok(mapleMetrics.objectLineLen < 0.14, `Expected Maple House objectLineLen < 0.14m, got ${mapleMetrics.objectLineLen.toFixed(3)}`);
  assert.ok(mapleMetrics.cueLineLen < 0.09, `Expected Maple House cueLineLen < 0.09m, got ${mapleMetrics.cueLineLen.toFixed(3)}`);
  assert.equal(mapleMetrics.maxAimRange, undefined);

  // Every non-standard cue (including Crimson Butterfly) stays strictly better than Maple House, while top aim is slightly nerfed
  for (const cue of CUES.slice(1)) {
    const m = getAimMetricsForCue(cue);
    assert.ok(cue.aim > maple.aim, `Expected ${cue.name} aim (${cue.aim}) > Maple House (${maple.aim})`);
    assert.ok(m.objectLineLen > mapleMetrics.objectLineLen, `Expected ${cue.name} objectLineLen > Maple House`);
    assert.ok(m.cueLineLen > mapleMetrics.cueLineLen, `Expected ${cue.name} cueLineLen > Maple House`);
  }
  const sovereignMetrics = getAimMetricsForCue(sovereign);
  assert.ok(sovereignMetrics.objectLineLen <= 0.62, `Expected nerfed Gilded Sovereign objectLineLen <= 0.62m, got ${sovereignMetrics.objectLineLen.toFixed(3)}`);
  assert.ok(sovereignMetrics.cueLineLen <= 0.38, `Expected nerfed Gilded Sovereign cueLineLen <= 0.38m, got ${sovereignMetrics.cueLineLen.toFixed(3)}`);

  // Max speed strictly increases with cue power stat
  const orderedByPower = [maple, rosewood, ivory, sapphire, obsidian, crimson, sovereign];
  for (let i = 1; i < orderedByPower.length; i++) {
    assert.ok(
      getMaxSpeedForCue(orderedByPower[i]) > getMaxSpeedForCue(orderedByPower[i - 1]),
      `Expected ${orderedByPower[i].name} max speed > ${orderedByPower[i - 1].name}`
    );
  }
  const sovereignMaxSpeed = getMaxSpeedForCue(sovereign);
  assert.ok(sovereignMaxSpeed > 8.2 && sovereignMaxSpeed < 8.6, `Expected Gilded Sovereign max speed ~8.4 m/s, got ${sovereignMaxSpeed.toFixed(2)}`);

  const objLen = (p) => Math.hypot(p.objectPath.x2 - p.objectPath.x1, p.objectPath.y2 - p.objectPath.y1);
  const cueLen = (p) => {
    const last = p.cuePath[p.cuePath.length - 1];
    const first = p.cuePath[0];
    return Math.hypot(last.x - first.x, last.y - first.y);
  };

  // On a full-length fresh rack (cue at -0.56, apex at +0.56), every cue reaches the rack
  const rack = createRack();
  const orderedByAim = [maple, rosewood, ivory, sapphire, obsidian, sovereign];
  const rackPreviews = orderedByAim.map((cue) => computeAimPreview(rack, 0, 0, 0, cue, DEFAULT_TABLE_GEOMETRY));
  for (let i = 0; i < rackPreviews.length; i++) {
    const p = rackPreviews[i];
    assert.equal(p.hitType, 'ball', `Expected ${orderedByAim[i].name} to reach lead rack ball`);
    assert.ok(p.targetBallId !== null && p.objectPath !== null && p.cuePath !== null);
    if (i > 0) {
      assert.ok(
        objLen(p) > objLen(rackPreviews[i - 1]),
        `Expected ${orderedByAim[i].name} object directional line > ${orderedByAim[i - 1].name}`
      );
    }
  }

  // On a distant angled cut shot (1.2m away, slight cut), Maple House still reaches and shows short directional lines that grow with better cues
  const distantBalls = [createBall(0, -0.8, 0), createBall(1, 0.4, 0.025)];
  const dMaple = computeAimPreview(distantBalls, 0, 0, 0, maple, DEFAULT_TABLE_GEOMETRY);
  const dRose = computeAimPreview(distantBalls, 0, 0, 0, rosewood, DEFAULT_TABLE_GEOMETRY);
  const dIvory = computeAimPreview(distantBalls, 0, 0, 0, ivory, DEFAULT_TABLE_GEOMETRY);
  const dSov = computeAimPreview(distantBalls, 0, 0, 0, sovereign, DEFAULT_TABLE_GEOMETRY);

  assert.equal(dMaple.hitType, 'ball');
  assert.ok(dMaple.objectPath !== null && dMaple.cuePath !== null);
  assert.ok(objLen(dMaple) < 0.14);
  assert.ok(objLen(dMaple) < objLen(dRose) && objLen(dRose) < objLen(dIvory) && objLen(dIvory) < objLen(dSov));
  assert.ok(cueLen(dMaple) < cueLen(dRose) && cueLen(dRose) < cueLen(dIvory) && cueLen(dIvory) < cueLen(dSov));

  // Aiming away from all balls (straight at top cushion) keeps primary aim endpoint while suppressing objectPath and cuePath
  const cushionPreview = computeAimPreview(rack, Math.PI / 2, 0, 0, sovereign, DEFAULT_TABLE_GEOMETRY);
  assert.equal(cushionPreview.hitType, 'cushion');
  assert.ok(Number.isFinite(cushionPreview.ghostX) && Number.isFinite(cushionPreview.ghostY));
  assert.ok(cushionPreview.ghostY > 0.5, `Expected primary aim endpoint at top cushion (y > 0.5), got ${cushionPreview.ghostY}`);
  assert.equal(cushionPreview.targetBallId, null);
  assert.equal(cushionPreview.objectPath, null);
  assert.equal(cushionPreview.cuePath, null);
});
