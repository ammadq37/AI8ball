import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultProfile, sanitizeProfile } from './src/game/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.AI8BALL_DATA_DIR || path.join(__dirname, 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const MAX_BODY_BYTES = 1024 * 512;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 1000 * 60 * 60 * 12;
const USERNAME_RE = /^[a-zA-Z0-9 _-]+$/;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon'
};

/** @type {Map<string, any>} */
const rooms = new Map();

/** @type {{ accounts: Record<string, any>, sessions: Record<string, any> }} */
let authDb = { accounts: {}, sessions: {} };
let persistChain = Promise.resolve();

async function loadAuthDb() {
  try {
    const raw = await fs.readFile(ACCOUNTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    authDb = {
      accounts: parsed && typeof parsed.accounts === 'object' && parsed.accounts ? parsed.accounts : {},
      sessions: parsed && typeof parsed.sessions === 'object' && parsed.sessions ? parsed.sessions : {}
    };
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      console.error('Could not load accounts store:', err);
    }
    authDb = { accounts: {}, sessions: {} };
  }
}

function saveAuthDb() {
  const snapshot = JSON.stringify(authDb, null, 2);
  persistChain = persistChain.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmpFile = `${ACCOUNTS_FILE}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    await fs.writeFile(tmpFile, snapshot, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmpFile, ACCOUNTS_FILE);
  }).catch((err) => {
    console.error('Failed to persist accounts store:', err);
  });
  return persistChain;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 32).toString('hex');
}

function verifyPassword(password, salt, expectedHex) {
  if (typeof expectedHex !== 'string' || expectedHex.length !== 64) return false;
  const computed = hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(expectedHex, 'hex'));
}

function validateUsername(raw) {
  const clean = String(raw || '').trim();
  if (clean.length < 3 || clean.length > 20 || !USERNAME_RE.test(clean)) {
    return null;
  }
  return { username: clean, usernameKey: clean.toLowerCase() };
}

function validatePassword(raw) {
  if (typeof raw !== 'string') return null;
  if (raw.length < 4 || raw.length > 72) return null;
  return raw;
}

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+([a-fA-F0-9]{32,128})$/);
  return match ? match[1] : '';
}

function getAuthenticatedAccount(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = authDb.sessions[token];
  if (!session) return null;
  const account = authDb.accounts[session.usernameKey];
  if (!account) {
    delete authDb.sessions[token];
    return null;
  }
  return { token, usernameKey: session.usernameKey, account };
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

function pruneExpiredRooms() {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.updatedAt > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    res.end();
    return true;
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    pruneExpiredRooms();
    sendJson(res, 200, { ok: true, activeRooms: rooms.size });
    return true;
  }

  if (url.pathname === '/api/auth/register' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return true;
    }
    const userInfo = validateUsername(body.username);
    if (!userInfo) {
      sendJson(res, 400, { error: 'Username must be 3–20 characters (letters, numbers, spaces, _ or -).' });
      return true;
    }
    const password = validatePassword(body.password);
    if (!password) {
      sendJson(res, 400, { error: 'Password must be between 4 and 72 characters.' });
      return true;
    }
    if (authDb.accounts[userInfo.usernameKey]) {
      sendJson(res, 409, { error: 'That username is already taken.' });
      return true;
    }

    const now = Date.now();
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(password, salt);
    const rawProfile = body.profile && typeof body.profile === 'object' ? body.profile : defaultProfile();
    const playerName = rawProfile.playerName && rawProfile.playerName !== 'Player 1'
      ? rawProfile.playerName
      : userInfo.username;
    const profile = sanitizeProfile({ ...rawProfile, playerName });

    const account = {
      username: userInfo.username,
      salt,
      passwordHash,
      createdAt: now,
      updatedAt: now,
      profile
    };
    const token = crypto.randomBytes(32).toString('hex');
    authDb.accounts[userInfo.usernameKey] = account;
    authDb.sessions[token] = { usernameKey: userInfo.usernameKey, createdAt: now };
    await saveAuthDb();

    sendJson(res, 201, {
      token,
      account: { username: account.username, createdAt: account.createdAt },
      profile: account.profile
    });
    return true;
  }

  if (url.pathname === '/api/auth/login' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return true;
    }
    const cleanName = String(body.username || '').trim();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!cleanName || !password) {
      sendJson(res, 400, { error: 'Enter both your username and password.' });
      return true;
    }
    const usernameKey = cleanName.toLowerCase();
    const account = authDb.accounts[usernameKey];
    if (!account || !verifyPassword(password, account.salt, account.passwordHash)) {
      sendJson(res, 401, { error: 'Invalid username or password.' });
      return true;
    }
    const token = crypto.randomBytes(32).toString('hex');
    authDb.sessions[token] = { usernameKey, createdAt: Date.now() };
    await saveAuthDb();

    sendJson(res, 200, {
      token,
      account: { username: account.username, createdAt: account.createdAt },
      profile: sanitizeProfile(account.profile)
    });
    return true;
  }

  if (url.pathname === '/api/auth/me' && req.method === 'GET') {
    const auth = getAuthenticatedAccount(req);
    if (!auth) {
      sendJson(res, 401, { error: 'Not signed in.' });
      return true;
    }
    sendJson(res, 200, {
      account: { username: auth.account.username, createdAt: auth.account.createdAt },
      profile: sanitizeProfile(auth.account.profile)
    });
    return true;
  }

  if (url.pathname === '/api/auth/profile' && req.method === 'PUT') {
    const auth = getAuthenticatedAccount(req);
    if (!auth) {
      sendJson(res, 401, { error: 'Not signed in.' });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return true;
    }
    if (!body.profile || typeof body.profile !== 'object') {
      sendJson(res, 400, { error: 'Missing profile data.' });
      return true;
    }
    const cleanProfile = sanitizeProfile(body.profile);
    auth.account.profile = cleanProfile;
    auth.account.updatedAt = Date.now();
    await saveAuthDb();
    sendJson(res, 200, { ok: true, profile: cleanProfile });
    return true;
  }

  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = extractBearerToken(req);
    if (token && authDb.sessions[token]) {
      delete authDb.sessions[token];
      await saveAuthDb();
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    pruneExpiredRooms();
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return true;
    }
    const code = generateRoomCode();
    const now = Date.now();
    const hostName = String(body.hostName || 'Player 1').trim().slice(0, 20) || 'Player 1';
    const stake = Math.max(0, Math.min(5000, Number(body.stake) || 0));
    const room = {
      code,
      players: [
        { name: hostName, cueId: body.cueId || 'maple-house', joinedAt: now }
      ],
      stake,
      clothId: body.clothId || 'tournament-emerald',
      createdAt: now,
      updatedAt: now,
      turnIndex: Number(body.turnIndex) || 0,
      version: 1,
      status: 'waiting',
      state: body.state || null,
      lastShot: null
    };
    rooms.set(code, room);
    sendJson(res, 201, room);
    return true;
  }

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})(?:\/(join|turn))?$/);
  if (roomMatch) {
    pruneExpiredRooms();
    const code = roomMatch[1].toUpperCase();
    const action = roomMatch[2] || '';
    const room = rooms.get(code);
    if (!room) {
      sendJson(res, 404, { error: `Room ${code} not found` });
      return true;
    }

    if (!action && req.method === 'GET') {
      sendJson(res, 200, room);
      return true;
    }

    if (action === 'join' && req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
        return true;
      }
      const guestName = String(body.playerName || 'Player 2').trim().slice(0, 20) || 'Player 2';
      if (room.players.length >= 2) {
        sendJson(res, 200, { ...room, playerIndex: 1, alreadyFull: true });
        return true;
      }
      room.players.push({
        name: guestName,
        cueId: body.cueId || 'maple-house',
        joinedAt: Date.now()
      });
      room.status = 'active';
      room.updatedAt = Date.now();
      room.version += 1;
      sendJson(res, 200, { ...room, playerIndex: 1 });
      return true;
    }

    if (action === 'turn' && req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
        return true;
      }
      const playerIndex = Number(body.playerIndex);
      if (playerIndex !== 0 && playerIndex !== 1) {
        sendJson(res, 400, { error: 'Invalid playerIndex' });
        return true;
      }
      room.turnIndex = Number(body.turnIndex) === 1 ? 1 : 0;
      if (body.state !== undefined) {
        room.state = body.state;
      }
      if (body.lastShot !== undefined) {
        room.lastShot = {
          ...body.lastShot,
          byPlayerIndex: playerIndex,
          submittedAt: Date.now()
        };
      }
      if (body.status === 'finished' || body.state?.winner !== null && body.state?.winner !== undefined) {
        room.status = 'finished';
      }
      room.updatedAt = Date.now();
      room.version += 1;
      sendJson(res, 200, room);
      return true;
    }
  }

  return false;
}

function isAllowedStaticPath(reqPath) {
  if (reqPath === '/index.html') return true;
  if (reqPath.startsWith('/styles/') || reqPath.startsWith('/src/')) {
    return !reqPath.split('/').some((seg) => seg.startsWith('.') && seg.length > 0);
  }
  return false;
}

async function serveStatic(res, url) {
  let reqPath;
  try {
    reqPath = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  if (reqPath === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (reqPath === '/') reqPath = '/index.html';
  const normalized = path.normalize(path.join(__dirname, reqPath));
  const relPath = path.relative(__dirname, normalized).replace(/\\/g, '/');
  if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath) || !isAllowedStaticPath('/' + relPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(normalized);
    if (!stat.isFile()) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const ext = path.extname(normalized).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(normalized);
    const noCache = ext === '.html' || ext === '.css' || ext === '.js' || ext === '.mjs';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': noCache ? 'no-store, no-cache, must-revalidate' : 'public, max-age=3600'
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, url);
      if (handled) return;
      sendJson(res, 404, { error: 'Unknown API endpoint' });
      return;
    }
    await serveStatic(res, url);
  } catch (err) {
    console.error('Server error:', err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal server error');
  }
});

await loadAuthDb();
server.listen(PORT, '0.0.0.0', () => {
  console.log(`AI8ball server running at http://localhost:${PORT}`);
});
