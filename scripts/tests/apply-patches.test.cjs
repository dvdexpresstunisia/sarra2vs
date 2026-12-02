'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmp, rm, load, write, read, exists, makeProject, makePatch, APP } = require('./helpers.cjs');

const env = { ...process.env, SARRA_TEST_DEPTH: '0' };
delete env.NODE_TEST_CONTEXT;
const KEY = `AIza${'Y'.repeat(35)}`;

const git = (root, args) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
};
const subjects = (root) => git(root, ['log', '--format=%s']).out.split('\n').filter(Boolean);
const head = (root) => git(root, ['rev-parse', 'HEAD']).out;
const clean = (root) => git(root, ['status', '--porcelain']).out === '';

// Les patchs du projet de démonstration (noms connus du script, donc appliqués dans cet ordre).
const P0 = 'sarra2-phase0.patch';
const P0B = 'sarra2-phase0b-fin.patch';
const P1 = 'sarra2-phase1-broker.patch';
const patchP0 = () => makePatch([
  { path: 'src/app.js', old: APP(1), neu: APP(2) },
  { path: 'src/p0.js', old: null, neu: 'module.exports = "p0";\n' },
]);
const patchP0B = () => makePatch([{ path: 'src/app.js', old: APP(2), neu: APP(3) }]);
const patchRouge = () => makePatch([
  { path: 'src/app.js', old: APP(3), neu: APP(0) },
  { path: 'src/nouveau.js', old: null, neu: 'module.exports = 1;\n' },
]);
const patchNeuf = (rel = 'src/extra.js') => makePatch([{ path: rel, old: null, neu: 'module.exports = "extra";\n' }]);

async function setup({ patches = {}, init = true, mutate } = {}) {
  const root = tmp('ap');
  const pdir = tmp('ap-patches');
  makeProject(root);
  if (mutate) mutate(root);
  for (const [name, text] of Object.entries(patches)) fs.writeFileSync(path.join(pdir, name), text);
  const mod = await load('apply-patches.mjs');
  const lines = [];
  const ctx = mod.makeCtx({ root, patchDirs: [pdir], log: (s = '') => lines.push(String(s)), env });
  if (init) assert.equal(await mod.cmdInit(ctx), 0, lines.join('\n'));
  lines.length = 0;
  return { root, pdir, mod, ctx, lines, out: () => lines.join('\n'), done: () => { rm(root); rm(pdir); } };
}

test('init : dépôt, .gitignore sans doublon, configuration, état de départ, state.json laissé de côté', async () => {
  const t = await setup({ init: false, mutate: (r) => write(r, 'desktop/state.json', '{"k":1}\n') });
  try {
    assert.equal(await t.mod.cmdInit(t.ctx), 0, t.out());
    assert.equal(await t.mod.cmdInit(t.ctx), 0, 'relançable');
    const gi = read(t.root, '.gitignore');
    assert.equal(gi.split(t.mod.TAG ? '>>> sarra-outils' : '').length, 2, 'un seul bloc géré');
    assert.match(gi, /^state\.json$/m);
    assert.equal(git(t.root, ['config', 'core.hooksPath']).out, 'scripts/hooks');
    assert.equal(git(t.root, ['config', 'core.autocrlf']).out, 'false');
    assert.equal(subjects(t.root).length, 1);
    assert.match(subjects(t.root)[0], /^\[sarra-patch\] état de départ/);
    assert.ok(!git(t.root, ['ls-files']).out.includes('state.json'), 'state.json non suivi');
    assert.ok(exists(t.root, 'desktop/state.json'), 'et toujours présent');
  } finally { t.done(); }
});

test('init : refuse de sauvegarder un dossier qui contient une clé, puis accepte une fois corrigé', async () => {
  const t = await setup({ init: false, mutate: (r) => write(r, 'src/cle.js', `module.exports = "${KEY}";\n`) });
  try {
    assert.equal(await t.mod.cmdInit(t.ctx), 1);
    assert.match(t.out(), /src\/cle\.js:1/);
    assert.ok(!t.out().includes(KEY));
    assert.notEqual(git(t.root, ['rev-parse', '--verify', '-q', 'HEAD']).status, 0, 'aucun commit');
    write(t.root, 'src/cle.js', 'module.exports = 1;\n');
    assert.equal(await t.mod.cmdInit(t.ctx), 0, t.out());
    assert.equal(subjects(t.root).length, 1);
  } finally { t.done(); }
});

