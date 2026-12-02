'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tmp, rm, load, write, makeProject, APP } = require('./helpers.cjs');

const env = { ...process.env, SARRA_TEST_DEPTH: '0' };
const capture = () => { const lines = []; return { lines, log: (s = '') => lines.push(String(s)), text: () => lines.join('\n') }; };

async function run(root, extra = {}) {
  const { runChecks } = await load('test.mjs');
  const c = capture();
  const r = await runChecks({ root, env, log: c.log, ...extra });
  return { ...r, text: c.text() };
}

test('projet sain : syntaxe, secrets et tests passent, avec le nombre de tests', async () => {
  const root = tmp('runner-ok');
  try {
    makeProject(root);
    const r = await run(root);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /Syntaxe OK/);
    assert.match(r.text, /Secrets OK/);
    assert.match(r.text, /Tests OK — 1 tests/);
    assert.match(r.text, /TOUT EST VERT/);
    assert.equal(r.tests.pass, 1);
  } finally { rm(root); }
});

test('erreur de syntaxe : le fichier fautif est nommé', async () => {
  const root = tmp('runner-syntax');
  try {
    makeProject(root);
    write(root, 'src/casse.js', 'const a = ;\n');
    write(root, 'src/casse.mjs', 'export const = 1;\n');
    const r = await run(root);
    assert.equal(r.ok, false);
    assert.match(r.text, /Syntaxe ÉCHEC — 2 fichier/);
    assert.match(r.text, /src\/casse\.js/);
    assert.match(r.text, /src\/casse\.mjs/);
    assert.match(r.text, /ÇA NE PASSE PAS/);
  } finally { rm(root); }
});

test('scripts/syntax-ignore.txt écarte les chemins listés, et seulement eux', async () => {
  const root = tmp('runner-ignore');
  try {
    makeProject(root);
    write(root, 'web/gabarit.js', 'const a = {{ valeur }};\n'); // gabarit qui n'est pas du JS pur
    write(root, 'webextra/vrai-defaut.js', 'const = ;\n');
    let r = await run(root, { only: ['syntaxe'] });
    assert.match(r.text, /web\/gabarit\.js/);
    write(root, 'scripts/syntax-ignore.txt', '# gabarits\nweb/\n');
    r = await run(root, { only: ['syntaxe'] });
    assert.equal(r.ok, false);
    assert.ok(!r.text.includes('web/gabarit.js'), 'web/ est ignoré');
    assert.match(r.text, /webextra\/vrai-defaut\.js/, 'webextra/ n\'est pas couvert par le préfixe « web/ »');
  } finally { rm(root); }
});

test('dossiers vendor, node_modules et dist ne sont pas compilés', async () => {
  const root = tmp('runner-skip');
  try {
    makeProject(root);
    for (const d of ['vendor', 'node_modules/x', 'dist']) write(root, `${d}/casse.js`, 'const = ;\n');
    const r = await run(root, { only: ['syntaxe'] });
    assert.equal(r.ok, true, r.text);
  } finally { rm(root); }
});

test('une clé dans un fichier fait échouer, sans être affichée en entier', async () => {
  const root = tmp('runner-secret');
  try {
    makeProject(root);
    const key = `AIza${'Q'.repeat(35)}`;
    write(root, 'src/cle.js', `module.exports = "${key}";\n`);
    const r = await run(root);
    assert.equal(r.ok, false);
    assert.match(r.text, /Secrets ÉCHEC/);
    assert.match(r.text, /src\/cle\.js:1/);
    assert.ok(!r.text.includes(key));
  } finally { rm(root); }
});

test('un test qui échoue fait échouer, avec les compteurs', async () => {
  const root = tmp('runner-fail');
  try {
    makeProject(root);
    write(root, 'src/app.js', APP(0));
    const r = await run(root);
    assert.equal(r.ok, false);
    assert.match(r.text, /Tests ÉCHEC — 0 réussis, 1 échoués sur 1/);
  } finally { rm(root); }
});

test('--seulement ne lance que les étapes demandées, et --rapide saute scripts/tests', async () => {
  const root = tmp('runner-only');
  try {
    makeProject(root);
    write(root, 'src/casse.js', 'const = ;\n');
    let r = await run(root, { only: ['tests'] });
    assert.equal(r.ok, true, 'la syntaxe n\'est pas regardée');
    assert.ok(!/Syntaxe/.test(r.text));
    assert.match(r.text, /\[1\/1\] Tests OK/);

    write(root, 'src/casse.js', 'const a = 1;\n');
    write(root, 'scripts/tests/outils.test.cjs', "require('node:test')('rouge', () => { throw new Error('non'); });\n");
    r = await run(root, { only: ['tests'], rapide: true });
    assert.equal(r.ok, true, 'scripts/tests ignoré en mode rapide');
    r = await run(root, { only: ['tests'] });
    assert.equal(r.ok, false, 'sans --rapide, les tests des outils comptent');
  } finally { rm(root); }
});

test('aucun fichier de test : pas une erreur', async () => {
  const root = tmp('runner-none');
  try {
    write(root, 'package.json', '{}\n');
    write(root, 'a.js', 'module.exports = 1;\n');
    const r = await run(root, { only: ['tests'] });
    assert.equal(r.ok, true);
    assert.match(r.text, /aucun fichier de test/);
  } finally { rm(root); }
});

test('garde-fou : des tests lancés depuis des tests lancés depuis des tests s\'arrêtent', async () => {
  const root = tmp('runner-depth');
  try {
    makeProject(root);
    const { runChecks } = await load('test.mjs');
    const c = capture();
    const r = await runChecks({ root, env: { ...process.env, SARRA_TEST_DEPTH: '2' }, log: c.log });
    assert.equal(r.ok, false);
    assert.match(c.text(), /SARRA_TEST_DEPTH/);
  } finally { rm(root); }
});

test('en ligne de commande : code de sortie 0 si vert, 1 si rouge', async () => {
  const { spawnSync } = require('child_process');
  const path = require('path');
  const root = tmp('runner-cli');
  try {
    makeProject(root);
    const cli = () => spawnSync(process.execPath, [path.join(root, 'scripts', 'test.mjs')], { cwd: root, encoding: 'utf8', env });
    assert.equal(cli().status, 0);
    write(root, 'src/app.js', APP(0));
    const bad = cli();
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /ÇA NE PASSE PAS/);
  } finally { rm(root); }
});
