import {
  BALL_DIAMETER,
  BALL_INERTIA,
  BALL_MASS,
  BALL_RADIUS,
  DEFAULT_TABLE_GEOMETRY,
  FIXED_DT,
  GRAVITY
} from './constants.js';
import { integrateAngularVelocity, quatIdentity } from './quat.js';

const R = BALL_RADIUS;
const D = BALL_DIAMETER;
const M = BALL_MASS;
const I = BALL_INERTIA;
const G = GRAVITY;
const INV_M = 1 / M;
const INV_I = 1 / I;

const REST_SPEED_EPS = 0.004;
const REST_SPIN_EPS = 0.08;
const MAX_SUB_EVENTS = 24;
const TOI_EPS = 1e-7;
const POCKET_ANIM_DURATION = 0.26;
const DEFAULT_CLOTH = { muRoll: 0.032, muSlide: 0.27, spinDecay: 18.5 };
const DEFAULT_CUE_STATS = { power: 32, spin: 65, aim: 22, control: 70 };

export function createBall(id, x, y) {
  return {
    id,
    x,
    y,
    vx: 0,
    vy: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    q: quatIdentity(),
    state: 'active', // 'active' | 'pocketing' | 'pocketed'
    pocketId: -1,
    pocketProgress: 0
  };
}

export function cloneBalls(balls) {
  return balls.map((b) => ({
    ...b,
    q: [b.q[0], b.q[1], b.q[2], b.q[3]]
  }));
}

export function getMaxSpeedForCue(cueStats = DEFAULT_CUE_STATS) {
  const p = Math.max(20, Math.min(100, cueStats.power ?? DEFAULT_CUE_STATS.power));
  return 4.8 + ((p - 20) / 80) * 3.8; // 4.80 .. 8.60 m/s (Maple House 5.37 m/s -> Gilded Sovereign 8.41 m/s)
}

export function getMaxSpinRadius(cueStats = DEFAULT_CUE_STATS) {
  const s = Math.max(60, Math.min(100, cueStats.spin ?? 75));
  return Math.min(0.62, 0.48 + ((s - 60) / 38) * 0.14);
}

export function getAimMetricsForCue(cueStats = DEFAULT_CUE_STATS) {
  const aim = Math.max(20, Math.min(100, cueStats.aim ?? DEFAULT_CUE_STATS.aim));
  const aimNorm = (aim - 20) / 80; // 0 .. 1
  return {
    aimNorm,
    maxAimRange: 0.36 + aimNorm * 2.24,   // 0.36m .. 2.60m (Maple House 0.42m -> Gilded Sovereign 2.54m)
    objectLineLen: 0.08 + aimNorm * 0.72, // 0.08m .. 0.80m (Maple House 0.10m -> Gilded Sovereign 0.78m)
    cueLineLen: 0.05 + aimNorm * 0.43     // 0.05m .. 0.48m (Maple House 0.06m -> Gilded Sovereign 0.47m)
  };
}

/**
 * Converts normalized power [0..1] into initial cue-tip base velocity (m/s).
 */
export function powerToSpeed(powerNormalized, cueStats = DEFAULT_CUE_STATS) {
  const p = Math.max(0, Math.min(1, powerNormalized));
  const vMax = getMaxSpeedForCue(cueStats);
  return 0.22 + (vMax - 0.22) * Math.pow(p, 1.80);
}

/**
 * Computes cue strike imparting realistic 3D velocity, topspin/backspin, sidespin (English),
 * subtle deflection (squirt), and gentle swerve potential.
 */
export function strikeCueBall(balls, aimAngle, powerNormalized, spinX = 0, spinY = 0, cueStats = DEFAULT_CUE_STATS) {
  const cue = balls.find((b) => b.id === 0);
  if (!cue || cue.state !== 'active') return null;

  const p = Math.max(0.01, Math.min(1, powerNormalized));
  const maxR = getMaxSpinRadius(cueStats);
  let sx = Number(spinX) || 0;
  let sy = Number(spinY) || 0;
  const sMag = Math.hypot(sx, sy);
  if (sMag > maxR) {
    sx = (sx / sMag) * maxR;
    sy = (sy / sMag) * maxR;
  }

  // Cue-ball squirt (deflection opposite to English), reduced by cue control stat
  const controlNorm = Math.max(0, Math.min(1, ((cueStats.control ?? 75) - 60) / 38));
  const maxSquirtRad = (1.2 - controlNorm * 0.85) * (Math.PI / 180);
  const squirtAngle = -sx * maxSquirtRad * (0.4 + 0.6 * p);
  const shotAngle = aimAngle + squirtAngle;

  const dirX = Math.cos(shotAngle);
  const dirY = Math.sin(shotAngle);

  const vBase = powerToSpeed(p, cueStats);
  const v0 = vBase / (1 + 0.35 * (sx * sx + sy * sy));

  cue.vx = dirX * v0;
  cue.vy = dirY * v0;

  // Topspin/backspin (sy > 0 = follow, sy < 0 = draw).
  // Natural rolling corresponds to b = 2/5 R => w = (5*sy)/(2*R) * v0.
  const wRoll = (2.5 * sy / R) * v0;
  cue.wx = -dirY * wRoll;
  cue.wy = dirX * wRoll;

  // Sidespin / English (sx > 0 = right English => CCW from above => +wz)
  cue.wz = (2.5 * sx / R) * v0;

  return {
    aimAngle,
    shotAngle,
    power: p,
    speed: v0,
    spinX: sx,
    spinY: sy,
    spinRpm: Math.round((Math.hypot(cue.wx, cue.wy, cue.wz) * 60) / (2 * Math.PI)),
    squirtDeg: (squirtAngle * 180) / Math.PI
  };
}

