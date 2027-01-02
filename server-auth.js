'use strict';

/**
 * Optional password / API token protection for server and Docker mode.
 *
 * Off until a password is set (PRINTVENTORY_PASSWORD, PRINTVENTORY_PASSWORD_FILE, or the UI).
 * Secrets live in their own file beside the database, not in the settings table: get-setting
 * returns any key, save-setting logs values, and restoring a backup must not change the password.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');

const COOKIE_NAME = 'printventory_session';
const TICKET_HEADER = 'x-printventory-ticket';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const TICKET_MS = 15 * 60 * 1000;
const MAX_TICKETS = 1000;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 1024;
const MIN_ENV_TOKEN_LENGTH = 16;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const MAX_TRACKED_CLIENTS = 10000;
const WS_CLOSE_UNAUTHORIZED = 4401;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// Everything else needs a session. Exact paths only, so encoded or nested variants stay locked.
const PUBLIC_FILES = new Set([
  '/manifest.webmanifest', '/favicon.ico', '/logo.png',
  '/pwa-icon-192.png', '/pwa-icon-512.png', '/apple-touch-icon.png'
]);

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPasswordHash(password, stored) {
  const [scheme, salt, expected] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const key = await scrypt(password, Buffer.from(salt, 'base64'));
  const want = Buffer.from(expected, 'base64');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}

/** NAME, or the contents of the file named by NAME_FILE (Docker secrets). Throws rather than run unprotected. */
function readEnvSecret(env, name) {
  const direct = env[name];
  if (direct != null && direct !== '') return String(direct);
  const file = String(env[`${name}_FILE`] || '').trim();
  if (!file) return null;
  let value;
  try {
    value = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch (err) {
    throw new Error(`Could not read ${name}_FILE (${file}): ${err.code || err.message}`);
  }
  if (!value) throw new Error(`${name}_FILE (${file}) is empty`);
  return value;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  });
  return out;
}

function firstHeader(req, name) {
  return String((req.headers && req.headers[name]) || '').split(',')[0].trim();
}

function parseAllowedOrigins(value) {
  return String(value || '').split(/[\s,;]+/).filter(Boolean).map((entry) => {
    try { return new URL(entry).origin; } catch (_) { return ''; }
  }).filter(Boolean);
}

/**
 * True unless a browser says the request came from another website.
 * Requests without an Origin header are not from a web page (scripts, native clients).
 */
function isAllowedOrigin(req, allowedOrigins = []) {
  const origin = firstHeader(req, 'origin');
  if (!origin) return true;
  // Set by the browser itself; covers HTTPS proxies that rewrite Host.
  if (firstHeader(req, 'sec-fetch-site') === 'same-origin') return true;
  let url;
  try { url = new URL(origin); } catch (_) { return false; }
  // Older Printventory extensions connect from their own origin.
  if (url.protocol === 'chrome-extension:' || url.protocol === 'moz-extension:') return true;
  if (allowedOrigins.includes(url.origin)) return true;
  // Parsing both with the same scheme drops default ports the same way.
  return [firstHeader(req, 'host'), firstHeader(req, 'x-forwarded-host')].some((host) => {
    if (!host) return false;
    try { return new URL(`${url.protocol}//${host}`).host === url.host; } catch (_) { return false; }
  });
}

