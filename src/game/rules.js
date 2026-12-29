import { BALL_DIAMETER, FOOT_SPOT, HEAD_SPOT, HEAD_STRING_X, HX, HY, BALL_RADIUS } from '../physics/constants.js';
import { createBall } from '../physics/engine.js';

export const SOLID_IDS = [1, 2, 3, 4, 5, 6, 7];
export const STRIPE_IDS = [9, 10, 11, 12, 13, 14, 15];

export function getBallGroup(ballId) {
  if (ballId >= 1 && ballId <= 7) return 'solids';
  if (ballId >= 9 && ballId <= 15) return 'stripes';
  if (ballId === 8) return 'eight';
  return 'cue';
}

export function getRemainingByGroup(balls, group) {
  if (group === 'solids') {
    return balls.filter((b) => b.id >= 1 && b.id <= 7 && b.state === 'active').map((b) => b.id);
  }
  if (group === 'stripes') {
    return balls.filter((b) => b.id >= 9 && b.id <= 15 && b.state === 'active').map((b) => b.id);
  }
  return [];
}

/**
 * Checks whether a ball ID is a legal first contact for the active player.
 */
export function isLegalTargetBall(ballId, gameState, balls) {
  if (ballId <= 0) return false;
  if (gameState.tableOpen) {
    return ballId !== 8;
  }
  const myGroup = gameState.playerGroups[gameState.turnIndex];
  if (!myGroup) return ballId !== 8;
  const remaining = getRemainingByGroup(balls, myGroup);
  if (remaining.length === 0) {
    return ballId === 8;
  }
  return getBallGroup(ballId) === myGroup;
}

export function needsCalledPocket(gameState, balls) {
  if (gameState.tableOpen) return false;
  const myGroup = gameState.playerGroups[gameState.turnIndex];
  if (!myGroup) return false;
  return getRemainingByGroup(balls, myGroup).length === 0;
}

/**
 * Creates a legal WPA 8-ball triangle rack at the foot spot with subtle micro-gaps
 * for lively, realistic break scatter.
 */
export function createRack() {
  const gap = BALL_DIAMETER + 0.00032;
  const rowDx = gap * Math.cos(Math.PI / 6);

  // Order slots row by row (15 balls total).
  // Center of row 2 (index 4) is the 8-ball; rear corners (index 10 & 14) are 1 solid + 1 stripe.
  const solidsPool = [...SOLID_IDS];
  const stripesPool = [...STRIPE_IDS];

  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  shuffle(solidsPool);
  shuffle(stripesPool);

  const slots = new Array(15);
  slots[4] = 8; // 3rd row, middle
  slots[10] = solidsPool.pop(); // rear-left corner
  slots[14] = stripesPool.pop(); // rear-right corner
  // Keep apex solid or stripe randomly
  const mixed = shuffle([...solidsPool, ...stripesPool]);
  let mIdx = 0;
  for (let i = 0; i < 15; i++) {
    if (slots[i] === undefined) {
      slots[i] = mixed[mIdx++];
    }
  }

  const balls = [createBall(0, HEAD_SPOT.x, HEAD_SPOT.y)];
  let sIdx = 0;
  for (let row = 0; row < 5; row++) {
    const count = row + 1;
    const x = FOOT_SPOT.x + row * rowDx;
    for (let col = 0; col < count; col++) {
      const y = (col - (count - 1) * 0.5) * gap;
      const jitterX = (Math.random() - 0.5) * 0.0002;
      const jitterY = (Math.random() - 0.5) * 0.0002;
      balls.push(createBall(slots[sIdx++], x + jitterX, y + jitterY));
    }
  }
  return balls;
}

export function createInitialGameState(playerNames = ['Player 1', 'Player 2'], stake = 0) {
  return {
    turnIndex: 0,
    isBreakShot: true,
    tableOpen: true,
    playerNames: [playerNames[0] || 'Player 1', playerNames[1] || 'Player 2'],
    playerGroups: [null, null], // 'solids' | 'stripes' | null
    ballInHand: true,
    kitchenOnly: true,
    calledPocketId: null,
    winner: null,
    winReason: '',
    lastFoul: null,
    stake,
    shotNumber: 0,
    comboTracker: [0, 0],
    lastMessage: 'Break shot — place cue ball behind the head string and pull back to strike.'
  };
}