/**
 * Exact piecewise analytical cloth integration (sliding -> rolling -> stopped) +
 * vertical spin decay + mild natural cue-elevation swerve + quaternion rotation.
 */
export function integrateBall(ball, dt, cloth = DEFAULT_CLOTH) {
  if (ball.state !== 'active' || dt <= 0) return;

  const muSlide = cloth.muSlide ?? DEFAULT_CLOTH.muSlide;
  const muRoll = cloth.muRoll ?? DEFAULT_CLOTH.muRoll;
  const alphaZ = cloth.spinDecay ?? 12.0 * (muSlide / 0.20);

  let remaining = dt;

  // Relative contact velocity on cloth: v + omega x (0, 0, -R)
  let ux = ball.vx - R * ball.wy;
  let uy = ball.vy + R * ball.wx;
  let u = Math.hypot(ux, uy);

  // 1) Sliding phase
  if (u > 1e-5) {
    const tRoll = u / (3.5 * muSlide * G);
    const dtS = Math.min(remaining, tRoll);
    const invU = 1 / u;
    const uxHat = ux * invU;
    const uyHat = uy * invU;

    const aSlide = muSlide * G;
    const ax = -aSlide * uxHat;
    const ay = -aSlide * uyHat;

    ball.x += ball.vx * dtS + 0.5 * ax * dtS * dtS;
    ball.y += ball.vy * dtS + 0.5 * ay * dtS * dtS;
    ball.vx += ax * dtS;
    ball.vy += ay * dtS;

    // Torque from cloth friction at (0, 0, -R): (0, 0, -R) x (-mu*m*g*uHat) = mu*m*g*R*(uyHat, -uxHat, 0)
    // Wait: check slip change! ux = vx - R*wy. If ux > 0, ax < 0 so vx decreases; wy must INCREASE to close slip!
    // I * dw_y / dt = +mu*m*g*R * uxHat => dw_y / dt = +(2.5 * mu * g / R) * uxHat.
    // Check uy = vy + R*wx. If uy > 0, ay < 0 so vy decreases; wx must DECREASE to close slip!
    // I * dw_x / dt = -mu*m*g*R * uyHat => dw_x / dt = -(2.5 * mu * g / R) * uyHat.
    const wRate = (2.5 * aSlide) / R;
    ball.wx -= wRate * uyHat * dtS;
    ball.wy += wRate * uxHat * dtS;

    // Slight realistic curve (swerve) from residual ~2.5 deg cue elevation during sliding English
    if (Math.abs(ball.wz) > 1.5 && (ball.vx * ball.vx + ball.vy * ball.vy) > 0.04) {
      const swerveAccel = 0.0022 * ball.wz * Math.hypot(ball.vx, ball.vy);
      const speed = Math.hypot(ball.vx, ball.vy);
      const perpX = -ball.vy / speed;
      const perpY = ball.vx / speed;
      ball.vx += perpX * swerveAccel * dtS * 0.16;
      ball.vy += perpY * swerveAccel * dtS * 0.16;
    }

    ball.q = integrateAngularVelocity(ball.q, ball.wx, ball.wy, ball.wz, dtS);
    remaining -= dtS;

    if (tRoll <= dt + 1e-12) {
      // Exact snap into pure rolling
      ball.wy = ball.vx / R;
      ball.wx = -ball.vy / R;
    }
  }

  // 2) Rolling phase
  if (remaining > 1e-12) {
    const v = Math.hypot(ball.vx, ball.vy);
    if (v > 1e-6) {
      const tStop = v / (muRoll * G);
      const dtR = Math.min(remaining, tStop);
      const invV = 1 / v;
      const vxHat = ball.vx * invV;
      const vyHat = ball.vy * invV;
      const aRoll = muRoll * G;
      const ax = -aRoll * vxHat;
      const ay = -aRoll * vyHat;

      ball.x += ball.vx * dtR + 0.5 * ax * dtR * dtR;
      ball.y += ball.vy * dtR + 0.5 * ay * dtR * dtR;
      ball.vx += ax * dtR;
      ball.vy += ay * dtR;

      if (tStop <= remaining + 1e-12) {
        ball.vx = 0;
        ball.vy = 0;
        ball.wx = 0;
        ball.wy = 0;
      } else {
        ball.wy = ball.vx / R;
        ball.wx = -ball.vy / R;
      }
      ball.q = integrateAngularVelocity(ball.q, ball.wx, ball.wy, ball.wz, dtR);
    }
  }

  // 3) Linear vertical spin (English) decay from felt friction
  if (Math.abs(ball.wz) > 0) {
    const dec = alphaZ * dt;
    if (Math.abs(ball.wz) <= dec) {
      ball.wz = 0;
    } else {
      ball.wz -= Math.sign(ball.wz) * dec;
    }
  }

  // Clean micro-noise at rest
  if (
    Math.hypot(ball.vx, ball.vy) < REST_SPEED_EPS &&
    Math.hypot(ball.wx - -ball.vy / R, ball.wy - ball.vx / R) < 0.2 &&
    Math.abs(ball.wz) < REST_SPIN_EPS
  ) {
    ball.vx = 0;
    ball.vy = 0;
    ball.wx = 0;
    ball.wy = 0;
    ball.wz = 0;
  }
}

