import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY_BYTES = 1024 * 512;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 1000 * 60 * 60 * 12;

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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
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
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return true;
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    pruneExpiredRooms();
    sendJson(res, 200, { ok: true, activeRooms: rooms.size });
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

async function serveStatic(res, url) {
  let reqPath = decodeURIComponent(url.pathname);
  if (reqPath === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (reqPath === '/') reqPath = '/index.html';
  const normalized = path.normalize(path.join(__dirname, reqPath));
  if (!normalized.startsWith(__dirname)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(normalized);
    const filePath = stat.isDirectory() ? path.join(normalized, 'index.html') : normalized;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(filePath);
    const noCache = ext === '.html' || ext === '.css' || ext === '.js' || ext === '.mjs';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': noCache ? 'no-store, no-cache, must-revalidate' : 'public, max-age=3600'
    });
    res.end(data);
  } catch {
    if (!path.extname(reqPath)) {
      try {
        const indexData = await fs.readFile(path.join(__dirname, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(indexData);
        return;
      } catch {
        // fall through to 404
      }
    }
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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`AI8ball server running at http://localhost:${PORT}`);
});
