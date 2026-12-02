'use strict';

/**
 * Tests de la phase 0 (cahier des charges Sarra V2.2, §9 et §10).
 * Lancer :  node --test desktop/tests
 * Aucun besoin d'Electron : les modules testés n'en dépendent pas
 * (screen-vision.js est chargé avec un faux module `electron`).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');

const LIB = path.join(__dirname, '..', 'lib');
const { resolveStaticPath, isDeniedRelative } = require(path.join(LIB, 'static-guard.js'));
const { createTypingGuard } = require(path.join(LIB, 'typing-guard.js'));
const { StateStore, SECRET_PREFIX } = require(path.join(LIB, 'state-store.js'));
const unifiedApi = require(path.join(LIB, 'unified-api.js'));

const silent = { warn() {}, error() {}, log() {} };
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `sarra-${name}-`));

/* ------------------------------------------------------------------------ */
/* Serveur statique : critère « /desktop//state.json n'est pas servi »       */
/* ------------------------------------------------------------------------ */

test('static-guard : refuse toutes les variantes de state.json, journaux, .git et secrets', () => {
  const root = path.resolve('/srv/sarra');
  const denied = [
    '/desktop/state.json',
    '/desktop//state.json',
    '/desktop/./state.json',
    '/Desktop/State.json',
    '/DESKTOP/STATE.JSON',
    '/desktop/state.json.',
    '/desktop/state.json%20',
    '/desktop/state.json::$DATA',
    '/desktop/state.json.corrupt-1795',
    '/desktop/state.json.tmp-4242',
    '/desktop/%73tate.json',
    '/desktop/..%2fdesktop/state.json',
    '/desktop%5cstate.json',
    '/start.log',
    '/desktop/tts-host.log',
    '/model-test.log',
    '/boot.log',
    '/.git/config',
    '/.GIT/HEAD',
    '/.env.development',
    '/free-voice-api/data/keys.json',
    '/free-voice-api/data/providers.json',
    '/free-voice-api/data/.secret',
    '/something/.local-token',
    '/../etc/passwd',
    '/%2e%2e/%2e%2e/etc/passwd',
    '/desktop/%00state.json'
  ];
  for (const url of denied) {
    const res = resolveStaticPath(root, url);
    assert.equal(res.ok, false, `devrait être refusé : ${url}`);
  }
});

test('static-guard : sert les fichiers normaux, y compris la page principale accentuée', () => {
  const root = path.resolve('/srv/sarra');
  const allowed = [
    '/' + encodeURI('Sarra — avatar VRM & lipsync avancé.html'),
    '/desktop/shell.html',
    '/desktop/settings-panel.html',
    '/avatar-core/index.js',
    '/audio/lipsync.js',
    '/sarra7.vrm'
  ];
  for (const url of allowed) {
    const res = resolveStaticPath(root, url);
    assert.equal(res.ok, true, `devrait être servi : ${url}`);
    assert.ok(res.filePath.startsWith(root + path.sep), `reste dans la racine : ${res.filePath}`);
  }
  assert.equal(resolveStaticPath(root, '/%E0%A4%A').status, 400, 'URL mal encodée -> 400');
});

test('static-guard : isDeniedRelative ne confond pas un nom voisin avec un secret', () => {
  assert.equal(isDeniedRelative('desktop/state-ia.test.js'), false);
  assert.equal(isDeniedRelative('desktop/lib/state-store.js'), false);
  assert.equal(isDeniedRelative('audio/catalog.js'), false);
  assert.equal(isDeniedRelative('desktop/state.json'), true);
});

