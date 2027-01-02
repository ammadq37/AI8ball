import { defaultProfile, sanitizeProfile, decodeProfileBackup, store as defaultStore } from './store.js';

export const ACCOUNTS_STORAGE_KEY = 'ai8ball_accounts_v1';
export const SESSION_STORAGE_KEY = 'ai8ball_active_session_v1';

const USERNAME_RE = /^[a-zA-Z0-9 _-]+$/;
const SAVE_BURST_MS = 100;
const SAVE_DEBOUNCE_MS = 160;

export function validateCredentialsInput(username, password) {
  const cleanName = String(username || '').trim();
  if (cleanName.length < 3 || cleanName.length > 20 || !USERNAME_RE.test(cleanName)) {
    return { ok: false, error: 'Username must be 3–20 characters (letters, numbers, spaces, _ or -).' };
  }
  const pass = String(password ?? '');
  if (pass.length < 4 || pass.length > 72) {
    return { ok: false, error: 'Password must be between 4 and 72 characters.' };
  }
  return { ok: true, username: cleanName, usernameKey: cleanName.toLowerCase(), password: pass };
}

function getDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore inaccessible storage
  }
  return null;
}

function randomSaltHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Pure-JS fallback only used when crypto.subtle is unavailable (e.g., insecure LAN origins)
function fallbackHashHex(text) {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  let h3 = 0x9e3779b9 ^ text.length;
  let h4 = 0x85ebca6b ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
    h3 = Math.imul(h3 ^ (ch + i), 2246822507);
    h4 = Math.imul(h4 ^ (ch * 31), 3266489909);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909);
  h4 = Math.imul(h4 ^ (h4 >>> 16), 2246822507) ^ Math.imul(h3 ^ (h3 >>> 13), 3266489909);
  return [h1, h2, h3, h4].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

