#!/usr/bin/env node
// Une seule commande de contrôle :  npm test   (ou  node scripts/test.mjs)
//   1. syntaxe : node --check sur chaque fichier JS du projet
//   2. secrets : aucune clé, aucun fichier interdit
//   3. tests   : tous les *.test.cjs / *.test.mjs / *.test.js des dossiers « tests »
// Options : --seulement=syntaxe,secrets,paquet,tests   --rapide (sans scripts/tests)   --verbose
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSecrets } from './check-secrets.mjs';
import { checkConfig } from './check-package.mjs';
import { formatFindings } from './lib/secrets.mjs';
import { listProjectFiles, absPath, readWorking } from './lib/files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_EXT = /\.(?:js|cjs|mjs)$/;
const SKIP_SEGMENTS = new Set(['vendor', 'node_modules', 'dist', '.git']);

/** Lignes de scripts/syntax-ignore.txt : préfixes de chemins à ne pas compiler. */
function syntaxIgnore(root) {
  const buf = readWorking(root, 'scripts/syntax-ignore.txt');
  if (!buf) return [];
  return buf.toString('utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

export function syntaxTargets(root = ROOT) {
  const ignore = syntaxIgnore(root);
  return listProjectFiles(root).filter(
    (f) => JS_EXT.test(f) && !f.split('/').some((s) => SKIP_SEGMENTS.has(s)) && !ignore.some((p) => f.startsWith(p)),
  );
}

/** rapide : sans les tests des outils eux-mêmes (scripts/tests), pour les contrôles avant/après patch. */
export function testTargets(root = ROOT, { rapide = false } = {}) {
  return listProjectFiles(root).filter(
    (f) => /\.test\.(?:cjs|mjs|js)$/.test(f) && f.split('/').slice(0, -1).includes('tests') &&
      !f.split('/').some((s) => SKIP_SEGMENTS.has(s)) && !(rapide && f.startsWith('scripts/tests/')),
  );
}

function run(cmd, args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + String(e) }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** node --check sur chaque fichier, 8 à la fois. Renvoie [{ file, message }] pour les échecs. */
export async function checkSyntax(root, files) {
  const bad = [];
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const file = files[next++];
      const r = await run(process.execPath, ['--check', absPath(root, file)], { cwd: root });
      if (r.code !== 0) {
        const lines = r.stderr.split(/\r?\n/).filter(Boolean);
        const err = lines.find((l) => /Error/.test(l)) || lines[0] || 'erreur de syntaxe';
        const at = lines.find((l) => /:\d+$/.test(l.trim()));
        bad.push({ file, message: `${err}${at ? ` (${path.basename(at.trim())})` : ''}` });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, files.length) }, worker));
  return bad.sort((a, b) => a.file.localeCompare(b.file));
}

/** Si on est lancé depuis un test node:test, le « node --test » imbriqué ne doit pas se croire un enfant. */
function cleanEnv(env) {
  const out = { ...env };
  delete out.NODE_TEST_CONTEXT;
  return out;
}

function parseTap(text) {
  const num = (k) => Number((text.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [])[1] || 0);
  return { tests: num('tests'), pass: num('pass'), fail: num('fail') };
}

export async function runChecks({ root = ROOT, only, verbose = false, rapide = false, env = process.env, log = console.log } = {}) {
  const depth = Number(env.SARRA_TEST_DEPTH || 0);
  if (depth >= 2) {
    log('Tests lancés depuis des tests lancés depuis des tests : arrêt (SARRA_TEST_DEPTH).');
    return { ok: false, tests: null };
  }
  const want = (name) => !only || only.includes(name);
  const hasPackage = !!readWorking(root, 'desktop/package.json');
  const steps = [want('syntaxe'), want('secrets'), want('paquet') && hasPackage, want('tests')].filter(Boolean).length;
  let n = 0;
  let ok = true;
  let tests = null;
  const label = (s) => `[${++n}/${steps}] ${s}`;

  if (want('syntaxe')) {
    const files = syntaxTargets(root);
    const bad = await checkSyntax(root, files);
    if (bad.length) {
      ok = false;
      log(`${label('Syntaxe')} ÉCHEC — ${bad.length} fichier(s) :`);
      for (const b of bad) log(`      ${b.file} — ${b.message}`);
      log('      (faux positif, ex. script de navigateur ? ajoute son chemin dans scripts/syntax-ignore.txt)');
    } else {
      log(`${label('Syntaxe')} OK — ${files.length} fichiers`);
    }
  }

  if (want('secrets')) {
    const { findings, count } = checkSecrets({ root, mode: 'all', env });
    if (findings.length) {
      ok = false;
      log(`${label('Secrets')} ÉCHEC — ${findings.length} problème(s) :\n${formatFindings(findings)}`);
    } else {
      log(`${label('Secrets')} OK — ${count} fichiers`);
    }
  }

  if (want('paquet') && hasPackage) {
    let problems;
    try { problems = checkConfig(JSON.parse(readWorking(root, 'desktop/package.json').toString('utf8')), { root }); } catch (e) { problems = [`desktop/package.json illisible : ${e.message}`]; }
    if (problems.length) {
      // simple avertissement : ne bloque ni les tests ni l'application des patchs (node scripts/check-package.mjs échoue, lui)
      log(`${label('Paquet')} AVERTISSEMENT :\n${problems.map((x) => `      - ${x}`).join('\n')}`);
    } else {
      log(`${label('Paquet')} OK — contenu du paquet Electron correctement filtré`);
    }
  }

  if (want('tests')) {
    const files = testTargets(root, { rapide });
    if (!files.length) {
      log(`${label('Tests')} aucun fichier de test trouvé`);
    } else {
      const t0 = Date.now();
      const r = await run(process.execPath, ['--test', '--test-reporter=tap', ...files.map((f) => absPath(root, f))], {
        cwd: root,
        env: { ...cleanEnv(env), SARRA_TEST_DEPTH: String(depth + 1) },
      });
      tests = parseTap(r.stdout);
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      if (r.code !== 0 || tests.fail > 0 || tests.tests === 0) {
        ok = false;
        log(`${label('Tests')} ÉCHEC — ${tests.pass} réussis, ${tests.fail} échoués sur ${tests.tests} (${secs} s)`);
        const out = (r.stdout + r.stderr).split(/\r?\n/);
        const shown = verbose ? out : out.filter((l) => /^\s*not ok|^\s*# Subtest|error:|expected|actual|at .*\.(?:cjs|mjs|js):\d+/.test(l)).slice(0, 60);
        if (shown.length) log(shown.map((l) => `      ${l}`).join('\n'));
      } else {
        log(`${label('Tests')} OK — ${tests.pass} tests, ${files.length} fichiers (${secs} s)`);
      }
    }
  }

  log(ok ? 'TOUT EST VERT.' : 'ÇA NE PASSE PAS.');
  return { ok, tests };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const only = (args.find((a) => a.startsWith('--seulement=')) || '').split('=')[1];
  runChecks({
    only: only ? only.split(',') : undefined,
    verbose: args.includes('--verbose'),
    rapide: args.includes('--rapide'),
  }).then((r) => process.exit(r.ok ? 0 : 1));
}