test('static-guard : de bout en bout sur un vrai serveur HTTP (chemins bruts)', async () => {
  const root = tmp('static');
  fs.mkdirSync(path.join(root, 'desktop'));
  fs.writeFileSync(path.join(root, 'desktop', 'state.json'), '{"geminiApiKey":"AIza-SECRET"}');
  fs.writeFileSync(path.join(root, 'desktop', 'shell.html'), '<h1>ok</h1>');
  fs.writeFileSync(path.join(root, 'start.log'), 'AIza-SECRET dans un journal');

  const server = http.createServer((req, res) => {
    const resolved = resolveStaticPath(root, new URL(req.url, 'http://127.0.0.1').pathname);
    if (!resolved.ok) return res.writeHead(resolved.status).end('refused');
    fs.readFile(resolved.filePath, (err, data) => (err ? res.writeHead(404).end('nf') : res.writeHead(200).end(data)));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const get = (rawPath) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: rawPath }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });

  try {
    assert.equal((await get('/desktop/shell.html')).status, 200);
    for (const attack of ['/desktop/state.json', '/desktop//state.json', '/Desktop/STATE.json', '/desktop/state.json.', '/start.log']) {
      const res = await get(attack);
      assert.notEqual(res.status, 200, `${attack} ne doit pas être servi`);
      assert.ok(!res.body.includes('AIza-SECRET'), `${attack} ne doit rien divulguer`);
    }
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------------ */
/* Saisie dans une autre application                                         */
/* ------------------------------------------------------------------------ */

function makeGuard({ answer = true, confirmImpl } = {}) {
  const calls = { confirm: [], typed: [], waits: [] };
  const guard = createTypingGuard({
    confirm: confirmImpl || (async (req) => { calls.confirm.push(req); return answer; }),
    typeText: { typeIntoActiveField: async (text, opts) => { calls.typed.push({ text, opts }); return { ok: true, typedChars: text.length }; } },
    sleep: async (ms) => { calls.waits.push(ms); }
  });
  return { guard, calls };
}

test('typing-guard : rien n\'est tapé sans accord, et l\'accord vient de la confirmation', async () => {
  const { guard, calls } = makeGuard({ answer: false });
  const res = await guard.guardedType('bonjour', { source: 'live' });
  assert.equal(res.ok, false);
  assert.equal(res.declined, true);
  assert.equal(calls.typed.length, 0);
  assert.deepEqual(calls.confirm, [{ text: 'bonjour', source: 'live' }]);
});

test('typing-guard : après accord, Entrée n\'est jamais envoyée', async () => {
  const { guard, calls } = makeGuard({ answer: true });
  const res = await guard.guardedType('bonjour', { source: 'chat' });
  assert.equal(res.ok, true);
  assert.deepEqual(calls.typed, [{ text: 'bonjour', opts: { pressEnter: false } }]);
  assert.deepEqual(calls.waits, [250], 'attend que le focus revienne à la fenêtre cible');
});

test('typing-guard : un accord truthy mais non booléen, une erreur ou un refus = pas de saisie', async () => {
  for (const impl of [async () => 'oui', async () => 1, async () => { throw new Error('boom'); }, async () => undefined]) {
    const { guard, calls } = makeGuard({ confirmImpl: impl });
    const res = await guard.guardedType('x', { source: 'live' });
    assert.equal(res.ok, false);
    assert.equal(calls.typed.length, 0);
  }
});

test('typing-guard : une seule confirmation à la fois, texte vide ou trop long refusés', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { guard, calls } = makeGuard({ confirmImpl: async () => { await gate; return true; } });

  const first = guard.guardedType('premier', { source: 'live' });
  const second = await guard.guardedType('deuxième', { source: 'live' });
  assert.equal(second.ok, false);
  assert.equal(second.busy, true);
  release();
  assert.equal((await first).ok, true);
  assert.equal(calls.typed.length, 1);
  assert.equal(calls.typed[0].text, 'premier');

  const { guard: g2, calls: c2 } = makeGuard();
  assert.equal((await g2.guardedType('   ')).ok, false);
  assert.equal((await g2.guardedType('a'.repeat(5001))).ok, false);
  assert.equal(c2.confirm.length, 0, 'pas de boîte de dialogue pour une saisie invalide');
});

test('le modèle ne connaît plus pressEnter (schéma Live et consigne)', () => {
  const { composeLiveInstruction } = require(path.join(LIB, 'live-instruction.js'));
  const text = composeLiveInstruction({ state: { avatarName: 'Sarra', userName: 'Test' } });
  assert.ok(text.includes('type_text'));
  assert.ok(!/pressEnter/.test(text), 'la consigne ne mentionne plus pressEnter');
  const liveSource = fs.readFileSync(path.join(__dirname, '..', 'live.js'), 'utf8');
  assert.ok(!/pressEnter/.test(liveSource), 'le schéma de l\'outil n\'a plus de pressEnter');
});

test('main.js : aucun appel direct à typeIntoActiveField, plus de DENY, plus de capture automatique', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.equal((main.match(/typeText\.typeIntoActiveField\(/g) || []).length, 0);
  assert.ok(!/\bDENY\b/.test(main), 'ancienne liste DENY supprimée');
  assert.ok(!/screenVision\.isEnabled\(\)/.test(main), 'plus de capture déclenchée par le réglage global');
  assert.match(main, /wantsScreen = payload\.includeScreen === true/);
  assert.match(main, /secretCodec:/);
});

/* ------------------------------------------------------------------------ */
/* Capture d'écran : critère « dix messages, aucune capture »                */
/* ------------------------------------------------------------------------ */

test('screen-vision : désactivée par défaut', () => {
  const realLoad = Module._load;
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return { desktopCapturer: {}, screen: {} };
    return realLoad.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve(path.join(LIB, 'screen-vision.js'))];
    const sv = require(path.join(LIB, 'screen-vision.js'));
    assert.equal(sv.isEnabled(), false);
    assert.equal(sv.getStatus().enabled, false);
  } finally {
    Module._load = realLoad;
  }
});

