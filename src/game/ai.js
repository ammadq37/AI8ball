import { BALL_DIAMETER, BALL_RADIUS, DEFAULT_TABLE_GEOMETRY, HEAD_STRING_X, HX, HY } from '../physics/constants.js';
import { findOpenSpot, isLegalTargetBall } from './rules.js';

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function isPathClear(balls, ax, ay, bx, by, ignoreIds, clearance = BALL_DIAMETER * 0.94) {
  for (const b of balls) {
    if (b.state !== 'active' || ignoreIds.has(b.id)) continue;
    const d = distToSegment(b.x, b.y, ax, ay, bx, by);
    if (d < clearance) return false;
  }
  return true;
}

/**
 * Evaluates legal object balls x 6 pockets to choose a realistic AI shot
 * including angle, power, spin, pocket call, and ball-in-hand placement.
 */
export function chooseAiShot(balls, gameState, tier, geometry = DEFAULT_TABLE_GEOMETRY) {
  const cue = balls.find((b) => b.id === 0);
  if (!cue || cue.state !== 'active') return null;

  // Handle Break Shot
  if (gameState.isBreakShot) {
    const placement = { x: HEAD_STRING_X - 0.02, y: (Math.random() - 0.5) * 0.14 };
    const headBall = balls.find((b) => b.id !== 0 && b.state === 'active' && b.x < 0.7);
    const targetX = headBall ? headBall.x : 0.56;
    const targetY = headBall ? headBall.y : 0;
    const aimAngle = Math.atan2(targetY - placement.y, targetX - placement.x) + (Math.random() - 0.5) * 0.015;
    return {
      placement,
      aimAngle,
      power: 0.92 + Math.random() * 0.08,
      spinX: (Math.random() - 0.5) * 0.12,
      spinY: 0.15,
      calledPocketId: null
    };
  }

  const legalBalls = balls.filter((b) => b.state === 'active' && isLegalTargetBall(b.id, gameState, balls));
  if (legalBalls.length === 0) return null;

  // If AI has ball-in-hand, test a few candidate placements behind each clean shot
  const testCandidateFrom = (originX, originY, isPlacement) => {
    let best = null;
    for (const target of legalBalls) {
      for (const pocket of geometry.pockets) {
        const tpX = pocket.mouthX - target.x;
        const tpY = pocket.mouthY - target.y;
        const tpDist = Math.hypot(tpX, tpY);
        if (tpDist < 0.05) continue;
        const dirX = tpX / tpDist;
        const dirY = tpY / tpDist;

        // Ghost ball position directly behind target along pocket axis
        const gx = target.x - dirX * BALL_DIAMETER;
        const gy = target.y - dirY * BALL_DIAMETER;

        // Ensure ghost ball stays on the table surface
        if (Math.abs(gx) > HX - BALL_RADIUS - 0.005 || Math.abs(gy) > HY - BALL_RADIUS - 0.005) continue;

        const cgX = gx - originX;
        const cgY = gy - originY;
        const cgDist = Math.hypot(cgX, cgY);
        if (cgDist < BALL_DIAMETER * 0.8) continue;

        const cDirX = cgX / cgDist;
        const cDirY = cgY / cgDist;
        const cutCos = cDirX * dirX + cDirY * dirY;
        if (cutCos < 0.28) continue; // avoid nearly impossible back-cuts

        const ignoreCueTarget = new Set([0, target.id]);
        if (!isPathClear(balls, originX, originY, gx, gy, ignoreCueTarget, BALL_DIAMETER * 0.98)) continue;
        if (!isPathClear(balls, target.x, target.y, pocket.mouthX, pocket.mouthY, ignoreCueTarget, BALL_DIAMETER * 0.96)) continue;

        // Prefer straight cuts, shorter travel, and side/corner mouth alignment
        const pocketBonus = pocket.type === 'corner' ? 1.05 : 0.95;
        const score = (cutCos * cutCos * 1.45 * pocketBonus) / (0.65 + cgDist * 0.8 + tpDist * 0.75);

        if (!best || score > best.score) {
          const power = Math.max(0.28, Math.min(0.76, 0.25 + (cgDist + tpDist) * 0.22 + (1 - cutCos) * 0.14));
          const spinY = tier.spinSkill > 0.5 ? (cutCos > 0.75 ? -0.18 : 0.14) * tier.spinSkill : 0;
          const spinX = tier.spinSkill > 0.65 ? (Math.random() - 0.5) * 0.18 * tier.spinSkill : 0;
          best = {
            score,
            aimAngle: Math.atan2(cgY, cgX),
            power,
            spinX,
            spinY,
            calledPocketId: pocket.id,
            placement: isPlacement ? { x: originX, y: originY } : null
          };
        }
      }
    }
    return best;
  };

  let bestShot = null;
  if (gameState.ballInHand) {
    for (const target of legalBalls) {
      for (const pocket of geometry.pockets) {
        const tpX = pocket.mouthX - target.x;
        const tpY = pocket.mouthY - target.y;
        const tpDist = Math.hypot(tpX, tpY);
        if (tpDist < 0.05) continue;
        const dirX = tpX / tpDist;
        const dirY = tpY / tpDist;
        const placeDist = 0.34;
        const rawX = target.x - dirX * (BALL_DIAMETER + placeDist);
        const rawY = target.y - dirY * (BALL_DIAMETER + placeDist);
        const maxX = gameState.kitchenOnly ? HEAD_STRING_X : HX - BALL_RADIUS - 0.015;
        if (rawX < -HX + BALL_RADIUS + 0.015 || rawX > maxX || Math.abs(rawY) > HY - BALL_RADIUS - 0.015) continue;
        const spot = findOpenSpot(balls, rawX, rawY, gameState.kitchenOnly);
        if (Math.hypot(spot.x - rawX, spot.y - rawY) > 0.06) continue;
        const cand = testCandidateFrom(spot.x, spot.y, true);
        if (cand && (!bestShot || cand.score > bestShot.score)) {
          bestShot = cand;
        }
      }
    }
  }

  if (!bestShot) {
    bestShot = testCandidateFrom(cue.x, cue.y, false);
  }

  // Fallback: direct safe contact on nearest legal ball
  if (!bestShot) {
    const nearest = legalBalls.reduce((acc, b) => {
      const d = Math.hypot(b.x - cue.x, b.y - cue.y);
      return !acc || d < acc.d ? { b, d } : acc;
    }, null);
    const t = nearest.b;
    bestShot = {
      aimAngle: Math.atan2(t.y - cue.y, t.x - cue.x),
      power: 0.42 + Math.random() * 0.16,
      spinX: 0,
      spinY: 0,
      calledPocketId: geometry.pockets[0].id,
      placement: gameState.ballInHand ? findOpenSpot(balls, cue.x, cue.y, gameState.kitchenOnly) : null
    };
  }

  // Apply realistic human-like tier error (Gaussian-ish sum of 2 uniforms)
  const noise = () => Math.random() + Math.random() - 1;
  const aimAngle = bestShot.aimAngle + noise() * tier.aimErrorRad;
  const power = Math.max(0.18, Math.min(0.95, bestShot.power + noise() * tier.powerError));

  return {
    placement: bestShot.placement,
    aimAngle,
    power,
    spinX: bestShot.spinX,
    spinY: bestShot.spinY,
    calledPocketId: bestShot.calledPocketId
  };
}
