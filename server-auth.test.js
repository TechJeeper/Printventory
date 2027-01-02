#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const { createServerAuth, isAllowedOrigin } = require('./server-auth');

const PASSWORD = 'correct horse';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-auth-'));
let counter = 0;
const servers = [];

async function start({ env = {}, filePath, now } = {}) {
  const file = filePath || path.join(root, String(++counter), 'server-auth.json');
  const auth = createServerAuth({ filePath: file, env, now, loginPagePath: path.join(__dirname, 'login.html') });
  const app = express();
  auth.register(app);
  app.all('*', (req, res) => res.send('SECRET'));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (url, { method = 'GET', headers = {}, body } = {}) => fetch(base + url, {
    method, redirect: 'manual',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body && JSON.stringify(body)
  });
  const post = (url, body, headers) => call(url, { method: 'POST', body: body || {}, headers });
  const login = async (password = PASSWORD) => cookieOf(await post('/api/auth/login', { password }));
  return { auth, file, base, call, post, login };
}

function cookieOf(res) {
  const header = res.headers.get('set-cookie');
  return header ? { Cookie: header.split(';')[0] } : null;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('everything is open when no password is set', async () => {
  const s = await start();
  assert.strictEqual(await (await s.call('/api/file/x')).text(), 'SECRET');
  assert.strictEqual(s.auth.checkUpgrade({ headers: {} }).ok, true);
});

test('a password locks pages, files, MCP, and odd spellings of public paths', async () => {
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD } });
  for (const url of ['/', '/api/file/%2Fetc%2Fpasswd', '/api/download/x', '/mcp', '/MCP', '/renderer.js', '/logo.png/..%2frenderer.js', '//logo.png', '/api/auth/token']) {
    const res = await s.call(url);
    assert.strictEqual(res.status, 401, url);
    assert.ok(!(await res.text()).includes('SECRET'), url);
  }
  assert.strictEqual((await s.call('/logo.png', { method: 'POST' })).status, 401);
  assert.strictEqual((await s.call('/logo.png')).status, 200);
  const page = await s.call('/?a=1', { headers: { Accept: 'text/html' } });
  assert.strictEqual(page.status, 302);
  assert.strictEqual(page.headers.get('location'), '/login?next=%2F%3Fa%3D1');
  assert.strictEqual(s.auth.checkUpgrade({ headers: {} }).status, 401);
});

test('signing in unlocks HTTP and WebSocket; logging out revokes the cookie, also after a restart', async () => {
  const env = { PRINTVENTORY_PASSWORD: PASSWORD };
  const s = await start({ env });
  assert.strictEqual(await s.login('wrong'), null);
  const cookie = await s.login();
  const other = await s.login();
  const upgrade = { headers: { cookie: cookie.Cookie } };
  assert.strictEqual((await s.call('/', { headers: cookie })).status, 200);
  assert.ok(s.auth.checkUpgrade(upgrade).ok);
  const again = await start({ env, filePath: s.file });
  assert.strictEqual((await again.call('/', { headers: cookie })).status, 200);

  const revoked = [];
  s.auth.onRevoked((id) => revoked.push(id));
  const { id } = s.auth.checkUpgrade(upgrade).session;
  await s.post('/api/auth/logout', {}, cookie);
  assert.deepStrictEqual(revoked, [id]);
  assert.strictEqual((await s.call('/', { headers: cookie })).status, 401);
  assert.strictEqual((await s.call('/', { headers: other })).status, 200);
  const later = await start({ env, filePath: s.file });
  assert.strictEqual((await later.call('/', { headers: cookie })).status, 401);
});

test('tampered and expired sessions are refused', async () => {
  let time = Date.now();
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD }, now: () => time });
  const cookie = await s.login();
  const [id, expires, signature] = cookie.Cookie.split('.');
  const forged = { Cookie: `${id}.${Number(expires) + 1}.${signature}` };
  assert.strictEqual((await s.call('/', { headers: forged })).status, 401);
  time += 31 * 24 * 60 * 60 * 1000;
  assert.strictEqual((await s.call('/', { headers: cookie })).status, 401);
});