/* ------------------------------------------------------------------------ */
/* Clés API : critère « state.json ne contient plus de clé »                 */
/* ------------------------------------------------------------------------ */

// Faux codec réversible (pas du vrai chiffrement : sert à vérifier la plomberie).
const fakeCodec = (available = true) => ({
  isAvailable: () => available,
  encrypt: (s) => Buffer.from(`ENC(${s})`, 'utf8').toString('base64'),
  decrypt: (b64) => {
    const raw = Buffer.from(b64, 'base64').toString('utf8');
    if (!raw.startsWith('ENC(')) throw new Error('bloc invalide');
    return raw.slice(4, -1);
  }
});

const KEYS = { geminiApiKey: 'AIzaSyFAKE-GEMINI-KEY-0123456789', unifiedApiKey: 'fva_live_FAKEUNIFIED0123456789' };

test('state-store : les clés ne sont jamais écrites en clair quand un codec est fourni', async () => {
  const dir = tmp('state');
  try {
    const store = new StateStore({ dir, logger: silent, secretCodec: fakeCodec() });
    store.load();
    store.patch(KEYS);
    await store.saveNow();

    const onDisk = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    assert.ok(!onDisk.includes(KEYS.geminiApiKey), 'clé Gemini absente du fichier');
    assert.ok(!onDisk.includes(KEYS.unifiedApiKey), 'clé unifiée absente du fichier');
    const parsed = JSON.parse(onDisk);
    assert.ok(parsed.geminiApiKey.startsWith(SECRET_PREFIX));
    assert.ok(parsed.unifiedApiKey.startsWith(SECRET_PREFIX));

    // Rechargement : les clés reviennent en mémoire.
    const again = new StateStore({ dir, logger: silent, secretCodec: fakeCodec() });
    again.load();
    assert.equal(again.state.geminiApiKey, KEYS.geminiApiKey);
    assert.equal(again.state.unifiedApiKey, KEYS.unifiedApiKey);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state-store : un ancien state.json en clair est migré dès le premier chargement', async () => {
  const dir = tmp('migrate');
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ avatarName: 'Sarra', ...KEYS }));
    const store = new StateStore({ dir, logger: silent, secretCodec: fakeCodec() });
    store.load();
    assert.equal(store.state.geminiApiKey, KEYS.geminiApiKey, 'la clé reste utilisable');
    await store.saveNow();
    const onDisk = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    assert.ok(!onDisk.includes(KEYS.geminiApiKey));
    assert.ok(!onDisk.includes(KEYS.unifiedApiKey));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state-store : chiffrement indisponible = clés gardées en mémoire, rien en clair sur le disque', async () => {
  const dir = tmp('nocrypto');
  const warnings = [];
  try {
    const store = new StateStore({ dir, logger: { ...silent, warn: (m) => warnings.push(m) }, secretCodec: fakeCodec(false) });
    store.load();
    store.patch(KEYS);
    await store.saveNow();
    const onDisk = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    assert.ok(!onDisk.includes(KEYS.geminiApiKey));
    assert.ok(!onDisk.includes(KEYS.unifiedApiKey));
    assert.equal(store.state.geminiApiKey, KEYS.geminiApiKey, 'la session en cours garde sa clé');
    assert.equal(warnings.filter((w) => /chiffrement indisponible/.test(w)).length, 1, 'un seul avertissement');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state-store : une valeur chiffrée illisible devient une clé vide, sans planter', () => {
  const dir = tmp('corrupt');
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ geminiApiKey: `${SECRET_PREFIX}@@pas-du-base64@@`, unifiedApiKey: '' }));
    const store = new StateStore({ dir, logger: silent, secretCodec: fakeCodec() });
    store.load();
    assert.equal(store.state.geminiApiKey, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state-store : sans codec, comportement historique inchangé (scripts et tests hors Electron)', async () => {
  const dir = tmp('legacy');
  try {
    const store = new StateStore({ dir, logger: silent });
    store.load();
    store.patch({ geminiApiKey: KEYS.geminiApiKey });
    await store.saveNow();
    assert.ok(fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes(KEYS.geminiApiKey));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state-store : la vue masquée cache aussi la clé unifiée', () => {
  const store = new StateStore({ dir: tmp('redact'), logger: silent });
  store.state = { ...store.state, ...KEYS };
  const view = store.redacted();
  assert.equal(view.geminiApiKey, '***');
  assert.equal(view.unifiedApiKey, '***');
  assert.equal(view.hasUnifiedKey, true);
  assert.ok(!JSON.stringify(view).includes(KEYS.unifiedApiKey));
});

