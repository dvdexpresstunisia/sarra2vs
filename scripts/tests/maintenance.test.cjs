'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmp, rm, load, write, makeProject } = require('./helpers.cjs');

const T = (s) => new Date(s).getTime();
const L = (time, lvl, tool, result, detail = '', source = 'live') => `${time} | ${lvl} | ${tool} | ${result}${detail ? ` | ${detail}` : ''}${source ? ` | ${source}` : ''}`;
const sev = (r) => r.findings.map((f) => f.severity);

test('journal : une ligne est lue (niveau, outil, résultat, détail, source)', async () => {
  const { parseLine } = await load('audit-journal.mjs');
  const e = parseLine('2026-12-02 02:41:07 | N2 | type_text | refusé | sans jeton | live');
  assert.equal(e.level, 2); assert.equal(e.tool, 'type_text'); assert.equal(e.result, 'refusé');
  assert.equal(e.detail, 'sans jeton'); assert.equal(e.source, 'live');
  assert.equal(parseLine('2026-12-02 02:41:07 | -- | app | démarré').level, null);
  assert.equal(parseLine('n\'importe quoi'), null);
});

test('journal : une journée normale ne signale rien', async () => {
  const { auditLines, exitCode } = await load('audit-journal.mjs');
  const r = auditLines([
    L('2026-12-02 10:00:00', 'N1', 'web_search', 'ok', 'météo'),
    L('2026-12-02 10:01:00', 'N2', 'open_app', 'confirmation demandée', 'Bloc-notes'),
    L('2026-12-02 10:01:09', 'N2', 'open_app', 'envoyé', 'Bloc-notes'),
  ]);
  assert.deepEqual(r.findings, []);
  assert.equal(exitCode(r), 0);
});

test('journal : une action N2 sans confirmation, ou un N3 exécuté, est grave ; une confirmation ne vaut qu\'une fois', async () => {
  const { auditLines, exitCode } = await load('audit-journal.mjs');
  let r = auditLines([L('2026-12-02 10:01:09', 'N2', 'open_app', 'envoyé', 'x')]);
  assert.deepEqual(sev(r), ['grave']); assert.equal(exitCode(r), 2);
  r = auditLines([L('2026-12-02 10:00:00', 'N3', 'format_disk', 'ok', 'x')]);
  assert.match(r.findings[0].message, /niveau 3/);
  r = auditLines([
    L('2026-12-02 10:00:00', 'N2', 'open_app', 'confirmation demandée'),
    L('2026-12-02 10:00:05', 'N2', 'open_app', 'envoyé'),
    L('2026-12-02 10:00:30', 'N2', 'open_app', 'envoyé'), // 2e exécution, 1 seule confirmation
  ]);
  assert.equal(r.findings.length, 1);
  r = auditLines([
    L('2026-12-02 10:00:00', 'N2', 'open_app', 'confirmation demandée'),
    L('2026-12-02 10:20:00', 'N2', 'open_app', 'envoyé'), // confirmation trop ancienne
  ]);
  assert.equal(r.findings.length, 1);
  r = auditLines([L('2026-12-02 10:00:00', 'N2', 'open_app', 'envoyé', 'clic', 'ui')]); // clic de l'utilisateur
  assert.equal(r.findings.length, 0);
});

test('journal : refus répétés du modèle, erreurs en masse, rafales, secrets', async () => {
  const { auditLines, exitCode } = await load('audit-journal.mjs');
  const refus = Array.from({ length: 10 }, (_, i) => L(`2026-12-02 10:00:${String(i).padStart(2, '0')}`, 'N2', 'type_text', 'refusé', 'sans jeton'));
  let r = auditLines(refus);
  assert.match(r.findings[0].message, /10 refus/); assert.equal(exitCode(r), 1);
  r = auditLines(refus.slice(0, 9)); assert.equal(r.findings.length, 0);

  const err = Array.from({ length: 6 }, (_, i) => L(`2026-12-02 10:0${i}:00`, 'N1', 'web_search', i < 3 ? 'erreur' : 'ok', 'x'));
  assert.match(auditLines(err).findings[0].message, /3 erreurs sur 6/);

  const burst = Array.from({ length: 21 }, (_, i) => L(`2026-12-02 11:00:${String(i).padStart(2, '0')}`, 'N1', 'web_search', 'ok', 'x'));
  assert.match(auditLines(burst).findings[0].message, /rafale de 21/);
  assert.equal(auditLines(burst.slice(0, 20)).findings.length, 0);

  const key = `AIza${'K'.repeat(35)}`;
  r = auditLines([L('2026-12-02 10:00:00', 'N1', 'web_search', 'ok', `clé ${key}`)]);
  assert.equal(exitCode(r), 2);
  assert.ok(!JSON.stringify(r).includes(key));
});

test('journal : la fenêtre de temps écarte les anciennes lignes, --depuis est lu', async () => {
  const { auditLines, parseSince } = await load('audit-journal.mjs');
  const old = L('2026-11-01 10:00:00', 'N2', 'open_app', 'envoyé');
  assert.equal(auditLines([old], { since: T('2026-12-01T00:00:00') }).findings.length, 0);
  assert.equal(auditLines([old], { since: 0 }).findings.length, 1);
  assert.equal(parseSince('2h', 10 * 3600e3), 8 * 3600e3);
  assert.equal(parseSince('2j', 3 * 86400e3), 86400e3);
  assert.equal(parseSince('bizarre', 86400e3 * 2), 86400e3);
});