function findBallBallTOI(a, b, maxDt) {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const dvx = b.vx - a.vx;
  const dvy = b.vy - a.vy;

  // Check if approaching
  const rDotV = rx * dvx + ry * dvy;
  if (rDotV >= 0) return Infinity;

  const rSq = rx * rx + ry * ry;
  const targetSq = D * D;
  if (rSq <= targetSq + 1e-10) {
    return 0;
  }

  const aCoeff = dvx * dvx + dvy * dvy;
  if (aCoeff < 1e-12) return Infinity;

  const bCoeff = rDotV;
  const cCoeff = rSq - targetSq;
  const disc = bCoeff * bCoeff - aCoeff * cCoeff;
  if (disc < 0) return Infinity;

  const t = (-bCoeff - Math.sqrt(disc)) / aCoeff;
  if (t >= 0 && t <= maxDt) return t;
  return Infinity;
}

function findBallSegmentTOI(ball, seg, maxDt) {
  const vn = ball.vx * seg.nx + ball.vy * seg.ny;
  if (vn >= -1e-9) return Infinity; // Moving away from inward normal

  const relX = ball.x - seg.ax;
  const relY = ball.y - seg.ay;
  const dist = relX * seg.nx + relY * seg.ny;

  let t;
  if (dist < R) {
    // Only collide if near the segment interior (prevent catching back side of jaws)
    if (dist < -R * 0.65) return Infinity;
    t = 0;
  } else {
    t = (R - dist) / vn;
    if (t < 0 || t > maxDt) return Infinity;
  }

  const hx = ball.x + ball.vx * t;
  const hy = ball.y + ball.vy * t;
  const proj = (hx - seg.ax) * seg.tx + (hy - seg.ay) * seg.ty;
  if (proj >= -1e-5 && proj <= seg.len + 1e-5) {
    return t;
  }
  return Infinity;
}

function findBallKnuckleTOI(ball, knuckle, maxDt) {
  const rx = ball.x - knuckle.x;
  const ry = ball.y - knuckle.y;
  const rDotV = rx * ball.vx + ry * ball.vy;
  if (rDotV >= 0) return Infinity; // Moving away from knuckle

  const rSq = rx * rx + ry * ry;
  const targetSq = R * R;
  if (rSq <= targetSq + 1e-10) {
    return 0;
  }

  const aCoeff = ball.vx * ball.vx + ball.vy * ball.vy;
  if (aCoeff < 1e-12) return Infinity;
  const cCoeff = rSq - targetSq;
  const disc = rDotV * rDotV - aCoeff * cCoeff;
  if (disc < 0) return Infinity;
  const t = (-rDotV - Math.sqrt(disc)) / aCoeff;
  if (t >= 0 && t <= maxDt) return t;
  return Infinity;
}

/**
 * 3D ball-ball impulse with speed-dependent phenolic restitution, friction throw,
 * horizontal spin transfer (gearing), and vertical spin transfer.
 */