/**
 * Finds a safe spot to place a respot ball (cue ball scratch or 8-ball pocketed on break).
 */
export function findOpenSpot(balls, preferredX, preferredY, kitchenOnly = false) {
  const minX = -HX + BALL_RADIUS + 0.008;
  const maxX = kitchenOnly ? HEAD_STRING_X : HX - BALL_RADIUS - 0.008;
  const minY = -HY + BALL_RADIUS + 0.008;
  const maxY = HY - BALL_RADIUS - 0.008;

  const isClear = (x, y) => {
    for (const b of balls) {
      if (b.id === 0 || b.state !== 'active') continue;
      if (Math.hypot(b.x - x, b.y - y) < BALL_DIAMETER + 0.003) return false;
    }
    return true;
  };

  const cx = Math.max(minX, Math.min(maxX, preferredX));
  const cy = Math.max(minY, Math.min(maxY, preferredY));
  if (isClear(cx, cy)) return { x: cx, y: cy };

  // Search spiral around preferred spot
  for (let r = 0.03; r <= 1.2; r += 0.025) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 10) {
      const tx = cx + Math.cos(a) * r;
      const ty = cy + Math.sin(a) * r;
      if (tx < minX || tx > maxX || ty < minY || ty > maxY) continue;
      if (isClear(tx, ty)) return { x: tx, y: ty };
    }
  }
  return { x: minX + 0.2, y: 0 };
}

/**
 * Respots the 8-ball near the foot spot (used when pocketed on a legal break).
 */
export function respotEightBall(balls) {
  const eight = balls.find((b) => b.id === 8);
  if (!eight) return;
  let x = FOOT_SPOT.x;
  let y = FOOT_SPOT.y;
  const step = BALL_DIAMETER + 0.002;
  for (let tries = 0; tries < 40; tries++) {
    let blocked = false;
    for (const b of balls) {
      if (b.id === 8 || b.state !== 'active') continue;
      if (Math.hypot(b.x - x, b.y - y) < BALL_DIAMETER + 0.001) {
        blocked = true;
        break;
      }
    }
    if (!blocked) break;
    x += step;
    if (x > HX - BALL_RADIUS - 0.01) {
      x = FOOT_SPOT.x;
      y += step * (tries % 2 === 0 ? 1 : -1);
    }
  }
  eight.x = x;
  eight.y = y;
  eight.vx = 0;
  eight.vy = 0;
  eight.wx = 0;
  eight.wy = 0;
  eight.wz = 0;
  eight.state = 'active';
  eight.pocketId = -1;
  eight.pocketProgress = 0;
}

/**
 * Evaluates a completed shot against official WPA 8-ball rules.
 */