test('init reconnaît un patch déjà appliqué à la main (et ses suivants)', async () => {
  const patches = { [P0]: patchP0(), [P0B]: patchP0B(), [P1]: patchNeuf() };
  for (const applied of [[P0], [P0, P0B]]) {
    const t = await setup({ init: false, patches });
    try {
      for (const n of applied) {
        const r = spawnSync('git', ['apply', path.join(t.pdir, n)], { cwd: t.root, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
      }
      assert.equal(await t.mod.cmdInit(t.ctx), 0, t.out());
      const reg = JSON.parse(read(t.root, '.sarra-patches.json'));
      assert.deepEqual(reg.patches.map((p) => p.name), applied);
      assert.ok(reg.patches.every((p) => p.adopted));
      t.lines.length = 0;
      t.mod.cmdStatus(t.ctx);
      const rest = [P0, P0B, P1].filter((n) => !applied.includes(n));
      for (const n of rest) assert.match(t.out(), new RegExp(`à appliquer\\s+${n}`));
      assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
      assert.equal(read(t.root, 'src/app.js'), APP(3));
    } finally { t.done(); }
  }
});

test('init : un dossier modifié à la main n\'est pas pris pour « déjà appliqué »', async () => {
  const t = await setup({ init: false, patches: { [P0]: patchP0(), [P0B]: patchP0B() } });
  try {
    write(t.root, 'src/app.js', APP(2)); // ressemble à P0, mais p0.js manque : P0 n'est ni applicable ni inversible
    assert.equal(await t.mod.cmdInit(t.ctx), 0);
    assert.match(t.out(), /ni appliqué ni applicable/);
    assert.ok(!exists(t.root, '.sarra-patches.json') || JSON.parse(read(t.root, '.sarra-patches.json')).patches.length === 0);
  } finally { t.done(); }
});

test('appliquer : dans l\'ordre, tests à chaque étape, un commit par patch, registre à jour, relançable', async () => {
  const t = await setup({ patches: { [P0B]: patchP0B(), [P0]: patchP0() } }); // créés dans le désordre
  try {
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
    assert.equal(read(t.root, 'src/app.js'), APP(3));
    assert.ok(exists(t.root, 'src/p0.js'));
    const s = subjects(t.root);
    assert.match(s[0], /appliqué : sarra2-phase0b-fin\.patch/);
    assert.match(s[1], /appliqué : sarra2-phase0\.patch/);
    assert.equal((t.out().match(/tests OK/g) || []).length, 2);
    assert.deepEqual(JSON.parse(read(t.root, '.sarra-patches.json')).patches.map((p) => p.name), [P0, P0B]);
    assert.ok(clean(t.root));
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0);
    assert.match(t.out(), /Rien à appliquer/);
  } finally { t.done(); }
});

test('appliquer : un patch que git refuse ne change rien (fichier, commit, registre)', async () => {
  const t = await setup({ patches: { [P0]: patchP0() }, init: false, mutate: (r) => write(r, 'src/app.js', APP(7)) });
  try {
    await t.mod.cmdInit(t.ctx);
    const before = head(t.root);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 2);
    assert.match(t.out(), /REFUSÉ par git/);
    assert.equal(head(t.root), before);
    assert.equal(read(t.root, 'src/app.js'), APP(7));
    assert.ok(!exists(t.root, 'src/p0.js'));
    assert.ok(clean(t.root));
  } finally { t.done(); }
});

test('appliquer : tests rouges après un patch → retour exact, patchs précédents conservés, suivants non appliqués', async () => {
  const t = await setup({ patches: { [P0]: patchP0(), [P0B]: patchRouge().replace(/APP/g, 'APP'), [P1]: patchNeuf() } });
  // P0B fait passer app.js de 3 à 0 : on part de 2, donc on fabrique le bon patch rouge
  fs.writeFileSync(path.join(t.pdir, P0B), makePatch([
    { path: 'src/app.js', old: APP(2), neu: APP(0) },
    { path: 'src/nouveau.js', old: null, neu: 'module.exports = 1;\n' },
  ]));
  try {
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 3);
    assert.match(t.out(), /TESTS ROUGES/);
    assert.equal(read(t.root, 'src/app.js'), APP(2), 'P0 est resté');
    assert.ok(exists(t.root, 'src/p0.js'));
    assert.ok(!exists(t.root, 'src/nouveau.js'), 'fichier créé par le patch rouge supprimé');
    assert.ok(!exists(t.root, 'src/extra.js'), 'le patch suivant n\'a pas été tenté');
    assert.ok(clean(t.root));
    assert.deepEqual(JSON.parse(read(t.root, '.sarra-patches.json')).patches.map((p) => p.name), [P0]);
    assert.match(subjects(t.root)[0], /appliqué : sarra2-phase0\.patch/);
  } finally { t.done(); }
});

