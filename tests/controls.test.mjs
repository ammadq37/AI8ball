import test from 'node:test';
import assert from 'node:assert/strict';

import { computeRelativeAimDelta } from '../src/ui/controls.js';

const EPS = 1e-9;

test('computeRelativeAimDelta returns 0 when pointer does not move', () => {
  const cue = { x: 400, y: 300 };
  assert.equal(computeRelativeAimDelta(cue, { x: 600, y: 200 }, { x: 600, y: 200 }, 0), 0);
  assert.equal(computeRelativeAimDelta(cue, { x: 400, y: 300 }, { x: 400, y: 300 }, 1.2), 0);
});

test('computeRelativeAimDelta rotates at constant angular speed regardless of distance from cue ball', () => {
  const cue = { x: 400, y: 300 };
  const closeDelta = computeRelativeAimDelta(cue, { x: 460, y: 350 }, { x: 460, y: 250 }, 0);
  const farDelta = computeRelativeAimDelta(cue, { x: 1000, y: 350 }, { x: 1000, y: 250 }, 0);

  assert.ok(Math.abs(closeDelta - 0.46) < EPS, `Expected 0.46 rad at 60px, got ${closeDelta}`);
  assert.ok(Math.abs(farDelta - 0.46) < EPS, `Expected 0.46 rad at 600px, got ${farDelta}`);
  assert.ok(Math.abs(closeDelta - farDelta) < EPS, 'Rotation speed should not depend on distance from cue ball');
});

test('computeRelativeAimDelta rotates intuitively in all four quadrants around cue ball', () => {
  const cue = { x: 500, y: 400 };

  // Right of cue ball: drag up (dy < 0) -> CCW (+delta), drag down (dy > 0) -> CW (-delta)
  assert.ok(computeRelativeAimDelta(cue, { x: 700, y: 400 }, { x: 700, y: 350 }, 0) > 0);
  assert.ok(computeRelativeAimDelta(cue, { x: 700, y: 400 }, { x: 700, y: 450 }, 0) < 0);

  // Left of cue ball (on cue stick): drag up pivots butt up so aim goes down (CW, -delta); drag down -> CCW (+delta)
  assert.ok(computeRelativeAimDelta(cue, { x: 300, y: 400 }, { x: 300, y: 350 }, 0) < 0);
  assert.ok(computeRelativeAimDelta(cue, { x: 300, y: 400 }, { x: 300, y: 450 }, 0) > 0);

  // Above cue ball: drag right (dx > 0) -> CW (-delta)
  assert.ok(computeRelativeAimDelta(cue, { x: 500, y: 200 }, { x: 550, y: 200 }, 0) < 0);

  // Below cue ball: drag right (dx > 0) -> CCW (+delta)
  assert.ok(computeRelativeAimDelta(cue, { x: 500, y: 600 }, { x: 550, y: 600 }, 0) > 0);
});

test('computeRelativeAimDelta uses smooth perpendicular fallback right on top of cue ball', () => {
  const cue = { x: 500, y: 400 };
  // currentAngle = 0 -> fallback tangent (tx, ty) = (0, -1), so dragging up gives +delta
  const upDelta = computeRelativeAimDelta(cue, { x: 500, y: 400 }, { x: 500, y: 380 }, 0);
  const downDelta = computeRelativeAimDelta(cue, { x: 500, y: 400 }, { x: 500, y: 420 }, 0);

  assert.ok(Number.isFinite(upDelta) && Math.abs(upDelta - 20 * 0.0046) < EPS);
  assert.ok(Number.isFinite(downDelta) && Math.abs(downDelta + 20 * 0.0046) < EPS);
});