function resolveBallBallCollision(a, b, events) {
  let nx = b.x - a.x;
  let ny = b.y - a.y;
  let dist = Math.hypot(nx, ny);
  if (dist < 1e-9) {
    nx = 1;
    ny = 0;
    dist = D;
  } else {
    nx /= dist;
    ny /= dist;
  }

  // Separate micro-overlap symmetrically
  if (dist < D) {
    const overlap = (D - dist) * 0.5005;
    a.x -= nx * overlap;
    a.y -= ny * overlap;
    b.x += nx * overlap;
    b.y += ny * overlap;
  }

  const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (vn <= 0) return 0;

  const e = Math.max(0.86, 0.92 - 0.008 * vn);
  const Jn = 0.5 * (1 + e) * M * vn;

  // Normal impulse
  a.vx -= Jn * INV_M * nx;
  a.vy -= Jn * INV_M * ny;
  b.vx += Jn * INV_M * nx;
  b.vy += Jn * INV_M * ny;

  // Right-handed tangent t = (-ny, nx)
  const tx = -ny;
  const ty = nx;

  // Tangential slip of A relative to B at contact
  const vth = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty + R * (a.wz + b.wz);
  const vtz = R * (ny * (a.wx + b.wx) - nx * (a.wy + b.wy));
  const vtMag = Math.hypot(vth, vtz);

  if (vtMag > 1e-6) {
    const muBB = 0.03 + 0.055 * Math.exp(-0.8 * vtMag);
    const JtMax = muBB * Jn;
    const JtStick = (M / 7) * vtMag;
    const Jt = Math.min(JtMax, JtStick);

    const Jth = Jt * (vth / vtMag);
    const Jtz = Jt * (vtz / vtMag);

    // Linear throw impulse
    a.vx -= Jth * INV_M * tx;
    a.vy -= Jth * INV_M * ty;
    b.vx += Jth * INV_M * tx;
    b.vy += Jth * INV_M * ty;

    // Spin transfer from friction torque: 5 / (2*m*R) * Jt
    const spinCoeff = (2.5 / (M * R));
    const dwz = -spinCoeff * Jth;
    a.wz += dwz;
    b.wz += dwz;

    const dwVert = spinCoeff * Jtz;
    a.wx += dwVert * tx;
    a.wy += dwVert * ty;
    b.wx += dwVert * tx;
    b.wy += dwVert * ty;
  }

  if (events) {
    events.push({
      type: 'ball',
      aId: a.id,
      bId: b.id,
      speed: vn,
      x: (a.x + b.x) * 0.5,
      y: (a.y + b.y) * 0.5
    });
  }
  return vn;
}

/**
 * 3D cushion impact at realistic nose height (~1.4R => zc = +0.4R, Rh = 0.9165R).
 * Models running English, check English, speed-dependent restitution, and roll torque.
 */
function resolveCushionImpact(ball, nx, ny, isJaw, events, isBreak = false) {
  const vn = ball.vx * nx + ball.vy * ny;
  if (vn >= 0) return 0;

  const speedN = -vn;
  const eC = isBreak
    ? Math.max(0.54, (isJaw ? 0.60 : 0.70) - 0.022 * speedN)
    : Math.max(0.46, (isJaw ? 0.54 : 0.62) - 0.028 * speedN);
  const tx = -ny;
  const ty = nx;

  const Rh = R * 0.9165;
  const zc = R * 0.4;

  // Tangential velocity at cushion contact point r = -Rh*n + zc*z
  const vtc = ball.vx * tx + ball.vy * ty - Rh * ball.wz - zc * (ball.wx * nx + ball.wy * ny);

  const Jn = (1 + eC) * M * speedN;
  const muC = 0.26;
  const Jt = Math.min(muC * Jn, ((2 * M) / 7) * Math.abs(vtc));
  const Jts = vtc >= 0 ? -Jt : Jt;

  // Apply linear impulse J = Jn*n + Jts*t
  ball.vx += (Jn * nx + Jts * tx) * INV_M;
  ball.vy += (Jn * ny + Jts * ty) * INV_M;

  // Cushion rubber compression hysteresis damping along tangent
  const vnAfter = ball.vx * nx + ball.vy * ny;
  const vtAfter = (ball.vx * tx + ball.vy * ty) * (isBreak ? 0.93 : 0.88);
  ball.vx = vnAfter * nx + vtAfter * tx;
  ball.vy = vnAfter * ny + vtAfter * ty;

  // Torque r x J = (-Rh*n + zc*z) x (Jn*n + Jts*t)
  //   = -Rh*Jts*z + zc*Jn*t - zc*Jts*n
  ball.wx += (zc * Jn * tx - zc * Jts * nx) * INV_I;
  ball.wy += (zc * Jn * ty - zc * Jts * ny) * INV_I;
  ball.wz += (-Rh * Jts) * INV_I;

  // Cushion-pinch spin damping
  const spinDampXY = isBreak ? 0.95 : 0.92;
  ball.wx *= spinDampXY;
  ball.wy *= spinDampXY;
  ball.wz *= isBreak ? 0.93 : 0.90;

  if (events) {
    events.push({
      type: 'cushion',
      ballId: ball.id,
      speed: speedN,
      isJaw,
      x: ball.x - nx * R,
      y: ball.y - ny * R
    });
  }
  return speedN;
}