test('retour exact : tes fichiers non suivis sont sauvegardés, les fichiers ignorés (state.json) ne sont jamais touchés', async () => {
  const t = await setup({ patches: { [P0]: makePatch([{ path: 'src/app.js', old: APP(1), neu: APP(0) }]) }, init: false, mutate: (r) => write(r, 'desktop/state.json', '{"secret":"a"}\n') });
  try {
    await t.mod.cmdInit(t.ctx);
    write(t.root, 'notes.txt', 'mes notes\n'); // non suivi
    write(t.root, 'desktop/state.json', '{"secret":"b"}\n'); // ignoré
    const code = await t.mod.cmdAppliquer(t.ctx);
    assert.equal(code, 3, t.out());
    assert.equal(read(t.root, 'notes.txt'), 'mes notes\n');
    assert.equal(read(t.root, 'desktop/state.json'), '{"secret":"b"}\n');
    assert.equal(read(t.root, 'src/app.js'), APP(1));
    assert.ok(subjects(t.root).some((s) => /sauvegarde avant sarra2-phase0\.patch/.test(s)));
    assert.ok(git(t.root, ['ls-files']).out.includes('notes.txt'));
  } finally { t.done(); }
});

test('retour : annule le dernier patch, puis le précédent ; --avant NOM annule NOM et tout ce qui suit', async () => {
  const t = await setup({ patches: { [P0]: patchP0(), [P0B]: patchP0B(), [P1]: patchNeuf() } });
  try {
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
    assert.equal(t.mod.cmdRetour(t.ctx), 0);
    assert.ok(!exists(t.root, 'src/extra.js'));
    assert.equal(read(t.root, 'src/app.js'), APP(3));
    assert.equal(t.mod.cmdRetour(t.ctx), 0);
    assert.equal(read(t.root, 'src/app.js'), APP(2));
    assert.equal(JSON.parse(read(t.root, '.sarra-patches.json')).patches.length, 1);

    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
    t.lines.length = 0;
    assert.equal(t.mod.cmdRetour(t.ctx, { avant: P0 }), 0, t.out());
    assert.match(t.out(), /sarra2-phase1-broker\.patch, sarra2-phase0b-fin\.patch, sarra2-phase0\.patch/);
    assert.equal(read(t.root, 'src/app.js'), APP(1));
    assert.ok(!exists(t.root, 'src/p0.js'));
    assert.match(subjects(t.root)[0], /état de départ/);
    t.lines.length = 0;
    assert.equal(t.mod.cmdRetour(t.ctx), 1);
    assert.match(t.out(), /Aucun patch appliqué/);
    assert.equal(t.mod.cmdRetour(t.ctx, { avant: 'inconnu.patch' }), 1);
  } finally { t.done(); }
});

test('retour avec des modifications en cours : elles sont gardées dans un commit retrouvable', async () => {
  const t = await setup({ patches: { [P0]: patchP0() } });
  try {
    await t.mod.cmdAppliquer(t.ctx);
    write(t.root, 'src/app.js', APP(9));
    t.lines.length = 0;
    assert.equal(t.mod.cmdRetour(t.ctx), 0, t.out());
    const hash = (t.out().match(/commit ([0-9a-f]{12})/) || [])[1];
    assert.ok(hash, t.out());
    assert.equal(git(t.root, ['show', `${hash}:src/app.js`]).out, APP(9).trim());
    assert.equal(read(t.root, 'src/app.js'), APP(1));
  } finally { t.done(); }
});

