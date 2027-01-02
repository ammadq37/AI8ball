import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STARTING_CHIPS } from '../src/data/catalog.js';
import { ProfileStore, encodeProfileBackup } from '../src/game/store.js';
import { AuthService } from '../src/game/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.resolve(__dirname, '../server.mjs');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); }
  };
}

test('AuthService local-vault fallback handles register, duplicate rejection, login, isolation, restore, and backup import', async () => {
  const storage = createMemoryStorage();
  const store = new ProfileStore();
  // Simulate static host (GitHub Pages) where /api/* returns 404
  const staticFetch = async () => ({ status: 404, ok: false, json: async () => ({}) });
  const auth = new AuthService({ store, storage, fetchImpl: staticFetch });

  // Register account 1 keeping guest progress
  store.cheatAddChips(250);
  const reg1 = await auth.register({ username: 'AlicePool', password: 'secret', keepGuestProgress: true });
  assert.equal(reg1.ok, true);
  assert.equal(reg1.mode, 'local');
  assert.equal(store.getChips(), STARTING_CHIPS + 250);
  assert.equal(auth.getState().isSignedIn, true);
  assert.equal(auth.getState().username, 'AlicePool');

  // Buy cue on account 1
  const buy = store.buyCue('rosewood-classic');
  assert.equal(buy.ok, true);
  assert.equal(store.getChips(), STARTING_CHIPS);

  // Duplicate username rejected (case-insensitive)
  const dup = await auth.register({ username: 'alicepool', password: 'otherpassword' });
  assert.equal(dup.ok, false);

  // Wrong password rejected
  await auth.logout();
  assert.equal(auth.getState().isSignedIn, false);
  const badLogin = await auth.login({ username: 'AlicePool', password: 'wrong' });
  assert.equal(badLogin.ok, false);

  // Second account starts fresh (isolated)
  const reg2 = await auth.register({ username: 'BobPool', password: 'bobpass', keepGuestProgress: false });
  assert.equal(reg2.ok, true);
  assert.equal(store.getChips(), STARTING_CHIPS);
  assert.equal(store.ownsCue('rosewood-classic'), false);

  // Session restore restores BobPool
  const freshStore = new ProfileStore();
  const freshAuth = new AuthService({ store: freshStore, storage, fetchImpl: staticFetch });
  const restored = await freshAuth.restoreSession();
  assert.equal(restored.ok, true);
  assert.equal(freshAuth.getState().username, 'BobPool');

  // Sign back into AlicePool and verify persisted cue & Chips
  await freshAuth.logout();
  const login1 = await freshAuth.login({ username: 'alicepool', password: 'secret' });
  assert.equal(login1.ok, true);
  assert.equal(freshStore.ownsCue('rosewood-classic'), true);
  assert.equal(freshStore.profile.equippedCueId, 'rosewood-classic');
  assert.equal(freshStore.getChips(), STARTING_CHIPS);

  // Backup import writes into signed-in account
  const backupCode = encodeProfileBackup({ ...freshStore.getSerializableProfile(), chips: 9999 });
  const imp = freshAuth.importBackupCode(backupCode);
  assert.equal(imp.ok, true);
  assert.equal(freshStore.getChips(), 9999);
});

async function startTempServer(dataDir, port) {
  const proc = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(port), AI8BALL_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timed out')), 5000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('running at')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });
  return proc;
}

test('server.mjs persists salted scrypt accounts, sessions, profiles, and blocks /data/accounts.json', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai8ball-auth-test-'));
  const port = 39000 + Math.floor(Math.random() * 1000);
  const baseUrl = `http://127.0.0.1:${port}`;
  let proc = null;

  try {
    proc = await startTempServer(tmpDir, port);

    // Register
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'CueMaster', password: 'password123' })
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    assert.ok(regData.token);
    assert.equal(regData.account.username, 'CueMaster');
    assert.equal(regData.profile.chips, STARTING_CHIPS);

    // Duplicate returns 409
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cuemaster', password: 'password123' })
    });
    assert.equal(dupRes.status, 409);

    // Profile update requires auth
    const unauthPut = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { chips: 1000 } })
    });
    assert.equal(unauthPut.status, 401);

    // Authorized profile update persists
    const putRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regData.token}`
      },
      body: JSON.stringify({
        profile: {
          ...regData.profile,
          chips: 4500,
          ownedCues: ['maple-house', 'ivory-crown'],
          equippedCueId: 'ivory-crown'
        }
      })
    });
    assert.equal(putRes.status, 200);

    // Verify accounts.json does not contain plaintext password
    const diskRaw = await fs.readFile(path.join(tmpDir, 'accounts.json'), 'utf8');
    assert.ok(!diskRaw.includes('password123'), 'Password must be scrypt-hashed, never stored in plaintext');

    // Static serving blocks data/accounts.json and server.mjs
    const dataReq = await fetch(`${baseUrl}/data/accounts.json`);
    assert.equal(dataReq.status, 403);
    const srvReq = await fetch(`${baseUrl}/server.mjs`);
    assert.equal(srvReq.status, 403);
    const htmlReq = await fetch(`${baseUrl}/`);
    assert.equal(htmlReq.status, 200);

    // Restart server and verify session + profile persist across restarts
    proc.kill('SIGTERM');
    await new Promise((r) => proc.once('exit', r));
    proc = await startTempServer(tmpDir, port);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regData.token}` }
    });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.account.username, 'CueMaster');
    assert.equal(meData.profile.chips, 4500);
    assert.equal(meData.profile.equippedCueId, 'ivory-crown');

    // Bad password returns 401
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'CueMaster', password: 'wrongpassword' })
    });
    assert.equal(badLogin.status, 401);

    // Logout revokes token
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regData.token}` }
    });
    assert.equal(logoutRes.status, 200);

    const meAfter = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regData.token}` }
    });
    assert.equal(meAfter.status, 401);
  } finally {
    if (proc && proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise((r) => proc.once('exit', r));
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