function checkPocketCapture(balls, geometry, events) {
  for (const ball of balls) {
    if (ball.state !== 'active') continue;
    for (const pocket of geometry.pockets) {
      const dx = ball.x - pocket.x;
      const dy = ball.y - pocket.y;
      if (dx * dx + dy * dy <= pocket.dropRadius * pocket.dropRadius) {
        ball.state = 'pocketing';
        ball.pocketId = pocket.id;
        ball.pocketProgress = 0;
        const speed = Math.hypot(ball.vx, ball.vy);
        ball.vx *= 0.22;
        ball.vy *= 0.22;
        if (events) {
          events.push({
            type: 'pocket',
            ballId: ball.id,
            pocketId: pocket.id,
            speed,
            x: pocket.x,
            y: pocket.y
          });
        }
        break;
      }
    }
  }
}

function advancePocketingBalls(balls, dt, geometry) {
  for (const ball of balls) {
    if (ball.state !== 'pocketing') continue;
    const pocket = geometry.pockets[ball.pocketId];
    ball.pocketProgress += dt / POCKET_ANIM_DURATION;
    if (pocket) {
      const pull = Math.min(1, dt * 14);
      ball.x += (pocket.x - ball.x) * pull;
      ball.y += (pocket.y - ball.y) * pull;
      ball.q = integrateAngularVelocity(ball.q, ball.wx * 0.4, ball.wy * 0.4, ball.wz * 0.4, dt);
    }
    if (ball.pocketProgress >= 1) {
      ball.pocketProgress = 1;
      ball.state = 'pocketed';
      ball.vx = 0;
      ball.vy = 0;
      ball.wx = 0;
      ball.wy = 0;
      ball.wz = 0;
    }
  }
}

function enforceMicroSeparationAndBounds(balls, geometry) {
  const n = balls.length;
  // Gentle positional stabilization for tight racks / clusters
  for (let i = 0; i < n; i++) {
    const a = balls[i];
    if (a.state !== 'active') continue;
    for (let j = i + 1; j < n; j++) {
      const b = balls[j];
      if (b.state !== 'active') continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < D * D && dSq > 1e-12) {
        const d = Math.sqrt(dSq);
        const push = (D - d) * 0.501;
        const nx = dx / d;
        const ny = dy / d;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
      }
    }
  }

  const { minX, maxX, minY, maxY } = geometry.bounds;
  for (const ball of balls) {
    if (ball.state !== 'active') continue;
    if (ball.x < minX) {
      ball.x = minX;
      ball.vx = Math.abs(ball.vx) * 0.5;
    } else if (ball.x > maxX) {
      ball.x = maxX;
      ball.vx = -Math.abs(ball.vx) * 0.5;
    }
    if (ball.y < minY) {
      ball.y = minY;
      ball.vy = Math.abs(ball.vy) * 0.5;
    } else if (ball.y > maxY) {
      ball.y = maxY;
      ball.vy = -Math.abs(ball.vy) * 0.5;
    }
  }
}

/**
 * Resolves multi-ball touching rack clusters simultaneously via damped Jacobi iterations
 * only during break shots, restoring realistic phenolic cluster KE around the center-of-mass
 * velocity so exact linear momentum is conserved without artificial numerical damping.
 */