test('fichier bloquant : un fichier vide à la place d\'un dossier est signalé, supprimé seulement avec --supprimer-vides ; un fichier non vide jamais', async () => {
  const patches = { [P0]: patchNeuf('src/lib/neuf.js') };
  let t = await setup({ patches, init: false, mutate: (r) => write(r, 'src/lib', '') });
  try {
    await t.mod.cmdInit(t.ctx);
    t.lines.length = 0;
    t.mod.cmdStatus(t.ctx);
    assert.match(t.out(), /Bloqué : « src\/lib »/);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 1);
    assert.match(t.out(), /--supprimer-vides/);
    assert.equal(fs.statSync(path.join(t.root, 'src', 'lib')).isFile(), true, 'rien supprimé sans l\'option');
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { supprimerVides: true }), 0, t.out());
    assert.ok(exists(t.root, 'src/lib/neuf.js'));
  } finally { t.done(); }
  t = await setup({ patches, init: false, mutate: (r) => write(r, 'src/lib', 'contenu à moi\n') });
  try {
    await t.mod.cmdInit(t.ctx);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { supprimerVides: true }), 1);
    assert.match(t.out(), /n'est pas vide/);
    assert.equal(read(t.root, 'src/lib'), 'contenu à moi\n');
  } finally { t.done(); }
});

test('un fichier vide qui bloque est restauré si le patch échoue ensuite', async () => {
  const bad = makePatch([{ path: 'src/lib/neuf.js', old: null, neu: 'module.exports = 1;\n' }, { path: 'src/app.js', old: APP(1), neu: APP(0) }]);
  const t = await setup({ patches: { [P0]: bad }, init: false, mutate: (r) => write(r, 'src/lib', '') });
  try {
    await t.mod.cmdInit(t.ctx);
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { supprimerVides: true }), 3);
    assert.equal(fs.statSync(path.join(t.root, 'src', 'lib')).isFile(), true);
    assert.ok(clean(t.root));
  } finally { t.done(); }
});

test('un .patch modifié après son application est signalé et bloque, sans rien casser', async () => {
  const t = await setup({ patches: { [P0]: patchP0() } });
  try {
    await t.mod.cmdAppliquer(t.ctx);
    fs.writeFileSync(path.join(t.pdir, P0), makePatch([{ path: 'src/app.js', old: APP(1), neu: APP(4) }]));
    t.lines.length = 0;
    t.mod.cmdStatus(t.ctx);
    assert.match(t.out(), /FICHIER CHANGÉ\s+sarra2-phase0\.patch/);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 1);
    assert.match(t.out(), /retour --avant sarra2-phase0\.patch/);
    assert.equal(read(t.root, 'src/app.js'), APP(2));
    // la procédure annoncée marche
    assert.equal(t.mod.cmdRetour(t.ctx, { avant: P0 }), 0);
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
    assert.equal(read(t.root, 'src/app.js'), APP(4));
  } finally { t.done(); }
});

test('deux versions différentes du même patch dans deux dossiers : refus ; identiques : accepté', async () => {
  const t = await setup({ patches: { [P0]: patchP0() } });
  const second = tmp('ap-patches2');
  try {
    fs.writeFileSync(path.join(second, P0), patchP0());
    t.ctx.patchDirs = [t.pdir, second];
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { aBlanc: false }), 0, t.out());
    t.mod.cmdRetour(t.ctx);
    fs.writeFileSync(path.join(second, P0), `${patchP0()}\n`);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 1);
    assert.match(t.out(), /Deux versions différentes de sarra2-phase0\.patch/);
    assert.ok(!exists(t.root, 'src/p0.js'));
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { dossier: t.pdir }), 0, t.out());
  } finally { t.done(); rm(second); }
});

test('essai à blanc : le dossier n\'est pas touché, la copie jetable est supprimée, l\'échec est annoncé', async () => {
  const t = await setup({ patches: { [P0]: patchP0(), [P0B]: patchP0B() } });
  const traces = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('sarra-essai-'));
  const before = traces().length;
  try {
    const h = head(t.root);
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { aBlanc: true }), 0, t.out());
    assert.match(t.out(), /Essai réussi/);
    assert.equal(head(t.root), h);
    assert.equal(read(t.root, 'src/app.js'), APP(1));
    assert.ok(!exists(t.root, 'src/p0.js'));
    assert.equal(traces().length, before);

    fs.writeFileSync(path.join(t.pdir, P0B), makePatch([{ path: 'src/app.js', old: APP(2), neu: APP(0) }]));
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { aBlanc: true }), 3);
    assert.match(t.out(), /Essai échoué/);
    assert.equal(head(t.root), h);
    assert.equal(read(t.root, 'src/app.js'), APP(1));
    assert.equal(traces().length, before);
  } finally { t.done(); }
});

