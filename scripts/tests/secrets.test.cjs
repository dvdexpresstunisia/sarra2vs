'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers.cjs');

// Les fausses clés sont fabriquées à l'exécution : ce fichier ne contient aucune clé qui ressemble à une vraie.
const A = (n) => 'A'.repeat(n);
const FAKE = {
  google: `AIza${A(35)}`,
  sk: `sk-${A(30)}`,
  skAnt: `sk-ant-api03-${A(40)}`,
  skHex: `sk_${'a1'.repeat(24)}`,
  gsk: `gsk_${A(30)}`,
  ghp: `ghp_${A(36)}`,
  pat: `github_pat_${A(30)}`,
  slack: `xoxb-${'1'.repeat(12)}-${A(12)}`,
  aws: `AKIA${'B'.repeat(16)}`,
  pem: ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '),
  enc: `enc:v1:${A(60)}`,
};

test('chaque famille de clés est détectée, avec la bonne règle', async () => {
  const { scanText } = await load('lib/secrets.mjs');
  const expect = { google: 'google', sk: 'sk', skAnt: 'sk', skHex: 'sk_hex', gsk: 'gsk', ghp: 'github', pat: 'github', slack: 'slack', aws: 'aws', pem: 'private-key', enc: 'enc-blob' };
  for (const [name, rule] of Object.entries(expect)) {
    const found = scanText(`const x = "${FAKE[name]}"; // ligne assez longue`);
    assert.ok(found.some((f) => f.rule === rule), `${name} doit déclencher ${rule} (trouvé : ${found.map((f) => f.rule)})`);
  }
});

test('les valeurs ne sont jamais recopiées en entier dans le résultat', async () => {
  const { scanText, scanFiles, formatFindings } = await load('lib/secrets.mjs');
  const text = `const key = "${FAKE.google}";\n`;
  const f = scanText(text)[0];
  assert.ok(!f.preview.includes(FAKE.google));
  assert.match(f.preview, /^AIza…\(39 car\.\)$/);
  const files = scanFiles(['a.js'], { read: () => Buffer.from(text), size: () => text.length });
  assert.ok(!formatFindings(files).includes(FAKE.google.slice(8)));
});

test('le numéro de ligne est correct, avec des fins de ligne Windows aussi', async () => {
  const { scanText } = await load('lib/secrets.mjs');
  const f = scanText(`ligne un assez longue pour passer\r\nligne deux assez longue pour passer\r\nconst k = "${FAKE.google}";\r\n`);
  assert.equal(f[0].line, 3);
});

test('le marqueur secret-scan:ignore écarte la ligne, et seulement elle', async () => {
  const { scanText } = await load('lib/secrets.mjs');
  const text = `const a = "${FAKE.google}"; // secret-scan:ignore\nconst b = "${FAKE.google}";\n`;
  const f = scanText(text);
  assert.equal(f.length, 1);
  assert.equal(f[0].line, 2);
});

test('règle générique : un vrai secret en dur est trouvé, un exemple ne l\'est pas', async () => {
  const { scanText } = await load('lib/secrets.mjs');
  assert.equal(scanText(`const config = { apiKey: "${'k9'.repeat(14)}" };`).length, 1);
  assert.equal(scanText(`password = '${'Zq7x'.repeat(8)}'`).length, 1);
  assert.equal(scanText(`const geminiApiKey = 'AIzaSyFAKE-GEMINI-KEY-0123456789';`).length, 0);
  assert.equal(scanText(`token: "your-token-goes-here-please-replace"`).length, 0);
});

test('pas de faux positifs sur du code ordinaire', async () => {
  const { scanText } = await load('lib/secrets.mjs');
  const code = [
    'const key = process.env.GEMINI_API_KEY || "";',
    "headers['x-goog-api-key'] = apiKey;",
    'const className = "task-list-item-container-wrapper-large";',
    'const SECRET_PREFIX = "enc:v1:";',
    'function maskToken(token) { return token.slice(0, 4) + "…"; }',
    'const risk-assessment-long-identifier-name = 1;',
    'const url = "https://example.com/very/long/path/that/goes/on/and/on";',
  ].join('\n');
  assert.deepEqual(scanText(code), []);
});

test('fichiers interdits : state.json, .env*, clés, journaux, userData', async () => {
  const { forbiddenReason } = await load('lib/secrets.mjs');
  for (const p of ['state.json', 'desktop/state.json', 'desktop\\state.json', 'desktop/state.json.bak', '.env', '.env.development', 'a/.env.local',
    'free-voice-api/data/keys.json', 'cert.pem', 'x/server.key', 'id_rsa', 'start.log', 'userData/mains/apps.json']) {
    assert.ok(forbiddenReason(p), `${p} doit être interdit`);
  }
  for (const p of ['.env.example', 'desktop/main.js', 'desktop/lib/state-store.js', 'free-voice-api/data/providers.json', 'README.md', 'tests/state.test.cjs']) {
    assert.equal(forbiddenReason(p), null, `${p} doit être autorisé`);
  }
});

test('scanFiles : interdit, trop gros, binaire ignoré, texte analysé', async () => {
  const { scanFiles } = await load('lib/secrets.mjs');
  const data = {
    'desktop/state.json': Buffer.from('{}'),
    'big.bin': Buffer.alloc(10),
    'img.png': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(FAKE.google)]),
    'src/leak.js': Buffer.from(`const k = "${FAKE.google}";`),
    'src/ok.js': Buffer.from('const a = 1;'),
  };
  const sizes = { ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])), 'big.bin': 80 * 1048576 };
  const out = scanFiles(Object.keys(data), { read: (f) => data[f], size: (f) => sizes[f], maxFileMb: 50 });
  const by = Object.fromEntries(out.map((f) => [f.file, f.kind]));
  assert.deepEqual(by, { 'desktop/state.json': 'interdit', 'big.bin': 'taille', 'src/leak.js': 'secret' });
});

test('scanFiles : un fichier de plus de 8 Mo n\'est pas lu mais reste sous la limite de taille', async () => {
  const { scanFiles } = await load('lib/secrets.mjs');
  let reads = 0;
  const out = scanFiles(['vendor/big.js'], { read: () => { reads++; return Buffer.from('x'); }, size: () => 20 * 1048576, maxFileMb: 50 });
  assert.equal(out.length, 0);
  assert.equal(reads, 0);
});
