import test from 'node:test';
import assert from 'node:assert/strict';

import { BALL_DIAMETER, DEFAULT_TABLE_GEOMETRY, FIXED_DT, HX, HY } from '../src/physics/constants.js';
import {
  areBallsMoving,
  createBall,
  integrateBall,
  stepPhysics,
  strikeCueBall
} from '../src/physics/engine.js';
import { CLOTHS, getClothById } from '../src/data/catalog.js';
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

  // Slip decays at 3.5 * muSlide * g => tRoll = v0 / (3.5 * 0.20 * 9.81) ≈ 0.3058s
  const dt = 0.32;
  integrateBall(b, dt, cloth);
  const expectedRolling = (5 / 7) * v0; // minus tiny rolling drag over extra ~0.014s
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

test('full-power 9.5 m/s break on 15-ball rack stays finite, in-bounds, and scatters balls', () => {
  const cloth = getClothById('tournament-emerald');
  const balls = createRack();
  const initialPos = balls.map((b) => ({ x: b.x, y: b.y }));

  strikeCueBall(balls, 0, 1.0, 0, 0.1, { power: 96, spin: 94, control: 95 });
  for (let i = 0; i < 400; i++) {
    stepPhysics(balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY);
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
    b.vx = 0.55;
    b.wy = 0.55 / 0.028575;
    runUntilStopped([b], cloth, 2400);
    return b.x - -1.0;
  };

  const dFast = measureRoll(fastCloth);
  const dPlush = measureRoll(plushCloth);
  assert.ok(dFast > dPlush + 0.2, `Expected fast cloth (${dFast.toFixed(3)}m) > plush cloth (${dPlush.toFixed(3)}m)`);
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