test('essai à blanc : tes modifications en cours sont sauvegardées puis incluses dans l\'essai', async () => {
  const t = await setup({ patches: { [P0]: patchNeuf('src/extra.js') } });
  try {
    write(t.root, 'src/notes.js', 'module.exports = "à moi";\n');
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { aBlanc: true }), 0, t.out());
    assert.match(t.out(), /ont été sauvegardées/);
    assert.equal(read(t.root, 'src/notes.js'), 'module.exports = "à moi";\n');
    assert.ok(!exists(t.root, 'src/extra.js'));
  } finally { t.done(); }
});

test('une clé introduite par un patch est arrêtée : par les tests, et au commit même sans les tests', async () => {
  const leak = makePatch([{ path: 'src/leak.js', old: null, neu: `module.exports = "${KEY}";\n` }]);
  let t = await setup({ patches: { [P0]: leak } });
  try {
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 3);
    assert.match(t.out(), /Secrets ÉCHEC/);
    assert.ok(!t.out().includes(KEY));
    assert.ok(!exists(t.root, 'src/leak.js'));
    assert.ok(clean(t.root));
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { sansTest: true }), 4);
    assert.match(t.out(), /Commit refusé/);
    assert.ok(!exists(t.root, 'src/leak.js'));
    assert.ok(clean(t.root));
  } finally { t.done(); }
});

test('tests déjà rouges avant tout patch : refus, sauf --ignorer-tests-initiaux', async () => {
  const t = await setup({ patches: { [P0]: patchNeuf() }, init: false, mutate: (r) => write(r, 'src/app.js', APP(0)) });
  try {
    await t.mod.cmdInit(t.ctx);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 3);
    assert.match(t.out(), /déjà AVANT/);
    assert.ok(!exists(t.root, 'src/extra.js'));
    // avec l'option, le test après patch reste rouge : retour exact quand même
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { ignorerTestsInitiaux: true }), 3);
    assert.ok(!exists(t.root, 'src/extra.js'));
  } finally { t.done(); }
});

test('ORDRE.txt impose l\'ordre ; les .patch inconnus sont ignorés et signalés', async () => {
  const t = await setup({ patches: { 'zz-premier.patch': patchP0(), 'aa-second.patch': patchP0B(), 'autre.patch': patchNeuf() } });
  try {
    t.mod.cmdStatus(t.ctx);
    for (const n of ['autre.patch', 'aa-second.patch', 'zz-premier.patch']) assert.match(t.out(), new RegExp(`Ignorés.*${n.replace('.', '\\.')}`));
    t.lines.length = 0;
    fs.writeFileSync(path.join(t.pdir, 'ORDRE.txt'), '# ordre\nzz-premier.patch\naa-second.patch\n');
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
    assert.equal(read(t.root, 'src/app.js'), APP(3));
    assert.ok(!exists(t.root, 'src/extra.js'), 'autre.patch n\'est pas dans ORDRE.txt');
  } finally { t.done(); }
});

test('--jusqua s\'arrête après le patch demandé ; un fichier .patch donné en argument est appliqué', async () => {
  const t = await setup({ patches: { [P0]: patchP0(), [P0B]: patchP0B() } });
  try {
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { jusqua: P0 }), 0, t.out());
    assert.equal(read(t.root, 'src/app.js'), APP(2));
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { jusqua: 'nimporte.patch' }), 1);

    const solo = path.join(t.pdir, 'mon-correctif.patch');
    fs.writeFileSync(solo, patchNeuf('src/solo.js'));
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { fichiers: [solo] }), 0, t.out());
    assert.ok(exists(t.root, 'src/solo.js'));
    assert.ok(JSON.parse(read(t.root, '.sarra-patches.json')).patches.some((p) => p.name === 'mon-correctif.patch'));
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx, { fichiers: [solo] }), 0);
    assert.match(t.out(), /Rien à appliquer/);
  } finally { t.done(); }
});

test('avant init : status, appliquer et retour demandent d\'abord init', async () => {
  const t = await setup({ init: false, patches: { [P0]: patchP0() } });
  try {
    assert.equal(t.mod.cmdStatus(t.ctx), 1);
    assert.match(t.out(), /init/);
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 1);
    assert.equal(t.mod.cmdRetour(t.ctx), 1);
    assert.ok(!exists(t.root, 'src/p0.js'));
  } finally { t.done(); }
});