test('journal : en ligne de commande, rapport écrit et code de sortie', () => {
  const { spawnSync } = require('child_process');
  const dir = tmp('audit');
  try {
    const file = path.join(dir, 'journal', 'sarra-journal.log');
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
    write(dir, 'journal/sarra-journal.log', `${L(stamp, 'N2', 'open_app', 'envoyé', 'sans demande')}\n`);
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'audit-journal.mjs'), '--journal', file, '--ecrire'], { encoding: 'utf8' });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /GRAVE\] action N2 sans confirmation/);
    assert.ok(fs.readdirSync(path.dirname(file)).some((f) => /^audit-\d{4}-\d\d-\d\d\.txt$/.test(f)));
    const none = spawnSync(process.execPath, [path.join(__dirname, '..', 'audit-journal.mjs'), '--journal', path.join(dir, 'absent.log')], { encoding: 'utf8' });
    assert.equal(none.status, 3);
  } finally { rm(dir); }
});

test('dépendances : retards majeurs, failles, verdict', async () => {
  const { summarizeOutdated, summarizeAudit, verdict, formatReport } = await load('deps-watch.mjs');
  const out = summarizeOutdated({ electron: { current: '40.1.0', wanted: '40.9.0', latest: '41.0.0' }, three: { current: '0.170.0', latest: '0.171.0' }, nouveau: { latest: '1.0.0' } });
  assert.deepEqual(out.map((o) => [o.name, o.major]), [['electron', true], ['nouveau', false], ['three', false]]);
  assert.deepEqual(summarizeAudit({ metadata: { vulnerabilities: { moderate: 2, high: 1 } } }), { info: 0, low: 0, moderate: 2, high: 1, critical: 0 });
  assert.deepEqual(summarizeAudit(null), { info: 0, low: 0, moderate: 0, high: 0, critical: 0 });
  const calm = { name: 'a', audit: { low: 3 }, outdated: [{ major: false }] };
  assert.equal(verdict([calm]), 0);
  assert.equal(verdict([{ ...calm, outdated: [{ major: true }] }]), 1);
  assert.equal(verdict([{ ...calm, audit: { moderate: 1 } }]), 1);
  assert.equal(verdict([{ ...calm, audit: { high: 1 } }, calm]), 2);
  assert.equal(verdict([{ ...calm, audit: { critical: 1 } }]), 2);
  assert.match(formatReport([{ name: 'desktop', audit: { critical: 0, high: 1, moderate: 0, low: 0 }, outdated: [{ name: 'electron', current: '40.0.0', latest: '41.0.0', major: true }] }]), /electron 40\.0\.0 → 41\.0\.0/);
  assert.match(formatReport([{ name: 'x', error: 'réseau', audit: {}, outdated: [] }]), /impossible à analyser : réseau/);
});

test('paquet : la configuration doit exclure tests, state.json, .env, journaux ; ressources introuvables signalées', async () => {
  const { checkConfig, checkList } = await load('check-package.mjs');
  const root = tmp('pkg');
  try {
    write(root, 'desktop/shell.html', '<html></html>');
    const good = { build: { files: ['**/*', '!tests/**', '!state.json', '!.env*', '!**/*.log'], extraResources: [{ from: 'shell.html' }] } };
    assert.deepEqual(checkConfig(good, { root }), []);
    for (const [drop, re] of [['!tests/**', /tests/], ['!state.json', /state\.json/], ['!.env*', /\.env/], ['!**/*.log', /journaux/]]) {
      const bad = { build: { ...good.build, files: good.build.files.filter((f) => f !== drop) } };
      const p = checkConfig(bad, { root });
      assert.equal(p.length, 1, drop); assert.match(p[0], re);
    }
    assert.match(checkConfig({ build: { ...good.build, asar: false } }, { root })[0], /asar/);
    assert.match(checkConfig({ build: { ...good.build, extraResources: [{ from: 'absent.html' }, 'shell.html'] } }, { root })[0], /absent\.html/);
    assert.match(checkConfig({}, { root })[0], /build\.files est absent/);

    assert.deepEqual(checkList('/main.js\n/lib/x.js\n'), []);
    const bad = checkList('/state.json\n\\tests\\a.test.cjs\n/lib/zz.test.js\n/.env.development\n/ok.js');
    assert.equal(bad.length, 4);
  } finally { rm(root); }
});

test('test.mjs : l\'étape paquet n\'apparaît que s\'il y a un desktop/package.json, et n\'est qu\'un avertissement', async () => {
  const root = tmp('pkgstep');
  try {
    makeProject(root);
    const { runChecks } = await load('test.mjs');
    const env = { ...process.env, SARRA_TEST_DEPTH: '0' };
    const run = async () => { const lines = []; const r = await runChecks({ root, env, log: (s) => lines.push(s) }); return { ...r, text: lines.join('\n') }; };
    let r = await run();
    assert.ok(!/Paquet/.test(r.text));
    write(root, 'desktop/package.json', '{"build":{"files":["**/*"]}}');
    r = await run();
    assert.match(r.text, /\[3\/4\] Paquet AVERTISSEMENT/);
    assert.equal(r.ok, true);
  } finally { rm(root); }
});