function resolveSimultaneousBreakCluster(balls, seedA, seedB, events) {
  const touchDist = D + 0.0012;
  const touchDistSq = touchDist * touchDist;
  const n = balls.length;
  const idxA = balls.indexOf(seedA);
  const idxB = balls.indexOf(seedB);
  if (idxA < 0 || idxB < 0) return false;

  const inCluster = new Uint8Array(n);
  const queue = [];
  inCluster[idxA] = 1;
  queue.push(idxA);
  inCluster[idxB] = 1;
  queue.push(idxB);

  while (queue.length > 0) {
    const u = queue.pop();
    const a = balls[u];
    for (let v = 0; v < n; v++) {
      if (inCluster[v] || balls[v].state !== 'active') continue;
      const dx = balls[v].x - a.x;
      const dy = balls[v].y - a.y;
      if (dx * dx + dy * dy <= touchDistSq) {
        inCluster[v] = 1;
        queue.push(v);
      }
    }
  }

  let clusterCount = 0;
  let keBefore = 0;
  for (let i = 0; i < n; i++) {
    if (inCluster[i]) {
      clusterCount++;
      keBefore += balls[i].vx * balls[i].vx + balls[i].vy * balls[i].vy;
    }
  }
  if (clusterCount < 3 || keBefore < 1.5) return false;

  // Emit primary seedA/seedB contact first so firstContactId always records the struck apex ball
  if (events) {
    const dxS = seedB.x - seedA.x;
    const dyS = seedB.y - seedA.y;
    const dS = Math.hypot(dxS, dyS) || D;
    const vnS = Math.max(0, ((seedA.vx - seedB.vx) * dxS + (seedA.vy - seedB.vy) * dyS) / dS);
    if (vnS > 0.005) {
      events.push({
        type: 'ball',
        aId: seedA.id,
        bId: seedB.id,
        speed: vnS,
        x: (seedA.x + seedB.x) * 0.5,
        y: (seedA.y + seedB.y) * 0.5
      });
    }
  }

  const e = 0.94;
  for (let iter = 0; iter < 14; iter++) {
    const dvx = new Float64Array(n);
    const dvy = new Float64Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      if (!inCluster[i]) continue;
      const a = balls[i];
      for (let j = i + 1; j < n; j++) {
        if (!inCluster[j]) continue;
        const b = balls[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        if (dSq > touchDistSq || dSq < 1e-12) continue;
        const d = Math.sqrt(dSq);
        const nx = dx / d;
        const ny = dy / d;
        const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        if (vn <= 0.005) continue;
        any = true;
        const imp = 0.6 * 0.5 * (1 + e) * vn;
        dvx[i] -= imp * nx;
        dvy[i] -= imp * ny;
        dvx[j] += imp * nx;
        dvy[j] += imp * ny;
        if (iter === 0 && events) {
          const isSeedPair = (i === idxA && j === idxB) || (i === idxB && j === idxA);
          if (!isSeedPair) {
            events.push({
              type: 'ball',
              aId: a.id,
              bId: b.id,
              speed: vn,
              x: (a.x + b.x) * 0.5,
              y: (a.y + b.y) * 0.5
            });
          }
        }
      }
    }
    if (!any) break;
    for (let i = 0; i < n; i++) {
      if (inCluster[i]) {
        balls[i].vx += dvx[i];
        balls[i].vy += dvy[i];
      }
    }
  }

  let vcmX = 0;
  let vcmY = 0;
  for (let i = 0; i < n; i++) {
    if (inCluster[i]) {
      vcmX += balls[i].vx;
      vcmY += balls[i].vy;
    }
  }
  vcmX /= clusterCount;
  vcmY /= clusterCount;

  let keAfter = 0;
  let keRelAfter = 0;
  for (let i = 0; i < n; i++) {
    if (inCluster[i]) {
      keAfter += balls[i].vx * balls[i].vx + balls[i].vy * balls[i].vy;
      const rvx = balls[i].vx - vcmX;
      const rvy = balls[i].vy - vcmY;
      keRelAfter += rvx * rvx + rvy * rvy;
    }
  }
  const keCm = clusterCount * (vcmX * vcmX + vcmY * vcmY);
  const targetKe = keBefore * 0.76;
  if (keAfter < targetKe && keRelAfter > 1e-6 && targetKe > keCm) {
    const scale = Math.min(2.2, Math.sqrt((targetKe - keCm) / keRelAfter));
    for (let i = 0; i < n; i++) {
      if (inCluster[i]) {
        balls[i].vx = vcmX + (balls[i].vx - vcmX) * scale;
        balls[i].vy = vcmY + (balls[i].vy - vcmY) * scale;
      }
    }
  }
  return true;
}

/**
 * Steps the entire physics simulation by one fixed tick (default 1/240 s)
 * using continuous Time-Of-Impact event scheduling.
 */