test('password can be set, changed and turned off, ending old sessions', async () => {
  const s = await start();
  assert.strictEqual((await s.post('/api/auth/password', { newPassword: 'short' })).status, 400);
  const first = cookieOf(await s.post('/api/auth/password', { newPassword: PASSWORD }));
  assert.strictEqual((await s.call('/')).status, 401);
  assert.strictEqual((await s.call('/', { headers: first })).status, 200);
  assert.ok(!fs.readFileSync(s.file, 'utf8').includes(PASSWORD));
  assert.strictEqual((await s.post('/api/auth/password', { newPassword: 'another one' })).status, 401);
  assert.strictEqual((await s.post('/api/auth/password', { newPassword: 'another one', currentPassword: 'bad' }, first)).status, 401);
  const second = cookieOf(await s.post('/api/auth/password', { newPassword: 'another one', currentPassword: PASSWORD }, first));
  assert.strictEqual((await s.call('/', { headers: first })).status, 401);
  assert.strictEqual((await s.call('/', { headers: second })).status, 200);
  assert.strictEqual((await s.post('/api/auth/password', { disable: true, currentPassword: 'another one' }, second)).status, 200);
  assert.strictEqual((await s.call('/')).status, 200);
});

test('the environment password overrides the saved one', async () => {
  const s = await start();
  const saved = cookieOf(await s.post('/api/auth/password', { newPassword: PASSWORD }));
  const env = await start({ filePath: s.file, env: { PRINTVENTORY_PASSWORD: 'from-env-1' } });
  assert.strictEqual((await env.call('/', { headers: saved })).status, 401);
  assert.strictEqual(await env.login(PASSWORD), null);
  const cookie = await env.login('from-env-1');
  assert.ok(cookie);
  assert.strictEqual((await env.post('/api/auth/password', { newPassword: 'whatever1' }, cookie)).status, 409);
});

test('API token opens the API but not pages or account settings', async () => {
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD } });
  const cookie = await s.login();
  const { token } = await (await s.post('/api/auth/token', {}, cookie)).json();
  const bearer = { Authorization: `Bearer ${token}` };
  assert.ok(!fs.readFileSync(s.file, 'utf8').includes(token));
  assert.strictEqual((await s.post('/mcp', {}, bearer)).status, 200);
  assert.strictEqual((await s.call('/api/file/x', { headers: bearer })).status, 200);
  assert.strictEqual((await s.call('/mcp', { headers: { Authorization: 'Bearer nope' } })).status, 401);
  assert.strictEqual((await s.call('/', { headers: bearer })).status, 401);
  assert.strictEqual((await s.post('/api/auth/token', {}, bearer)).status, 401);
  await s.post('/api/auth/token', { revoke: true }, cookie);
  assert.strictEqual((await s.post('/mcp', {}, bearer)).status, 401);
});

test('MCP accepts X-API-Key and the password', async () => {
  const s = await start({ env: { PRINTVENTORY_API_TOKEN: 'an-env-token-123456' } });
  const cookie = cookieOf(await s.post('/api/auth/password', { newPassword: PASSWORD }));
  const basic = (password) => ({ Authorization: 'Basic ' + Buffer.from('anyone:' + password).toString('base64') });
  assert.strictEqual((await s.post('/mcp', {}, { 'X-API-Key': 'an-env-token-123456' })).status, 200);
  assert.strictEqual((await s.post('/mcp', {}, { 'X-API-Key': 'wrong' })).status, 401);
  assert.strictEqual((await s.post('/mcp', {}, basic(PASSWORD))).status, 200);
  assert.strictEqual((await s.post('/mcp', {}, basic('wrong'))).status, 401);
  // Once verified, a busy client is not mistaken for someone guessing.
  const busy = await Promise.all(Array.from({ length: 30 }, () => s.post('/mcp', {}, basic(PASSWORD))));
  assert.ok(busy.every((r) => r.status === 200));
  assert.strictEqual((await s.call('/', { headers: basic(PASSWORD) })).status, 401);
  assert.strictEqual((await s.post('/api/auth/token', {}, basic(PASSWORD))).status, 401);
  await s.post('/api/auth/password', { newPassword: 'changed-pass', currentPassword: PASSWORD }, cookie);
  assert.strictEqual((await s.post('/mcp', {}, basic(PASSWORD))).status, 401);
  assert.strictEqual((await s.post('/mcp', {}, basic('changed-pass'))).status, 200);
});

test('password guesses through MCP are limited, and a right guess stays hidden while blocked', async () => {
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD } });
  const basic = (password) => ({ Authorization: 'Basic ' + Buffer.from(':' + password).toString('base64') });
  assert.strictEqual((await s.post('/mcp', {}, basic(PASSWORD))).status, 200);
  const results = await Promise.all(Array.from({ length: 12 }, () => s.post('/mcp', {}, basic('bad'))));
  assert.strictEqual(results.filter((r) => r.status === 429).length, 2);
  assert.strictEqual((await s.post('/mcp', {}, basic(PASSWORD))).status, 429);
});

