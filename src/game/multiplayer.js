/**
 * Turn-based multiplayer service supporting:
 * 1. Live Room API (/api/rooms) with automatic turn polling & opponent shot replay
 * 2. Offline-friendly compact Base64 Turn Codes for async turn exchanges
 */

export async function createRoom({ hostName, stake, clothId, cueId, state }) {
  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostName, stake, clothId, cueId, state, turnIndex: state?.turnIndex ?? 0 })
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not create room');
  }
  return res.json();
}

export async function joinRoom({ code, playerName, cueId }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (cleanCode.length !== 4) {
    throw new Error('Enter a 4-character room code.');
  }
  const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName, cueId })
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Room not found.');
  }
  return res.json();
}

export async function fetchRoom(code) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Room unavailable');
  }
  return res.json();
}

export async function submitRoomTurn({ code, playerIndex, turnIndex, state, lastShot }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      playerIndex,
      turnIndex,
      state,
      lastShot,
      status: state?.winner !== null && state?.winner !== undefined ? 'finished' : 'active'
    })
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not sync turn');
  }
  return res.json();
}

function roundNum(v, places = 4) {
  const factor = Math.pow(10, places);
  return Math.round(v * factor) / factor;
}

export function serializeSnapshot(balls, gameState, clothId, lastShot = null) {
  return {
    v: 1,
    clothId,
    balls: balls.map((b) => ({
      id: b.id,
      x: roundNum(b.x, 4),
      y: roundNum(b.y, 4),
      q: b.q.map((c) => roundNum(c, 4)),
      state: b.state,
      pocketId: b.pocketId
    })),
    gameState,
    lastShot
  };
}

export function deserializeSnapshot(snap) {
  if (!snap || !Array.isArray(snap.balls) || !snap.gameState) {
    throw new Error('Invalid snapshot data.');
  }
  const balls = snap.balls.map((b) => ({
    id: b.id,
    x: Number(b.x) || 0,
    y: Number(b.y) || 0,
    vx: 0,
    vy: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    q: Array.isArray(b.q) && b.q.length === 4 ? b.q.map(Number) : [1, 0, 0, 0],
    state: b.state === 'pocketed' ? 'pocketed' : 'active',
    pocketId: typeof b.pocketId === 'number' ? b.pocketId : -1,
    pocketProgress: b.state === 'pocketed' ? 1 : 0
  }));
  return {
    balls,
    gameState: { ...snap.gameState },
    clothId: snap.clothId || 'tournament-emerald',
    lastShot: snap.lastShot || null
  };
}

export function encodeTurnCode(snapshot) {
  const json = JSON.stringify(snapshot);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return 'AI8-' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeTurnCode(code) {
  let clean = String(code || '').trim();
  if (clean.startsWith('AI8-')) clean = clean.slice(4);
  clean = clean.replace(/-/g, '+').replace(/_/g, '/');
  while (clean.length % 4) clean += '=';
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const json = new TextDecoder().decode(bytes);
  return deserializeSnapshot(JSON.parse(json));
}