export function evaluateShot(prevState, shotSummary, ballsAfter) {
  const playerIdx = prevState.turnIndex;
  const oppIdx = 1 - playerIdx;
  const playerName = prevState.playerNames[playerIdx];
  const oppName = prevState.playerNames[oppIdx];

  const pocketed = shotSummary.pocketed || []; // [{ ballId, pocketId }]
  const pocketedIds = pocketed.map((p) => p.ballId);
  const scratched = pocketedIds.includes(0);
  const eightPocketEntry = pocketed.find((p) => p.ballId === 8);
  const eightPocketed = Boolean(eightPocketEntry);
  const objectPocketedIds = pocketedIds.filter((id) => id !== 0 && id !== 8);

  const firstContactId = shotSummary.firstContactId;
  const railAfterContactIds = new Set(shotSummary.railAfterContactIds || []);
  const railsAfterContact = railAfterContactIds.size;
  const totalRails = (shotSummary.allRailBallIds || []).length;

  let myGroup = prevState.playerGroups[playerIdx];
  let oppGroup = prevState.playerGroups[oppIdx];
  let tableOpen = prevState.tableOpen;
  let foul = false;
  let foulReason = '';
  let winner = null;
  let winReason = '';
  let keepTurn = false;
  let ballInHand = false;
  let kitchenOnly = false;
  let groupAssigned = null;
  const skillBonuses = [];

  // Calculate remaining BEFORE this shot (to know whether player was legitimately on the 8-ball)
  const wasOnEight = !tableOpen && myGroup && (() => {
    const stillActive = getRemainingByGroup(ballsAfter, myGroup).length;
    const myPocketedThisShot = objectPocketedIds.filter((id) => getBallGroup(id) === myGroup).length;
    return stillActive === 0 && myPocketedThisShot === 0;
  })();

  // 1) Break Shot Rules
  if (prevState.isBreakShot) {
    const legalBreak = objectPocketedIds.length > 0 || eightPocketed || totalRails >= 4;

    if (eightPocketed) {
      if (scratched) {
        // Scratch while pocketing 8 on break: respot 8, ball in hand behind head string
        respotEightBall(ballsAfter);
        foul = true;
        foulReason = 'Scratch on break with 8-ball pocketed (8-ball respotted).';
        ballInHand = true;
        kitchenOnly = true;
      } else {
        // Legal break with 8-ball pocketed: respot 8 and shooter keeps turn (open table)
        respotEightBall(ballsAfter);
        keepTurn = true;
        skillBonuses.push({ amount: 25, reason: '8-ball on the break!' });
      }
    } else if (scratched) {
      foul = true;
      foulReason = 'Scratch on the break — cue ball in hand behind the head string.';
      ballInHand = true;
      kitchenOnly = true;
    } else if (!legalBreak) {
      foul = true;
      foulReason = 'Illegal break — fewer than 4 balls reached a cushion.';
      ballInHand = true;
      kitchenOnly = true;
    } else if (objectPocketedIds.length > 0) {
      keepTurn = true;
      skillBonuses.push({ amount: 15, reason: 'Ball pocketed on break' });
    }

    // Table always remains open immediately after the break shot per WPA rules
    const nextTurnIndex = keepTurn ? playerIdx : oppIdx;
    const statusMessage = foul
      ? `${foulReason} ${prevState.playerNames[nextTurnIndex]}'s turn.`
      : keepTurn
        ? `${playerName} breaks cleanly and stays at the table (open table).`
        : `Open table — ${prevState.playerNames[nextTurnIndex]}'s turn.`;

    return {
      nextTurnIndex,
      keepTurn,
      isBreakShot: false,
      tableOpen: true,
      playerGroups: [null, null],
      foul,
      foulReason,
      ballInHand,
      kitchenOnly,
      groupAssigned: null,
      winner: null,
      winReason: '',
      calledPocketId: null,
      skillBonuses,
      statusMessage
    };
  }

  // 2) Standard Turn — First Contact & Rail Check
  if (scratched) {
    foul = true;
    foulReason = 'Scratch — cue ball pocketed.';
  } else if (firstContactId === null || firstContactId === undefined) {
    foul = true;
    foulReason = 'Foul — cue ball failed to contact any object ball.';
  } else {
    if (tableOpen) {
      if (firstContactId === 8) {
        foul = true;
        foulReason = 'Foul — cannot hit the 8-ball first on an open table.';
      }
    } else {
      const targetGroup = wasOnEight ? 'eight' : myGroup;
      if (getBallGroup(firstContactId) !== targetGroup) {
        foul = true;
        foulReason = wasOnEight
          ? 'Foul — must hit the 8-ball first.'
          : `Foul — must strike a ${myGroup === 'solids' ? 'Solid' : 'Stripe'} ball first.`;
      }
    }
  }

  if (!foul && objectPocketedIds.length === 0 && !eightPocketed && railsAfterContact === 0) {
    foul = true;
    foulReason = 'Foul — no ball hit a rail after contact.';
  }

  // 3) 8-Ball Pocketed Outcomes
  if (eightPocketed) {
    if (!wasOnEight) {
      winner = oppIdx;
      winReason = `${playerName} pocketed the 8-ball early!`;
    } else if (scratched || foul) {
      winner = oppIdx;
      winReason = `${playerName} fouled while pocketing the 8-ball.`;
    } else if (prevState.calledPocketId === null || prevState.calledPocketId === undefined) {
      // Auto-accept only if player didn't have a pocket selected — normally caller sets it
      winner = playerIdx;
      winReason = `${playerName} sank the 8-ball cleanly!`;
    } else if (eightPocketEntry.pocketId !== prevState.calledPocketId) {
      winner = oppIdx;
      winReason = `${playerName} sank the 8-ball in the wrong pocket.`;
    } else {
      winner = playerIdx;
      winReason = `${playerName} called the pocket and sank the 8-ball!`;
      skillBonuses.push({ amount: 40, reason: 'Called 8-ball finish' });
    }

    return {
      nextTurnIndex: playerIdx,
      keepTurn: false,
      isBreakShot: false,
      tableOpen,
      playerGroups: [playerIdx === 0 ? myGroup : oppGroup, playerIdx === 1 ? myGroup : oppGroup],
      foul,
      foulReason,
      ballInHand: false,
      kitchenOnly: false,
      groupAssigned: null,
      winner,
      winReason,
      calledPocketId: null,
      skillBonuses,
      statusMessage: winReason
    };
  }

  // 4) Group Assignment on Open Table (only on legal shot without foul)
  if (!foul && tableOpen && objectPocketedIds.length > 0) {
    const firstPocketedGroup = getBallGroup(objectPocketedIds[0]);
    if (firstPocketedGroup === 'solids' || firstPocketedGroup === 'stripes') {
      myGroup = firstPocketedGroup;
      oppGroup = firstPocketedGroup === 'solids' ? 'stripes' : 'solids';
      tableOpen = false;
      groupAssigned = { playerIdx, group: myGroup };
      skillBonuses.push({ amount: 15, reason: `Claimed ${myGroup}` });
    }
  }

  // 5) Keep Turn & Bonus Evaluation
  if (!foul) {
    const legalPotCount = tableOpen
      ? objectPocketedIds.length
      : objectPocketedIds.filter((id) => getBallGroup(id) === myGroup).length;
    if (legalPotCount > 0) {
      keepTurn = true;
      skillBonuses.push({ amount: legalPotCount * 10, reason: legalPotCount > 1 ? `Double pot! (${legalPotCount})` : 'Ball pocketed' });
      if (shotSummary.bankHit) {
        skillBonuses.push({ amount: 25, reason: 'Bank shot' });
      }
      if (shotSummary.comboHit) {
        skillBonuses.push({ amount: 20, reason: 'Combination shot' });
      }
    }
  } else {
    ballInHand = true;
    kitchenOnly = false;
  }

  const nextTurnIndex = keepTurn ? playerIdx : oppIdx;
  const newGroups = [null, null];
  newGroups[playerIdx] = myGroup;
  newGroups[oppIdx] = oppGroup;

  let statusMessage = '';
  if (foul) {
    statusMessage = `${foulReason} ${oppName} has ball in hand.`;
  } else if (groupAssigned) {
    statusMessage = `${playerName} claims ${myGroup === 'solids' ? 'Solids (1–7)' : 'Stripes (9–15)'}! Shoot again.`;
  } else if (keepTurn) {
    statusMessage = `${playerName} pockets a ball — shoot again!`;
  } else {
    statusMessage = `${oppName}'s turn.`;
  }

  return {
    nextTurnIndex,
    keepTurn,
    isBreakShot: false,
    tableOpen,
    playerGroups: newGroups,
    foul,
    foulReason,
    ballInHand,
    kitchenOnly,
    groupAssigned,
    winner: null,
    winReason: '',
    calledPocketId: null,
    skillBonuses,
    statusMessage
  };
}