test('a slicer ticket downloads only its own files, until it expires', async () => {
  let time = Date.now();
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD }, now: () => time });
  const cookie = await s.login();
  const file = '/models/a b.zip::part.stl';
  assert.strictEqual((await s.post('/api/auth/slicer-ticket', { filePaths: [file] })).status, 401);
  const { ticket } = await (await s.post('/api/auth/slicer-ticket', { filePaths: [file] }, cookie)).json();
  const headers = { 'X-Printventory-Ticket': ticket };
  const url = '/api/download/' + encodeURIComponent(file);
  assert.strictEqual((await s.call(url, { headers })).status, 200);
  assert.strictEqual((await s.call('/api/download/%2Fetc%2Fpasswd', { headers })).status, 401);
  assert.strictEqual((await s.call('/api/file/' + encodeURIComponent(file), { headers })).status, 401);
  time += 16 * 60 * 1000;
  assert.strictEqual((await s.call(url, { headers })).status, 401);
});

test('repeated wrong passwords are limited, including parallel guesses', async () => {
  let time = Date.now();
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD }, now: () => time });
  const results = await Promise.all(Array.from({ length: 15 }, () => s.post('/api/auth/login', { password: 'bad' })));
  assert.strictEqual(results.filter((r) => r.status === 401).length, 10);
  assert.strictEqual(results.filter((r) => r.status === 429).length, 5);
  // A made-up forwarding header must not reset the count.
  assert.strictEqual((await s.post('/api/auth/login', { password: PASSWORD }, { 'X-Forwarded-For': '1.2.3.4' })).status, 429);
  time += 6 * 60 * 1000;
  assert.ok(await s.login());
});

test('another website cannot use the auth API or open a WebSocket', async () => {
  const s = await start();
  const evil = { Origin: 'http://evil.example' };
  assert.strictEqual((await s.post('/api/auth/password', { newPassword: PASSWORD }, evil)).status, 403);
  assert.strictEqual(s.auth.checkUpgrade({ headers: { origin: 'http://evil.example', host: 'nas:5000' } }).status, 403);
  const check = (headers, allowed) => isAllowedOrigin({ headers }, allowed);
  assert.ok(check({ origin: 'http://nas:5000', host: 'nas:5000' }));
  assert.ok(check({ origin: 'https://pv.example', host: 'pv.example:443' }));
  assert.ok(check({ origin: 'https://pv.example', host: 'app:5000', 'x-forwarded-host': 'pv.example' }));
  assert.ok(check({ origin: 'https://pv.example', host: 'app:5000' }, ['https://pv.example']));
  assert.ok(check({ origin: 'https://pv.example', host: 'app:5000', 'sec-fetch-site': 'same-origin' }));
  assert.ok(!check({ origin: 'https://pv.example', host: 'app:5000' }));
  assert.ok(!check({ origin: 'http://nas:8080', host: 'nas:5000' }));
  assert.ok(!check({ origin: 'null', host: 'nas:5000' }));
});

test('cookie is HttpOnly, and Secure only over HTTPS', async () => {
  const s = await start({ env: { PRINTVENTORY_PASSWORD: PASSWORD } });
  const plain = (await s.post('/api/auth/login', { password: PASSWORD })).headers.get('set-cookie');
  assert.ok(/HttpOnly/.test(plain) && /SameSite=Lax/.test(plain) && !/Secure/.test(plain));
  const tls = (await s.post('/api/auth/login', { password: PASSWORD }, { 'X-Forwarded-Proto': 'https' })).headers.get('set-cookie');
  assert.ok(/; Secure/.test(tls));
});

test('bad configuration stops the server instead of leaving it open', async () => {
  const dir = path.join(root, 'bad');
  fs.mkdirSync(dir);
  const filePath = path.join(dir, 'server-auth.json');
  const make = (env) => () => createServerAuth({ filePath, env });
  assert.throws(make({ PRINTVENTORY_PASSWORD_FILE: path.join(dir, 'missing') }), /Could not read PRINTVENTORY_PASSWORD_FILE/);
  const secret = path.join(dir, 'secret');
  fs.writeFileSync(secret, '\n');
  assert.throws(make({ PRINTVENTORY_PASSWORD_FILE: secret }), /is empty/);
  assert.throws(make({ PRINTVENTORY_API_TOKEN: 'short' }), /at least 16/);
  fs.writeFileSync(secret, PASSWORD + '\n');
  const s = await start({ env: { PRINTVENTORY_PASSWORD_FILE: secret } });
  assert.ok(await s.login());
  fs.writeFileSync(filePath, '{broken');
  assert.throws(make({}), /damaged/);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('ok ' + name);
    } catch (err) {
      console.error('FAIL ' + name + ':', err.stack);
      process.exitCode = 1;
    }
  }
  servers.forEach((server) => { server.closeAllConnections(); server.close(); });
  fs.rmSync(root, { recursive: true, force: true });
})();
