/**
 * Standard 8-foot billiards table geometry & physical constants (SI units).
 * Right-handed world frame centered at (0, 0):
 *   +x: right (head -> foot)
 *   +y: up (top rail)
 *   +z: out of the table toward viewer
 */

export const TABLE_LENGTH = 2.24;
export const TABLE_WIDTH = 1.12;
export const HX = TABLE_LENGTH * 0.5; // 1.12 m
export const HY = TABLE_WIDTH * 0.5;  // 0.56 m

export const BALL_RADIUS = 0.028575; // 2.25 in / 2
export const BALL_DIAMETER = BALL_RADIUS * 2;
export const BALL_MASS = 0.17;       // 170 g
export const BALL_INERTIA = 0.4 * BALL_MASS * BALL_RADIUS * BALL_RADIUS;
export const GRAVITY = 9.81;

export const HEAD_SPOT = { x: -HX * 0.5, y: 0 }; // (-0.56, 0)
export const FOOT_SPOT = { x: HX * 0.5, y: 0 };  // (+0.56, 0)
export const HEAD_STRING_X = -HX * 0.5;          // Kitchen: x <= -0.56

export const FIXED_DT = 1 / 240;

// Pocket opening & throat constants
export const CORNER_GAP = 0.086; // Distance from corner along straight rail to jaw nose
export const SIDE_HALF = 0.064;  // Half-width of side pocket mouth

function makeSegment(ax, ay, bx, by, refInsideX, refInsideY, isJaw = false, isBackstop = false) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  const tx = dx / len;
  const ty = dy / len;
  let nx = -ty;
  let ny = tx;
  // Orient normal inward toward the table playing interior
  const midX = (ax + bx) * 0.5;
  const midY = (ay + by) * 0.5;
  if ((refInsideX - midX) * nx + (refInsideY - midY) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { ax, ay, bx, by, nx, ny, tx, ty, len, isJaw, isBackstop };
}

/**
 * Builds the exact 6 straight cushions, 12 tapered pocket jaws, closed pocket backstops,
 * unique knuckle nose endpoints, and 6 pocket capture zones.
 */