async function hashLocalPassword(password, salt) {
  const input = `${salt}:${password}`;
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const data = new TextEncoder().encode(input);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `fb_${fallbackHashHex(input)}`;
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export class AuthService {
  constructor({ store = defaultStore, storage = getDefaultStorage(), fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
    this.store = store;
    this.storage = storage;
    this.fetchImpl = fetchImpl;
    this.listeners = new Set();
    this.currentUser = null; // { mode: 'server' | 'local', username, usernameKey, token?, createdAt? }
    this.syncStatus = 'idle'; // 'idle' | 'saving' | 'synced' | 'local' | 'error'
    this.pendingProfile = null;
    this.debounceTimer = null;
    this.lastServerWriteAt = 0;
    this.inFlightSave = null;
  }

  getState() {
    return {
      isSignedIn: Boolean(this.currentUser),
      username: this.currentUser?.username || null,
      mode: this.currentUser?.mode || null,
      syncStatus: this.currentUser ? this.syncStatus : 'idle',
      createdAt: this.currentUser?.createdAt || null
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    const state = this.getState();
    for (const fn of this.listeners) {
      fn(state);
    }
  }

  readJsonStorage(key, fallback) {
    if (!this.storage) return fallback;
    try {
      const raw = this.storage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  writeJsonStorage(key, value) {
    if (!this.storage) return;
    try {
      if (value === null) {
        this.storage.removeItem(key);
      } else {
        this.storage.setItem(key, JSON.stringify(value));
      }
    } catch {
      // ignore quota/private mode errors
    }
  }

  readLocalAccounts() {
    const parsed = this.readJsonStorage(ACCOUNTS_STORAGE_KEY, {});
    return parsed && typeof parsed === 'object' ? parsed : {};
  }

  saveLocalAccounts(accounts) {
    this.writeJsonStorage(ACCOUNTS_STORAGE_KEY, accounts);
  }

  buildInitialProfile(username, keepGuestProgress) {
    if (keepGuestProgress) {
      const current = this.store.getSerializableProfile();
      const playerName = current.playerName && current.playerName !== 'Player 1' ? current.playerName : username;
      return sanitizeProfile({ ...current, playerName });
    }
    return sanitizeProfile({ ...defaultProfile(), playerName: username });
  }

  activateSession(session, profile) {
    this.currentUser = session;
    this.syncStatus = session.mode === 'server' ? 'synced' : 'local';
    this.writeJsonStorage(SESSION_STORAGE_KEY, {
      mode: session.mode,
      username: session.username,
      usernameKey: session.usernameKey,
      ...(session.token ? { token: session.token } : {})
    });
    this.store.setPersistenceHandler((nextProfile) => {
      this.saveActiveProfile(nextProfile);
    });
    this.store.hydrateProfile(profile);
    this.emit();
  }

  clearSession() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingProfile = null;
    this.currentUser = null;
    this.syncStatus = 'idle';
    this.writeJsonStorage(SESSION_STORAGE_KEY, null);
    this.store.loadGuestProfile();
    this.emit();
  }

  async callServer(url, options = {}) {
    if (typeof this.fetchImpl !== 'function') {
      return { unavailable: true };
    }
    try {
      const res = await this.fetchImpl(url, options);
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        return { unavailable: true };
      }
      const contentType = res.headers?.get?.('content-type') || '';
      if (!res.ok && !contentType.toLowerCase().includes('application/json')) {
        return { unavailable: true };
      }
      const data = await res.json().catch(() => ({}));
      return { unavailable: false, ok: res.ok, status: res.status, data };
    } catch {
      return { unavailable: true };
    }
  }

  async register({ username, password, keepGuestProgress = true } = {}) {
    const check = validateCredentialsInput(username, password);
    if (!check.ok) return { ok: false, error: check.error };

    const initialProfile = this.buildInitialProfile(check.username, keepGuestProgress);
    const serverRes = await this.callServer('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: check.username,
        password: check.password,
        profile: initialProfile
      })
    });

    if (!serverRes.unavailable) {
      if (!serverRes.ok) {
        return { ok: false, error: serverRes.data?.error || 'Could not create account.' };
      }
      const { token, account, profile } = serverRes.data;
      this.activateSession(
        {
          mode: 'server',
          username: account.username,
          usernameKey: account.username.toLowerCase(),
          token,
          createdAt: account.createdAt
        },
        profile
      );
      return { ok: true, mode: 'server', account };
    }

    // Fallback to local browser vault for static hosting (e.g. GitHub Pages)
    const accounts = this.readLocalAccounts();
    if (accounts[check.usernameKey]) {
      return { ok: false, error: 'That username is already taken.' };
    }
    const salt = randomSaltHex(16);
    const passwordHash = await hashLocalPassword(check.password, salt);
    const now = Date.now();
    accounts[check.usernameKey] = {
      username: check.username,
      salt,
      passwordHash,
      createdAt: now,
      updatedAt: now,
      profile: initialProfile
    };
    this.saveLocalAccounts(accounts);
    this.activateSession(
      {
        mode: 'local',
        username: check.username,
        usernameKey: check.usernameKey,
        createdAt: now
      },
      initialProfile
    );
    return { ok: true, mode: 'local', account: { username: check.username, createdAt: now } };
  }

  async login({ username, password } = {}) {
    const cleanName = String(username || '').trim();
    const pass = String(password ?? '');
    if (!cleanName || !pass) {
      return { ok: false, error: 'Enter both your username and password.' };
    }
    const usernameKey = cleanName.toLowerCase();

    const serverRes = await this.callServer('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cleanName, password: pass })
    });

    if (!serverRes.unavailable) {
      if (!serverRes.ok) {
        return { ok: false, error: serverRes.data?.error || 'Invalid username or password.' };
      }
      const { token, account, profile } = serverRes.data;
      this.activateSession(
        {
          mode: 'server',
          username: account.username,
          usernameKey: account.username.toLowerCase(),
          token,
          createdAt: account.createdAt
        },
        profile
      );
      return { ok: true, mode: 'server', account };
    }

    // Fallback to local browser vault for static hosting
    const accounts = this.readLocalAccounts();
    const acct = accounts[usernameKey];
    if (!acct) {
      return { ok: false, error: 'Invalid username or password.' };
    }
    const candidate = await hashLocalPassword(pass, acct.salt);
    if (!timingSafeHexEqual(candidate, acct.passwordHash)) {
      return { ok: false, error: 'Invalid username or password.' };
    }
    this.activateSession(
      {
        mode: 'local',
        username: acct.username,
        usernameKey,
        createdAt: acct.createdAt
      },
      acct.profile
    );
    return { ok: true, mode: 'local', account: { username: acct.username, createdAt: acct.createdAt } };
  }

  async restoreSession() {
    const saved = this.readJsonStorage(SESSION_STORAGE_KEY, null);
    if (!saved || typeof saved !== 'object') {
      return { ok: false, mode: null };
    }

    if (saved.mode === 'server' && saved.token) {
      const serverRes = await this.callServer('/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${saved.token}` },
        cache: 'no-store'
      });
      if (!serverRes.unavailable) {
        if (serverRes.ok && serverRes.data?.account && serverRes.data?.profile) {
          const { account, profile } = serverRes.data;
          this.activateSession(
            {
              mode: 'server',
              username: account.username,
              usernameKey: account.username.toLowerCase(),
              token: saved.token,
              createdAt: account.createdAt
            },
            profile
          );
          return { ok: true, mode: 'server', account };
        }
        if (serverRes.status === 401) {
          this.writeJsonStorage(SESSION_STORAGE_KEY, null);
        }
        return { ok: false, mode: 'server' };
      }
      return { ok: false, mode: 'server' };
    }

    if (saved.mode === 'local' && saved.usernameKey) {
      const accounts = this.readLocalAccounts();
      const acct = accounts[saved.usernameKey];
      if (!acct) {
        this.writeJsonStorage(SESSION_STORAGE_KEY, null);
        return { ok: false, mode: 'local' };
      }
      this.activateSession(
        {
          mode: 'local',
          username: acct.username,
          usernameKey: saved.usernameKey,
          createdAt: acct.createdAt
        },
        acct.profile
      );
      return { ok: true, mode: 'local', account: { username: acct.username, createdAt: acct.createdAt } };
    }

    this.writeJsonStorage(SESSION_STORAGE_KEY, null);
    return { ok: false, mode: null };
  }

  saveActiveProfile(profile, { immediate = false } = {}) {
    if (!this.currentUser) return;
    const clean = sanitizeProfile(profile);

    if (this.currentUser.mode === 'local') {
      const accounts = this.readLocalAccounts();
      const acct = accounts[this.currentUser.usernameKey];
      if (acct) {
        acct.profile = clean;
        acct.updatedAt = Date.now();
        this.saveLocalAccounts(accounts);
        this.syncStatus = 'local';
        this.emit();
      }
      return;
    }

    // Server mode: send immediately unless rapid burst calls arrive within 100ms
    this.pendingProfile = clean;
    this.syncStatus = 'saving';
    this.emit();

    const now = Date.now();
    if (immediate || (now - this.lastServerWriteAt > SAVE_BURST_MS && !this.debounceTimer)) {
      this.flushPendingSave();
      return;
    }

    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.flushPendingSave();
    }, SAVE_DEBOUNCE_MS);
  }

  async flushPendingSave() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (!this.currentUser || this.currentUser.mode !== 'server' || !this.pendingProfile) {
      if (this.inFlightSave) await this.inFlightSave;
      return;
    }
    const token = this.currentUser.token;
    const payload = this.pendingProfile;
    this.pendingProfile = null;
    this.lastServerWriteAt = Date.now();

    const sendPromise = this.callServer('/api/auth/profile', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ profile: payload }),
      keepalive: true
    }).then((res) => {
      if (!this.currentUser || this.currentUser.token !== token) return;
      if (res.unavailable || !res.ok) {
        this.syncStatus = 'error';
      } else if (!this.pendingProfile) {
        this.syncStatus = 'synced';
      }
      this.emit();
    });

    this.inFlightSave = sendPromise;
    await sendPromise;
    if (this.inFlightSave === sendPromise) {
      this.inFlightSave = null;
    }
    if (this.pendingProfile) {
      await this.flushPendingSave();
    }
  }

  async logout() {
    await this.flushPendingSave();
    if (this.currentUser?.mode === 'server' && this.currentUser.token) {
      await this.callServer('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.currentUser.token}` }
      });
    }
    this.clearSession();
    return { ok: true };
  }

  importBackupCode(rawCode) {
    const decoded = decodeProfileBackup(rawCode);
    this.store.hydrateProfile(decoded);
    this.store.save();
    return { ok: true, profile: decoded };
  }
}

export const authService = new AuthService();
