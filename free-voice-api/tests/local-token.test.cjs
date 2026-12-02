'use strict';

/**
 * Tests du jeton local de /api/auto-key (phase 0, critère : « /api/auto-key refuse un appel sans jeton »).
 * Lancer :  node --test free-voice-api/tests
 * Le test de bout en bout démarre le vrai server.js sur un port libre, avec un dossier de données jetable.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const { ensureLocalToken, verifyLocalToken, isLocalHostHeader, TOKEN_FILE } = require(path.join(ROOT, 'lib', 'local-token.js'));

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `fva-${name}-`));

test('ensureLocalToken : crée un jeton de 64 caractères, le garde, remplace un fichier invalide', () => {
  const dir = tmp('token');
  try {
    const first = ensureLocalToken(dir);
    assert.match(first, /^[a-f0-9]{64}$/);
    assert.equal(ensureLocalToken(dir), first, 'stable d\'un démarrage à l\'autre');
    fs.writeFileSync(path.join(dir, TOKEN_FILE), 'corrompu');
    const replaced = ensureLocalToken(dir);
    assert.match(replaced, /^[a-f0-9]{64}$/);
    assert.notEqual(replaced, first);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(dir, TOKEN_FILE)).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyLocalToken : égalité stricte, jamais vrai pour un jeton vide ou de longueur différente', () => {
  const t = 'ab'.repeat(32);
  assert.equal(verifyLocalToken(t, t), true);
  assert.equal(verifyLocalToken(t.slice(1), t), false);
  assert.equal(verifyLocalToken(`${t}0`, t), false);
  assert.equal(verifyLocalToken('', ''), false);
  assert.equal(verifyLocalToken(undefined, t), false);
  assert.equal(verifyLocalToken(t, ''), false);
});

test('isLocalHostHeader : seul le routeur lui-même est accepté (anti DNS rebinding)', () => {
  assert.equal(isLocalHostHeader('127.0.0.1:3000', 3000), true);
  assert.equal(isLocalHostHeader('localhost:3000', 3000), true);
  assert.equal(isLocalHostHeader('LOCALHOST:3000', 3000), true);
  assert.equal(isLocalHostHeader('[::1]:3000', 3000), true);
  assert.equal(isLocalHostHeader('evil.example:3000', 3000), false);
  assert.equal(isLocalHostHeader('127.0.0.1.evil.example:3000', 3000), false);
  assert.equal(isLocalHostHeader('127.0.0.1:3001', 3000), false);
  assert.equal(isLocalHostHeader(undefined, 3000), false);
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

const request = (port, headers = {}, urlPath = '/api/auto-key') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      let json = null;
      try { json = JSON.parse(body); } catch { /* pas du JSON */ }
      resolve({ status: res.statusCode, json, body });
    });
  });
  req.on('error', reject);
  req.end();
});

test('server.js de bout en bout : /api/auto-key exige le jeton, le bon Host et aucun Origin', async () => {
  const dataDir = tmp('data');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', FVA_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });

  try {
    // Attend que le serveur réponde (jusqu'à ~8 s).
    let up = false;
    for (let i = 0; i < 80 && !up; i += 1) {
      try { up = (await request(port, {}, '/api/health')).status === 200; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.ok(up, `le serveur n'a pas démarré :\n${log}`);

    const token = fs.readFileSync(path.join(dataDir, TOKEN_FILE), 'utf8').trim();
    assert.match(token, /^[a-f0-9]{64}$/);

    const none = await request(port);
    assert.equal(none.status, 401, 'sans jeton');
    assert.ok(!none.body.includes('fva_live_'), 'aucune clé dans la réponse refusée');

    assert.equal((await request(port, { 'x-sarra-local-token': 'x'.repeat(64) })).status, 401, 'mauvais jeton');
    assert.equal((await request(port, { 'x-sarra-local-token': token, Origin: 'https://evil.example' })).status, 401, 'avec Origin');
    assert.equal((await request(port, { 'x-sarra-local-token': token, Host: `evil.example:${port}` })).status, 401, 'mauvais Host');

    const ok = await request(port, { 'x-sarra-local-token': token });
    assert.equal(ok.status, 200, 'bon jeton');
    assert.equal(ok.json.ok, true);
    assert.match(ok.json.key, /^fva_live_/);

    assert.equal((await request(port, {}, '/api/health')).status, 200, 'le reste du tableau de bord ne change pas');
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