export function buildTableGeometry() {
  const segments = [];
  const knuckles = [];

  // 6 straight main cushion rails
  // Top rail (+HY) split by side pocket
  segments.push(makeSegment(-HX + CORNER_GAP, HY, -SIDE_HALF, HY, 0, 0));
  segments.push(makeSegment(SIDE_HALF, HY, HX - CORNER_GAP, HY, 0, 0));
  // Bottom rail (-HY) split by side pocket
  segments.push(makeSegment(-HX + CORNER_GAP, -HY, -SIDE_HALF, -HY, 0, 0));
  segments.push(makeSegment(SIDE_HALF, -HY, HX - CORNER_GAP, -HY, 0, 0));
  // Left rail (-HX)
  segments.push(makeSegment(-HX, -HY + CORNER_GAP, -HX, HY - CORNER_GAP, 0, 0));
  // Right rail (+HX)
  segments.push(makeSegment(HX, -HY + CORNER_GAP, HX, HY - CORNER_GAP, 0, 0));

  const jawCornerLen = 0.085;
  const jawCornerAngle = (38 * Math.PI) / 180; // angled into the corner throat
  const cAlong = Math.cos(jawCornerAngle) * jawCornerLen;
  const cOut = Math.sin(jawCornerAngle) * jawCornerLen;

  const jawSideLen = 0.075;
  const jawSideAngle = (14 * Math.PI) / 180; // tapers outward from straight mouth into side pocket
  const sOut = Math.cos(jawSideAngle) * jawSideLen;
  const sIn = Math.sin(jawSideAngle) * jawSideLen;

  // Knuckle endpoints (the 12 rail nose corners where straight cushions meet jaws)
  const knucklePoints = [
    // Top-left corner
    { x: -HX + CORNER_GAP, y: HY },
    { x: -HX, y: HY - CORNER_GAP },
    // Top-right corner
    { x: HX - CORNER_GAP, y: HY },
    { x: HX, y: HY - CORNER_GAP },
    // Bottom-right corner
    { x: HX - CORNER_GAP, y: -HY },
    { x: HX, y: -HY + CORNER_GAP },
    // Bottom-left corner
    { x: -HX + CORNER_GAP, y: -HY },
    { x: -HX, y: -HY + CORNER_GAP },
    // Top side pocket
    { x: -SIDE_HALF, y: HY },
    { x: SIDE_HALF, y: HY },
    // Bottom side pocket
    { x: -SIDE_HALF, y: -HY },
    { x: SIDE_HALF, y: -HY }
  ];
  for (const kp of knucklePoints) {
    knuckles.push({ x: kp.x, y: kp.y });
  }

  // 4 corners: 2 angled jaws + 1 backstop per corner
  const cornerConfigs = [
    { id: 0, sx: -1, sy: 1, name: 'Top-Left' },
    { id: 2, sx: 1, sy: 1, name: 'Top-Right' },
    { id: 3, sx: -1, sy: -1, name: 'Bottom-Left' },
    { id: 5, sx: 1, sy: -1, name: 'Bottom-Right' }
  ];

  const pockets = [];

  for (const c of cornerConfigs) {
    const a1x = c.sx * (HX - CORNER_GAP);
    const a1y = c.sy * HY;
    const b1x = c.sx * (HX - CORNER_GAP + cOut);
    const b1y = c.sy * (HY + cAlong);

    const a2x = c.sx * HX;
    const a2y = c.sy * (HY - CORNER_GAP);
    const b2x = c.sx * (HX + cAlong);
    const b2y = c.sy * (HY - CORNER_GAP + cOut);

    // Reference point inside pocket throat mouth axis so jaw normals point into the mouth
    const pCenterX = c.sx * (HX + 0.022);
    const pCenterY = c.sy * (HY + 0.022);

    segments.push(makeSegment(a1x, a1y, b1x, b1y, pCenterX, pCenterY, true, false));
    segments.push(makeSegment(a2x, a2y, b2x, b2y, pCenterX, pCenterY, true, false));
    // Closed pocket backstop well behind the capture zone
    const back1x = b1x + c.sx * 0.04;
    const back1y = b1y + c.sy * 0.04;
    const back2x = b2x + c.sx * 0.04;
    const back2y = b2y + c.sy * 0.04;
    segments.push(makeSegment(b1x, b1y, back1x, back1y, 0, 0, true, true));
    segments.push(makeSegment(b2x, b2y, back2x, back2y, 0, 0, true, true));
    segments.push(makeSegment(back1x, back1y, back2x, back2y, 0, 0, true, true));

    pockets.push({
      id: c.id,
      name: c.name,
      type: 'corner',
      x: pCenterX,
      y: pCenterY,
      dropRadius: 0.064,
      visualRadius: 0.061,
      mouthX: c.sx * (HX - 0.026),
      mouthY: c.sy * (HY - 0.026)
    });
  }

  // 2 side pockets: 2 angled jaws + backstop box per side
  const sideConfigs = [
    { id: 1, sy: 1, name: 'Top-Side' },
    { id: 4, sy: -1, name: 'Bottom-Side' }
  ];

  for (const s of sideConfigs) {
    const lx = -SIDE_HALF;
    const rx = SIDE_HALF;
    const by = s.sy * HY;
    const lbx = lx - sIn;
    const rbx = rx + sIn;
    const ty = s.sy * (HY + sOut);
    const pCenterX = 0;
    const pCenterY = s.sy * (HY + 0.038);

    segments.push(makeSegment(lx, by, lbx, ty, pCenterX, pCenterY, true, false));
    segments.push(makeSegment(rx, by, rbx, ty, pCenterX, pCenterY, true, false));
    const backY = s.sy * (HY + sOut + 0.055);
    segments.push(makeSegment(lbx, ty, lbx, backY, 0, 0, true, true));
    segments.push(makeSegment(rbx, ty, rbx, backY, 0, 0, true, true));
    segments.push(makeSegment(lbx, backY, rbx, backY, 0, 0, true, true));

    pockets.push({
      id: s.id,
      name: s.name,
      type: 'side',
      x: pCenterX,
      y: pCenterY,
      dropRadius: 0.062,
      visualRadius: 0.057,
      mouthX: 0,
      mouthY: s.sy * (HY - 0.015)
    });
  }

  // Sort pockets consistently by id 0..5
  pockets.sort((a, b) => a.id - b.id);

  // Outer bound guardrail safety clamp (behind backstops)
  const bounds = {
    minX: -HX - 0.14,
    maxX: HX + 0.14,
    minY: -HY - 0.14,
    maxY: HY + 0.14
  };

  return { segments, knuckles, pockets, bounds };
}

export const DEFAULT_TABLE_GEOMETRY = buildTableGeometry();
