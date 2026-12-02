'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmp, rm, write, makeProject, APP } = require('./helpers.cjs');

const baseEnv = { ...process.env, SARRA_TEST_DEPTH: '0' };
delete baseEnv.NODE_TEST_CONTEXT;
const KEY = `AIza${'Z'.repeat(35)}`;

function git(root, args, env = baseEnv) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Dépôt de démonstration avec le vrai hook branché. */
function makeRepo(root) {
  makeProject(root);
  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 't']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'core.hooksPath', 'scripts/hooks']);
  fs.chmodSync(path.join(root, 'scripts', 'hooks', 'pre-commit'), 0o755);
  git(root, ['add', '-A']);
  const first = git(root, ['commit', '-q', '-m', 'départ']);
  assert.equal(first.status, 0, first.out);
}

const commit = (root, env) => git(root, ['commit', '-q', '-m', 'essai'], env);
const count = (root) => Number(git(root, ['rev-list', '--count', 'HEAD']).out.trim());

test('commit normal : accepté', () => {
  const root = tmp('pc-ok');
  try {
    makeRepo(root);
    write(root, 'src/app.js', APP(2));
    git(root, ['add', '-A']);
    const r = commit(root);
    assert.equal(r.status, 0, r.out);
    assert.equal(count(root), 2);
  } finally { rm(root); }
});

test('une clé dans un fichier indexé : commit refusé, clé non affichée', () => {
  const root = tmp('pc-key');
  try {
    makeRepo(root);
    write(root, 'src/cle.js', `module.exports = "${KEY}";\n`);
    git(root, ['add', '-A']);
    const r = commit(root);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /Commit refusé/);
    assert.match(r.out, /src\/cle\.js:1/);
    assert.ok(!r.out.includes(KEY));
    assert.equal(count(root), 1);
  } finally { rm(root); }
});

test('state.json ajouté de force : commit refusé', () => {
  const root = tmp('pc-state');
  try {
    makeRepo(root);
    write(root, '.gitignore', 'state.json\n');
    write(root, 'desktop/state.json', '{"engines":{}}\n');
    git(root, ['add', '-f', 'desktop/state.json']);
    const r = commit(root);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /FICHIER INTERDIT\] desktop\/state\.json/);
  } finally { rm(root); }
});

test('.env.development, journal et clé privée sont refusés aussi', () => {
  const root = tmp('pc-more');
  try {
    makeRepo(root);
    write(root, '.env.development', 'A=1\n');
    write(root, 'start.log', 'rien\n');
    write(root, 'cert.pem', 'x\n');
    git(root, ['add', '-f', '.env.development', 'start.log', 'cert.pem']);
    const r = commit(root);
    assert.notEqual(r.status, 0);
    for (const f of ['.env.development', 'start.log', 'cert.pem']) assert.ok(r.out.includes(f), f);
  } finally { rm(root); }
});

test('c\'est l\'index qui compte : clé seulement dans la copie de travail = accepté ; clé indexée puis effacée du disque = refusé', () => {
  const root = tmp('pc-index');
  try {
    makeRepo(root);
    write(root, 'src/app.js', APP(2));
    git(root, ['add', 'src/app.js']);
    write(root, 'src/app.js', `module.exports = "${KEY}";\n`); // modif non indexée
    assert.equal(commit(root).status, 0, 'seul le contenu indexé est jugé');

    write(root, 'src/app.js', `module.exports = "${KEY}";\n`);
    git(root, ['add', 'src/app.js']);
    write(root, 'src/app.js', APP(3)); // le disque est propre, l'index non
    const r = commit(root);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /src\/app\.js:1/);
  } finally { rm(root); }
});

test('fichier JS qui ne compile pas : refusé, sauf --no-verify', () => {
  const root = tmp('pc-syntax');
  try {
    makeRepo(root);
    write(root, 'src/casse.js', 'const = ;\n');
    git(root, ['add', '-A']);
    const r = commit(root);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /ne compilent pas/);
    assert.match(r.out, /src\/casse\.js/);
    const bypass = git(root, ['commit', '-q', '--no-verify', '-m', 'forcé']);
    assert.equal(bypass.status, 0, bypass.out);
  } finally { rm(root); }
});

test('un fichier plus gros que SARRA_MAX_FILE_MB est refusé', () => {
  const root = tmp('pc-big');
  try {
    makeRepo(root);
    fs.writeFileSync(path.join(root, 'gros.dat'), Buffer.alloc(2 * 1048576, 1));
    git(root, ['add', '-A']);
    assert.equal(commit(root, { ...baseEnv, SARRA_MAX_FILE_MB: '1' }).status !== 0, true);
    const ok = commit(root, { ...baseEnv, SARRA_MAX_FILE_MB: '5' });
    assert.equal(ok.status, 0, ok.out);
  } finally { rm(root); }
});

test('SARRA_PRECOMMIT_TESTS=1 : les tests sont lancés et peuvent refuser le commit', () => {
  const root = tmp('pc-tests');
  try {
    makeRepo(root);
    write(root, 'src/app.js', APP(0)); // le test du projet exige version >= 1
    git(root, ['add', '-A']);
    const env = { ...baseEnv, SARRA_PRECOMMIT_TESTS: '1' };
    assert.equal(commit(root).status, 0, 'sans la variable, les tests ne tournent pas');

    write(root, 'src/x.js', 'module.exports = 1;\n');
    git(root, ['add', '-A']);
    const r = commit(root, env);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /Les tests échouent/);

    write(root, 'src/app.js', APP(5));
    git(root, ['add', '-A']);
    assert.equal(commit(root, env).status, 0);
  } finally { rm(root); }
});

test('la syntaxe n\'est vérifiée que pour les fichiers du commit', () => {
  const root = tmp('pc-scope');
  try {
    makeRepo(root);
    write(root, 'src/casse.js', 'const = ;\n'); // cassé mais pas indexé
    write(root, 'src/app.js', APP(2));
    git(root, ['add', 'src/app.js']);
    const r = commit(root);
    assert.equal(r.status, 0, r.out);
  } finally { rm(root); }
});