export function stepPhysics(balls, dt = FIXED_DT, cloth = DEFAULT_CLOTH, geometry = DEFAULT_TABLE_GEOMETRY, options = {}) {
  const isBreak = Boolean(options && options.isBreak);
  const activeCloth = isBreak
    ? {
        muRoll: (cloth.muRoll ?? DEFAULT_CLOTH.muRoll) * 0.68,
        muSlide: (cloth.muSlide ?? DEFAULT_CLOTH.muSlide) * 0.80,
        spinDecay: (cloth.spinDecay ?? DEFAULT_CLOTH.spinDecay) * 0.85
      }
    : cloth;
  const maxEvents = isBreak ? 48 : MAX_SUB_EVENTS;

  const events = [];
  let remaining = dt;
  let subCount = 0;

  while (remaining > TOI_EPS && subCount < maxEvents) {
    subCount++;
    let tMin = remaining;
    let earliest = null;

    // 1) Ball-Ball TOI
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a.state !== 'active') continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (b.state !== 'active') continue;
        if (a.vx === 0 && a.vy === 0 && b.vx === 0 && b.vy === 0) continue;
        const t = findBallBallTOI(a, b, tMin);
        if (t < tMin) {
          tMin = t;
          earliest = { kind: 'bb', a, b };
        }
      }
    }

    // 2) Ball-Cushion & Ball-Knuckle TOI
    for (let i = 0; i < balls.length; i++) {
      const ball = balls[i];
      if (ball.state !== 'active') continue;
      if (ball.vx === 0 && ball.vy === 0) continue;

      for (const seg of geometry.segments) {
        const t = findBallSegmentTOI(ball, seg, tMin);
        if (t < tMin) {
          tMin = t;
          earliest = { kind: 'seg', ball, seg };
        }
      }

      for (const knuckle of geometry.knuckles) {
        const t = findBallKnuckleTOI(ball, knuckle, tMin);
        if (t < tMin) {
          tMin = t;
          earliest = { kind: 'knuckle', ball, knuckle };
        }
      }
    }

    const advanceDt = Math.max(0, tMin);
    if (advanceDt > 0) {
      for (const ball of balls) {
        integrateBall(ball, advanceDt, activeCloth);
      }
      remaining -= advanceDt;
    }

    if (!earliest) {
      break;
    }

    if (earliest.kind === 'bb') {
      if (!isBreak || !resolveSimultaneousBreakCluster(balls, earliest.a, earliest.b, events)) {
        resolveBallBallCollision(earliest.a, earliest.b, events);
      }
    } else if (earliest.kind === 'seg') {
      const { ball, seg } = earliest;
      const dist = (ball.x - seg.ax) * seg.nx + (ball.y - seg.ay) * seg.ny;
      if (dist < R) {
        const push = R - dist + 1e-6;
        ball.x += seg.nx * push;
        ball.y += seg.ny * push;
      }
      resolveCushionImpact(ball, seg.nx, seg.ny, seg.isJaw, events, isBreak);
    } else if (earliest.kind === 'knuckle') {
      const { ball, knuckle } = earliest;
      let nx = ball.x - knuckle.x;
      let ny = ball.y - knuckle.y;
      const d = Math.hypot(nx, ny);
      if (d > 1e-9) {
        nx /= d;
        ny /= d;
        if (d < R) {
          const push = R - d + 1e-6;
          ball.x += nx * push;
          ball.y += ny * push;
        }
        resolveCushionImpact(ball, nx, ny, true, events, isBreak);
      }
    }

    checkPocketCapture(balls, geometry, events);
  }

  // If sub-event cap was reached, finish integrating the remaining slice smoothly
  if (remaining > TOI_EPS) {
    for (const ball of balls) {
      integrateBall(ball, remaining, activeCloth);
    }
  }

  enforceMicroSeparationAndBounds(balls, geometry);
  checkPocketCapture(balls, geometry, events);
  advancePocketingBalls(balls, dt, geometry);

  return events;
}