/* ------------------------------------------------------------------------ */
/* Clé Gemini hors de l'URL                                                  */
/* ------------------------------------------------------------------------ */

test('gemini.generateVisionReply : la clé est dans un en-tête, pas dans l\'URL', async () => {
  const gemini = require(path.join(LIB, 'gemini.js'));
  const realFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, init) => {
    seen = { url: String(url), headers: init.headers };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
  };
  try {
    const out = await gemini.generateVisionReply({ state: { geminiApiKey: KEYS.geminiApiKey }, image: 'AAAA', prompt: 'test' });
    assert.equal(out.text, 'ok');
    assert.ok(!seen.url.includes(KEYS.geminiApiKey), 'clé absente de l\'URL');
    assert.ok(!/[?&]key=/.test(seen.url));
    assert.equal(seen.headers['x-goog-api-key'], KEYS.geminiApiKey);
  } finally {
    global.fetch = realFetch;
  }
});

/* ------------------------------------------------------------------------ */
/* Jeton local du routeur (côté application de bureau)                       */
/* ------------------------------------------------------------------------ */

test('unified-api : dossier de données du routeur, lecture du jeton, boucle locale', () => {
  assert.equal(unifiedApi.routerDataDir({ FVA_DATA_DIR: 'X:\\data' }, 'win32', 'C:\\Users\\u'), 'X:\\data');
  assert.equal(unifiedApi.routerDataDir({ APPDATA: '/AppData' }, 'win32', '/home/u'), path.join('/AppData', 'Sarra-Free-Voice-API'));
  assert.equal(unifiedApi.routerDataDir({}, 'linux', '/home/u'), path.join('/home/u', '.sarra-free-voice-api'));

  const dir = tmp('token');
  try {
    assert.equal(unifiedApi.readRouterLocalToken(dir), '', 'fichier absent');
    fs.writeFileSync(path.join(dir, '.local-token'), 'pas-un-jeton');
    assert.equal(unifiedApi.readRouterLocalToken(dir), '', 'format invalide');
    const good = 'a1'.repeat(32);
    fs.writeFileSync(path.join(dir, '.local-token'), `${good}\n`);
    assert.equal(unifiedApi.readRouterLocalToken(dir), good);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  for (const ok of ['http://127.0.0.1:3000', 'http://localhost:3000', 'http://[::1]:3000', '', undefined]) {
    assert.equal(unifiedApi.isLoopbackUrl(ok), true, `local : ${ok}`);
  }
  for (const bad of ['https://api.exemple.com', 'http://127.0.0.1.evil.com:3000', 'http://192.168.1.20:3000', 'http://localhost.evil.com']) {
    assert.equal(unifiedApi.isLoopbackUrl(bad), false, `distant : ${bad}`);
  }
});