function createServerAuth({ filePath, env = process.env, now = Date.now, loginPagePath } = {}) {
  const envPassword = readEnvSecret(env, 'PRINTVENTORY_PASSWORD');
  const envToken = readEnvSecret(env, 'PRINTVENTORY_API_TOKEN');
  if (envToken && envToken.length < MIN_ENV_TOKEN_LENGTH) {
    throw new Error(`PRINTVENTORY_API_TOKEN must be at least ${MIN_ENV_TOKEN_LENGTH} characters`);
  }
  const allowedOrigins = parseAllowedOrigins(env.PRINTVENTORY_ALLOWED_ORIGINS);
  const trustProxy = env.PRINTVENTORY_TRUST_PROXY === '1' || env.PRINTVENTORY_TRUST_PROXY === 'true';

  const tickets = new Map();
  const attempts = new Map();
  const revokeListeners = new Set();
  let verifiedPassword = null; // keyed digest of the last good Basic password, so clients skip the slow hash
  let state = loadState();

  function loadState() {
    let raw;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return { secret: crypto.randomBytes(32).toString('base64'), revoked: {} };
      throw new Error(`Could not read ${filePath}: ${err.message}`);
    }
    // The server start script resets permissions on the data directory.
    try { fs.chmodSync(filePath, 0o600); } catch (_) { /* not supported on every filesystem */ }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) { /* reported below */ }
    if (!parsed || typeof parsed.secret !== 'string' || !parsed.secret) {
      // Starting with no password here would silently unlock the server.
      throw new Error(`${filePath} is damaged. Delete it to reset the saved password and API token.`);
    }
    parsed.revoked = parsed.revoked && typeof parsed.revoked === 'object' ? parsed.revoked : {};
    return parsed;
  }

  function saveState(next) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(temp, filePath);
    state = next;
  }

  if (envPassword && !fs.existsSync(filePath)) saveState(state); // keep sessions valid across restarts

  function isEnabled() {
    return !!(envPassword || state.passwordHash);
  }

  // Part of the signing key, so changing the password ends every session.
  function signingKey() {
    const password = envPassword ? `env:${envPassword}` : `saved:${state.passwordHash}`;
    return crypto.createHmac('sha256', Buffer.from(state.secret, 'base64')).update(password).digest();
  }

  function sign(payload) {
    return crypto.createHmac('sha256', signingKey()).update(payload).digest('base64url');
  }

  function createSession() {
    const payload = `${crypto.randomBytes(16).toString('base64url')}.${now() + SESSION_MS}`;
    return `${payload}.${sign(payload)}`;
  }

  function readSession(req) {
    const value = parseCookies(req.headers && req.headers.cookie)[COOKIE_NAME];
    const parts = String(value || '').split('.');
    if (parts.length !== 3) return null;
    const [id, expires, signature] = parts;
    if (!safeEqual(signature, sign(`${id}.${expires}`))) return null;
    const expiresAt = Number(expires);
    if (!(expiresAt > now()) || Object.prototype.hasOwnProperty.call(state.revoked, id)) return null;
    return { id, expiresAt };
  }

  function revokeSession(session) {
    const revoked = {};
    for (const [id, expiresAt] of Object.entries(state.revoked)) {
      if (expiresAt > now()) revoked[id] = expiresAt;
    }
    revoked[session.id] = session.expiresAt;
    saveState({ ...state, revoked });
    notifyRevoked(session.id);
  }

  /** sessionId null means every session. */
  function notifyRevoked(sessionId) {
    revokeListeners.forEach((listener) => listener(sessionId));
  }

  async function checkPassword(password) {
    if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD_LENGTH) return false;
    if (envPassword) return safeEqual(password, envPassword);
    return verifyPasswordHash(password, state.passwordHash);
  }

  function hasApiToken() {
    return !!(envToken || state.tokenHash);
  }

  function checkBearer(req) {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(String((req.headers && req.headers.authorization) || ''));
    const token = match ? match[1] : String((req.headers && req.headers['x-api-key']) || '').trim();
    if (!token) return false;
    if (envToken) return safeEqual(token, envToken);
    return !!state.tokenHash && safeEqual(sha256(token).toString('base64'), state.tokenHash);
  }

  /** Password from "Authorization: Basic", for clients that cannot use a token. Any user name works. */
  function readBasicPassword(req) {
    const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(String((req.headers && req.headers.authorization) || ''));
    if (!match) return null;
    const text = Buffer.from(match[1], 'base64').toString('utf8');
    const colon = text.indexOf(':');
    return colon < 0 ? null : text.slice(colon + 1);
  }

  /** Like requirePassword, for a password sent with every request. */
  async function requireBasicPassword(req, res, password) {
    const entry = attempts.get(clientKey(req));
    const blocked = !!entry && entry.resetAt > now() && entry.count >= LOGIN_MAX_ATTEMPTS;
    // A blocked client must not learn that a guess was right, so the shortcut is skipped.
    if (!blocked && verifiedPassword && safeEqual(sign(`basic:${password}`), verifiedPassword)) return true;
    if (!(await requirePassword(req, res, password))) return false;
    verifiedPassword = sign(`basic:${password}`);
    return true;
  }

  function createTicket(filePaths) {
    for (const [id, ticket] of tickets) {
      if (ticket.expiresAt <= now() || tickets.size >= MAX_TICKETS) tickets.delete(id);
      else break; // insertion order is expiry order
    }
    const id = crypto.randomBytes(24).toString('base64url');
    tickets.set(id, { expiresAt: now() + TICKET_MS, files: new Set(filePaths) });
    return id;
  }

  /** A ticket lets the slicer helper, which has no cookie, download the named files only. */
  function checkTicket(req) {
    const ticket = tickets.get(String((req.headers && req.headers[TICKET_HEADER]) || ''));
    if (!ticket || ticket.expiresAt <= now() || req.method !== 'GET') return false;
    const prefix = '/api/download/';
    if (!req.path.startsWith(prefix)) return false;
    try {
      return ticket.files.has(decodeURIComponent(req.path.slice(prefix.length)));
    } catch (_) {
      return false;
    }
  }

  function clientKey(req) {
    return (trustProxy && firstHeader(req, 'x-forwarded-for')) || (req.socket && req.socket.remoteAddress) || 'unknown';
  }

  /** Counts the attempt before the slow hash runs, so parallel guesses cannot slip past. Returns seconds to wait, or 0. */
  function takeLoginAttempt(key) {
    let entry = attempts.get(key);
    if (!entry || entry.resetAt <= now()) {
      attempts.delete(key);
      while (attempts.size >= MAX_TRACKED_CLIENTS) attempts.delete(attempts.keys().next().value);
      entry = { count: 0, resetAt: now() + LOGIN_WINDOW_MS };
      attempts.set(key, entry);
    }
    if (entry.count >= LOGIN_MAX_ATTEMPTS) return Math.max(1, Math.ceil((entry.resetAt - now()) / 1000));
    entry.count += 1;
    return 0;
  }

  /** Checks a submitted password with rate limiting. Sends the error response itself when it fails. */
  async function requirePassword(req, res, password) {
    const key = clientKey(req);
    const wait = takeLoginAttempt(key);
    if (wait) {
      res.set('Retry-After', String(wait));
      res.status(429).json({ error: `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute(s).` });
      return false;
    }
    if (!(await checkPassword(password))) {
      console.warn('[Auth] Wrong password from', key);
      res.status(401).json({ error: 'Wrong password' });
      return false;
    }
    attempts.delete(key);
    return true;
  }

  function isHttps(req) {
    return !!(req.socket && req.socket.encrypted) || firstHeader(req, 'x-forwarded-proto') === 'https';
  }

  function setSessionCookie(req, res, value) {
    res.append('Set-Cookie', [
      `${COOKIE_NAME}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax',
      `Max-Age=${value ? Math.floor(SESSION_MS / 1000) : 0}`
    ].concat(isHttps(req) ? 'Secure' : []).join('; '));
  }

  function getStatus(req) {
    const enabled = isEnabled();
    const authenticated = !enabled || !!readSession(req);
    const status = { enabled, authenticated };
    if (authenticated) {
      Object.assign(status, {
        passwordFromEnv: !!envPassword,
        tokenFromEnv: !!envToken,
        hasApiToken: hasApiToken(),
        https: isHttps(req),
        minPasswordLength: MIN_PASSWORD_LENGTH
      });
    }
    return status;
  }

  /** Register before every other route. */
  function register(expressApp) {
    const json = express.json({ limit: '1mb' });
    const route = (handler) => async (req, res) => {
      try {
        await handler(req, res, req.body && typeof req.body === 'object' ? req.body : {});
      } catch (err) {
        console.error('[Auth] Request failed:', err.message);
        if (!res.headersSent) res.status(500).json({ error: 'Could not save the change. Check the server log.' });
      }
    };

    expressApp.use('/api/auth', (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      // Another website must not be able to set a password or sign someone out.
      if (!isAllowedOrigin(req, allowedOrigins)) return res.status(403).json({ error: 'Origin not allowed' });
      next();
    });

    expressApp.get('/api/auth/status', (req, res) => res.json(getStatus(req)));

    expressApp.post('/api/auth/login', json, route(async (req, res, body) => {
      if (!isEnabled()) return res.json({ success: true });
      if (!(await requirePassword(req, res, body.password))) return;
      setSessionCookie(req, res, createSession());
      res.json({ success: true });
    }));

    expressApp.post('/api/auth/logout', route(async (req, res) => {
      const session = isEnabled() && readSession(req);
      setSessionCookie(req, res, '');
      if (session) revokeSession(session);
      res.json({ success: true });
    }));

    expressApp.get('/login', (req, res) => {
      if (!isEnabled() || readSession(req)) return res.redirect('/');
      res.set('Cache-Control', 'no-store');
      res.set('X-Frame-Options', 'DENY');
      res.sendFile(loginPagePath);
    });

    expressApp.use(async (req, res, next) => {
      if (!isEnabled() || readSession(req)) return next();
      if ((req.method === 'GET' || req.method === 'HEAD') && PUBLIC_FILES.has(req.path)) return next();
      const isApi = /^\/(mcp|api)(\/|$)/i.test(req.path);
      // Managing the password and tokens needs a signed-in person, not a client credential.
      if (isApi && !/^\/api\/auth(\/|$)/i.test(req.path)) {
        if (checkBearer(req) || checkTicket(req)) return next();
        const password = readBasicPassword(req);
        if (password !== null) {
          let allowed = false;
          try {
            allowed = await requireBasicPassword(req, res, password);
          } catch (err) {
            console.error('[Auth] Request failed:', err.message);
            if (!res.headersSent) res.status(500).json({ error: 'Could not check the password' });
          }
          return allowed ? next() : undefined;
        }
      }
      res.set('Cache-Control', 'no-store');
      if (!isApi && req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
        return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
      }
      if (isApi) res.set('WWW-Authenticate', 'Bearer realm="Printventory"');
      res.status(401).json({ error: 'Sign in required' });
    });

    // Routes below need a session whenever a password is set.

    expressApp.post('/api/auth/password', json, route(async (req, res, body) => {
      if (envPassword) {
        return res.status(409).json({ error: 'The password is set by PRINTVENTORY_PASSWORD on the server.' });
      }
      const next = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (next && (next.length < MIN_PASSWORD_LENGTH || next.length > MAX_PASSWORD_LENGTH)) {
        return res.status(400).json({ error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` });
      }
      if (!next && body.disable !== true) return res.status(400).json({ error: 'Enter a new password.' });
      const before = state.passwordHash;
      if (isEnabled() && !(await requirePassword(req, res, body.currentPassword))) return;
      const passwordHash = next ? await hashPassword(next) : undefined;
      // Hashing is slow: someone else may have set a password in the meantime.
      if (state.passwordHash !== before) {
        return res.status(409).json({ error: 'The password was just changed elsewhere. Reload and try again.' });
      }
      saveState({ ...state, passwordHash, revoked: {} });
      tickets.clear();
      setSessionCookie(req, res, next ? createSession() : '');
      // After the reply, so this browser has its new cookie before its socket drops.
      res.once('finish', () => setTimeout(() => notifyRevoked(null), 500).unref());
      console.log(next ? '[Auth] Password changed' : '[Auth] Password protection turned off');
      res.json({ success: true });
    }));

    expressApp.post('/api/auth/token', json, route(async (req, res, body) => {
      if (envToken) {
        return res.status(409).json({ error: 'The API token is set by PRINTVENTORY_API_TOKEN on the server.' });
      }
      if (!isEnabled()) return res.status(400).json({ error: 'Set a password first.' });
      if (body.revoke === true) {
        saveState({ ...state, tokenHash: undefined });
        return res.json({ success: true });
      }
      const token = `pv_${crypto.randomBytes(32).toString('base64url')}`;
      saveState({ ...state, tokenHash: sha256(token).toString('base64') });
      res.json({ success: true, token });
    }));

    expressApp.post('/api/auth/slicer-ticket', json, route(async (req, res, body) => {
      if (!isEnabled()) return res.json({ ticket: null });
      const files = Array.isArray(body.filePaths) ? body.filePaths.filter((f) => typeof f === 'string' && f) : [];
      if (!files.length) return res.status(400).json({ error: 'No files' });
      res.json({ ticket: createTicket(files) });
    }));
  }

  /** For the WebSocket server's verifyClient. */
  function checkUpgrade(req) {
    if (!isAllowedOrigin(req, allowedOrigins)) return { ok: false, status: 403 };
    if (!isEnabled()) return { ok: true, session: null };
    const session = readSession(req);
    return session ? { ok: true, session } : { ok: false, status: 401 };
  }

  function logStartupState() {
    if (!isEnabled()) {
      console.warn('[Auth] No password set: anyone who can reach this port has full control. Set PRINTVENTORY_PASSWORD or use Settings → Password & API Token.');
      if (hasApiToken()) console.warn('[Auth] The API token has no effect until a password is set.');
      return;
    }
    console.log(`[Auth] Password required (set by ${envPassword ? 'environment' : 'settings'}); API token ${hasApiToken() ? 'set' : 'not set'}.`);
  }

  return {
    isEnabled,
    register,
    checkUpgrade,
    logStartupState,
    onRevoked(listener) {
      revokeListeners.add(listener);
      return () => revokeListeners.delete(listener);
    }
  };
}

module.exports = {
  COOKIE_NAME,
  TICKET_HEADER,
  WS_CLOSE_UNAUTHORIZED,
  createServerAuth,
  isAllowedOrigin,
  parseAllowedOrigins
};