test('un dossier dans un dépôt parent n\'est pas pris pour son propre dépôt', async () => {
  const outer = tmp('ap-outer');
  try {
    git(outer, ['init', '-q']);
    const inner = path.join(outer, 'sarra2');
    fs.mkdirSync(inner);
    makeProject(inner);
    const { isOwnRepo } = await load('lib/files.mjs');
    assert.equal(isOwnRepo(inner), false);
    const mod = await load('apply-patches.mjs');
    const lines = [];
    assert.equal(mod.cmdStatus(mod.makeCtx({ root: inner, patchDirs: [], log: (s) => lines.push(s), env })), 1);
  } finally { rm(outer); }
});

test('patchTargets et unquoteGit : horodatage, /dev/null, chemin entre guillemets en octal', async () => {
  const { patchTargets, unquoteGit } = await load('apply-patches.mjs');
  assert.equal(unquoteGit('"Sarra \\303\\240 \\"x\\".html"'), 'Sarra à "x".html');
  assert.equal(unquoteGit('simple.js'), 'simple.js');
  const text = [
    '--- a/x.js\t2026-01-01 00:00:00.000000000 +0000', '+++ b/x.js\t2026-01-02 00:00:00.000000000 +0000', '@@ -1 +1 @@',
    '--- a/gone.js', '+++ /dev/null',
    '--- "a/Sarra \\303\\240.html"\t1970-01-01', '+++ "b/Sarra \\303\\240.html"\t2026-01-02',
    '--- a/accentué.js', '+++ b/accentué.js',
  ].join('\n');
  assert.deepEqual(patchTargets(Buffer.from(text, 'utf8')).sort(), ['Sarra à.html', 'accentué.js', 'x.js']);
});

test('ligne de commande : aide, commande inconnue, option inconnue', async () => {
  const { main, parseArgs, makeCtx } = await load('apply-patches.mjs');
  const lines = [];
  const ctx = makeCtx({ root: os.tmpdir(), log: (s = '') => lines.push(s), env });
  assert.equal(await main(['--aide'], ctx), 0);
  assert.match(lines.join('\n'), /node scripts\/apply-patches\.mjs init/);
  assert.equal(await main(['nimporte'], ctx), 1);
  assert.equal(await main(['appliquer', '--bizarre'], ctx), 1);
  assert.deepEqual(parseArgs(['appliquer', '--a-blanc', '--jusqua', 'x.patch', 'f.patch', '--supprimer-vides']),
    { cmd: 'appliquer', opts: { fichiers: ['f.patch'], aBlanc: true, jusqua: 'x.patch', supprimerVides: true } });
});

test('fichiers en fins de ligne Windows (CRLF) : le patch s\'applique quand même, et rien n\'est réparé à moitié', async () => {
  const t = await setup({ patches: { [P0]: patchP0(), [P0B]: patchP0B() }, init: false,
    mutate: (r) => write(r, 'src/app.js', APP(1).replace(/\n/g, '\r\n')) });
  try {
    await t.mod.cmdInit(t.ctx);
    t.lines.length = 0;
    assert.equal(await t.mod.cmdAppliquer(t.ctx), 0, t.out());
    assert.match(t.out(), /CRLF tolérées/);
    assert.equal(read(t.root, 'src/app.js').replace(/\r/g, ''), APP(3));
    // retour exact, octet pour octet, malgré les CRLF
    assert.equal(t.mod.cmdRetour(t.ctx, { avant: P0 }), 0);
    assert.equal(read(t.root, 'src/app.js'), APP(1).replace(/\n/g, '\r\n'));
  } finally { t.done(); }
});

test('init reconnaît un patch déjà appliqué sur des fichiers CRLF', async () => {
  const t = await setup({ patches: { [P0]: patchP0(), [P0B]: patchP0B() }, init: false,
    mutate: (r) => write(r, 'src/app.js', APP(2).replace(/\n/g, '\r\n')) });
  try {
    write(t.root, 'src/p0.js', 'module.exports = "p0";\n');
    await t.mod.cmdInit(t.ctx);
    assert.deepEqual(JSON.parse(read(t.root, '.sarra-patches.json')).patches.map((p) => p.name), [P0]);
  } finally { t.done(); }
});