export function areBallsMoving(balls) {
  for (const ball of balls) {
    if (ball.state === 'pocketing') return true;
    if (ball.state !== 'active') continue;
    if (
      Math.hypot(ball.vx, ball.vy) > REST_SPEED_EPS ||
      Math.abs(ball.wz) > REST_SPIN_EPS
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Analytical aim preview raycast returning ghost-ball position, hit target,
 * object-ball cut vector, cue-ball post-impact tangent + spin bias curve,
 * and auto-detected target pocket (useful for calling the 8-ball pocket).
 */
export function computeAimPreview(
  balls,
  aimAngle,
  spinX = 0,
  spinY = 0,
  cueStats = DEFAULT_CUE_STATS,
  geometry = DEFAULT_TABLE_GEOMETRY
) {
  const cue = balls.find((b) => b.id === 0);
  if (!cue || cue.state !== 'active') return null;

  const dx = Math.cos(aimAngle);
  const dy = Math.sin(aimAngle);
  let bestDist = 4.0;
  let hit = null;

  // Sweep against all active object balls (radius 2R)
  for (const b of balls) {
    if (b.id === 0 || b.state !== 'active') continue;
    const fx = cue.x - b.x;
    const fy = cue.y - b.y;
    const proj = -(fx * dx + fy * dy);
    if (proj <= 0) continue;
    const perpSq = fx * fx + fy * fy - proj * proj;
    if (perpSq >= D * D) continue;
    const dist = proj - Math.sqrt(D * D - perpSq);
    if (dist >= 0 && dist < bestDist) {
      bestDist = dist;
      hit = { type: 'ball', ball: b, dist };
    }
  }

  // Sweep against cushion segments (offset by R)
  for (const seg of geometry.segments) {
    if (seg.isBackstop) continue;
    const denom = dx * seg.nx + dy * seg.ny;
    if (denom >= -1e-6) continue;
    const relX = cue.x - seg.ax;
    const relY = cue.y - seg.ay;
    const signedDist = relX * seg.nx + relY * seg.ny;
    const t = (R - signedDist) / denom;
    if (t < 0 || t >= bestDist) continue;
    const hx = cue.x + dx * t;
    const hy = cue.y + dy * t;
    const along = (hx - seg.ax) * seg.tx + (hy - seg.ay) * seg.ty;
    if (along >= -0.002 && along <= seg.len + 0.002) {
      bestDist = t;
      hit = { type: 'cushion', seg, dist: t };
    }
  }

  // Sweep against knuckles (radius R)
  for (const k of geometry.knuckles) {
    const fx = cue.x - k.x;
    const fy = cue.y - k.y;
    const proj = -(fx * dx + fy * dy);
    if (proj <= 0) continue;
    const perpSq = fx * fx + fy * fy - proj * proj;
    if (perpSq >= R * R) continue;
    const dist = proj - Math.sqrt(R * R - perpSq);
    if (dist >= 0 && dist < bestDist) {
      bestDist = dist;
      hit = { type: 'knuckle', knuckle: k, dist };
    }
  }

  const gx = cue.x + dx * bestDist;
  const gy = cue.y + dy * bestDist;

  // Cue aim stat scales primary sightline reach and secondary guide lengths (House short, Sovereign long)
  const { maxAimRange, objectLineLen, cueLineLen } = getAimMetricsForCue(cueStats);
  const hitWithinRange = Boolean(hit) && bestDist <= maxAimRange;
  const visibleDist = Math.min(bestDist, maxAimRange);
  const visibleEndX = cue.x + dx * visibleDist;
  const visibleEndY = cue.y + dy * visibleDist;

  const result = {
    startX: cue.x,
    startY: cue.y,
    ghostX: gx,
    ghostY: gy,
    visibleEndX,
    visibleEndY,
    visibleDist,
    maxAimRange,
    hitWithinRange,
    objectLineLen,
    cueLineLen,
    aimAngle,
    hitType: hit ? hit.type : 'none',
    targetBallId: hit && hit.type === 'ball' ? hit.ball.id : null,
    objectPath: null,
    cuePath: null,
    predictedPocketId: null
  };

  if (hitWithinRange && hit && hit.type === 'ball') {
    const tb = hit.ball;
    const nx = (tb.x - gx) / D;
    const ny = (tb.y - gy) / D;
    const nLen = Math.hypot(nx, ny) || 1;
    const onx = nx / nLen;
    const ony = ny / nLen;

    // Account slightly for spin-induced throw in object ball preview
    const throwAngle = spinX * 0.045;
    const cosT = Math.cos(throwAngle);
    const sinT = Math.sin(throwAngle);
    const tdx = onx * cosT - ony * sinT;
    const tdy = onx * sinT + ony * cosT;

    result.objectPath = {
      x1: tb.x,
      y1: tb.y,
      x2: tb.x + tdx * objectLineLen,
      y2: tb.y + tdy * objectLineLen,
      dirX: tdx,
      dirY: tdy
    };

    // Detect if object ball trajectory heads cleanly toward a pocket
    let bestPocket = null;
    let bestPocketScore = 0.965;
    for (const p of geometry.pockets) {
      const px = p.x - tb.x;
      const py = p.y - tb.y;
      const pd = Math.hypot(px, py);
      if (pd < 0.04) continue;
      const dot = (px * tdx + py * tdy) / pd;
      if (dot > bestPocketScore) {
        bestPocketScore = dot;
        bestPocket = p.id;
      }
    }
    result.predictedPocketId = bestPocket;

    // Cue ball tangent (90 deg from impact normal) + follow/draw curve preview
    const dotN = dx * onx + dy * ony;
    const tanX = dx - dotN * onx;
    const tanY = dy - dotN * ony;
    const pts = [{ x: gx, y: gy }];
    const steps = 6;
    for (let s = 1; s <= steps; s++) {
      const frac = s / steps;
      const curve = frac * frac;
      const bias = spinY * 0.65 * dotN;
      const px = gx + tanX * cueLineLen * frac + onx * bias * cueLineLen * curve;
      const py = gy + tanY * cueLineLen * frac + ony * bias * cueLineLen * curve;
      pts.push({ x: px, y: py });
    }
    result.cuePath = pts;
  } else if (hitWithinRange && hit && hit.type === 'cushion') {
    const seg = hit.seg;
    const dotN = dx * seg.nx + dy * seg.ny;
    let rx = dx - 2 * dotN * seg.nx;
    let ry = dy - 2 * dotN * seg.ny;
    // Slight English preview off cushion
    const tx = -seg.ny;
    const ty = seg.nx;
    rx += tx * spinX * 0.32;
    ry += ty * spinX * 0.32;
    const rLen = Math.hypot(rx, ry) || 1;
    rx /= rLen;
    ry /= rLen;
    result.cuePath = [
      { x: gx, y: gy },
      { x: gx + rx * cueLineLen * 1.15, y: gy + ry * cueLineLen * 1.15 }
    ];
  } else if (hitWithinRange && hit && hit.type === 'knuckle') {
    let nx = gx - hit.knuckle.x;
    let ny = gy - hit.knuckle.y;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl;
    ny /= nl;
    const dotN = dx * nx + dy * ny;
    const rx = dx - 2 * dotN * nx;
    const ry = dy - 2 * dotN * ny;
    result.cuePath = [
      { x: gx, y: gy },
      { x: gx + rx * cueLineLen * 0.9, y: gy + ry * cueLineLen * 0.9 }
    ];
  }

  return result;
}
