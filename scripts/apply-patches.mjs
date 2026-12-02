#!/usr/bin/env node
// Application sûre des patchs de Sarra.
//
//   node scripts/apply-patches.mjs init        prépare git (une seule fois) et reconnaît les patchs déjà appliqués
//   node scripts/apply-patches.mjs status      où en est-on ?
//   node scripts/apply-patches.mjs appliquer   applique les patchs manquants, dans l'ordre
//   node scripts/apply-patches.mjs retour      annule le dernier patch (ou --avant NOM)
//
// Pour chaque patch : sauvegarde git de ton état, vérification (git apply --check),
// application, tests ; si une étape échoue, ton dossier revient exactement comme avant.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { git, gitAvailable, isOwnRepo, hasCommits, listProjectFiles, absPath, readWorking, sizeWorking, stagedFiles, readStaged, sizeStaged, maxFileMbFromEnv } from './lib/files.mjs';
import { scanFiles, formatFindings } from './lib/secrets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TAG = '[sarra-patch]';
export const REGISTRY = '.sarra-patches.json';
export const KNOWN_ORDER = [
  'sarra2-outils-dev.patch',
  'sarra2-phase0.patch',
  'sarra2-phase0b-fin.patch',
  'sarra2-phase1-broker.patch',
  'sarra2-phase1-yeux.patch',
  'sarra2-phase1-mains.patch',
  'sarra2-paquet.patch',
];
const BLOCK_START = '# >>> sarra-outils (géré par scripts/apply-patches.mjs)';
const BLOCK_END = '# <<< sarra-outils';
const GITIGNORE_BLOCK = [
  BLOCK_START,
  'node_modules/',
  'dist/',
  '*.rar',
  '*.log',
  'state.json',
  'state.json.*',
  '.env',
  '.env.*',
  '!.env.example',
  'free-voice-api/data/keys.json',
  'Patchs/',
  '*.patch',
  '*.tmp',
  'Thumbs.db',
  BLOCK_END,
].join('\n');

/* ------------------------------------------------------------------ */
/* Utilitaires                                                         */
/* ------------------------------------------------------------------ */

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const short = (s) => s.slice(0, 12);

function makeCtx(over = {}) {
  const lines = [];
  return {
    root: ROOT,
    patchDirs: null, // null = Patchs/ puis dossier parent
    log: (s = '') => console.log(s),
    env: process.env,
    lines,
    ...over,
  };
}

const G = (ctx, args, opts) => git(ctx.root, args, opts);

function identityArgs(ctx) {
  const name = G(ctx, ['config', 'user.name']).stdout.trim();
  const mail = G(ctx, ['config', 'user.email']).stdout.trim();
  return name && mail ? [] : ['-c', 'user.name=Sarra outils', '-c', 'user.email=sarra-outils@localhost'];
}

function head(ctx) {
  const r = G(ctx, ['rev-parse', 'HEAD']);
  return r.ok ? r.stdout.trim() : null;
}

function porcelain(ctx) {
  return G(ctx, ['status', '--porcelain', '-z']).stdout.split('\0').filter(Boolean);
}

/** Décode un chemin entre guillemets d'un en-tête git (\303\240, \", \\ …). */
export function unquoteGit(p) {
  if (!p.startsWith('"') || !p.endsWith('"')) return p;
  const bytes = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      const oct = s.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) { bytes.push(parseInt(oct, 8)); i += 3; continue; }
      const map = { n: 10, t: 9, '"': 34, '\\': 92 };
      bytes.push(map[s[i + 1]] ?? s.charCodeAt(i + 1));
      i += 1;
    } else {
      bytes.push(...Buffer.from(s[i], 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Chemins créés ou modifiés par un patch (lignes « +++ b/… »). */
export function patchTargets(buf) {
  const out = new Set();
  for (const m of buf.toString('latin1').matchAll(/^\+\+\+ (.+)$/gm)) {
    let p = m[1].replace(/\r$/, '');
    if (!p.startsWith('"')) p = p.replace(/\t.*$/, '');
    if (p === '/dev/null') continue;
    // chemin entre guillemets : octal ASCII ; sinon octets UTF-8 lus en latin1
    p = p.startsWith('"') ? unquoteGit(p.replace(/"\t.*$/, '"')) : Buffer.from(p, 'latin1').toString('utf8');
    out.add(p.replace(/^b\//, ''));
  }
  return [...out];
}

function readRegistry(ctx) {
  const buf = readWorking(ctx.root, REGISTRY);
  if (!buf) return { version: 1, patches: [] };
  try {
    const j = JSON.parse(buf.toString('utf8'));
    return { version: 1, patches: Array.isArray(j.patches) ? j.patches : [] };
  } catch {
    return { version: 1, patches: [] };
  }
}

function writeRegistry(ctx, reg) {
  fs.writeFileSync(absPath(ctx.root, REGISTRY), `${JSON.stringify(reg, null, 2)}\n`);
}

/* ------------------------------------------------------------------ */
/* Recherche des patchs                                                */
/* ------------------------------------------------------------------ */

export function findPatches(ctx, { dossier } = {}) {
  const dirs = dossier ? [path.resolve(dossier)] : ctx.patchDirs || [path.join(ctx.root, 'Patchs'), path.resolve(ctx.root, '..')];
  const byName = new Map();
  const problems = [];
  let ordreFile = null;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    if (!ordreFile && fs.existsSync(path.join(dir, 'ORDRE.txt'))) ordreFile = path.join(dir, 'ORDRE.txt');
    for (const name of fs.readdirSync(dir)) {
      if (!name.toLowerCase().endsWith('.patch')) continue;
      const file = path.join(dir, name);
      if (!fs.statSync(file).isFile()) continue;
      const buf = fs.readFileSync(file);
      const entry = { name, file, buf, sha: sha256(buf), size: buf.length };
      const prev = byName.get(name);
      if (!prev) byName.set(name, entry);
      else if (prev.sha !== entry.sha) {
        problems.push(
          `Deux versions différentes de ${name} :\n      ${prev.file} (${prev.size} octets)\n      ${entry.file} (${entry.size} octets)\n    Supprime la mauvaise, ou précise le dossier : --dossier "<dossier>"`,
        );
      }
    }
  }
  let order = KNOWN_ORDER;
  if (ordreFile) {
    order = fs.readFileSync(ordreFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    for (const n of order) if (!byName.has(n)) problems.push(`ORDRE.txt cite ${n}, introuvable.`);
  }
  const list = order.filter((n) => byName.has(n)).map((n) => byName.get(n));
  const ignored = [...byName.keys()].filter((n) => !order.includes(n));
  return { list, ignored, problems, dirs };
}

/* ------------------------------------------------------------------ */
/* Vérifications git                                                   */
/* ------------------------------------------------------------------ */

const WS = ['--whitespace=nowarn'];
const WS_CRLF = ['--whitespace=nowarn', '--ignore-whitespace'];

/** Vérifie un patch ; si les fins de ligne (CRLF) gênent, réessaie en les tolérant. */
function gitApplyCheck(ctx, file, reverse = false) {
  for (const flags of [WS, WS_CRLF]) {
    const r = G(ctx, ['apply', '--check', ...flags, ...(reverse ? ['-R'] : []), file]);
    if (r.ok) return { ok: true, message: '', flags, crlf: flags === WS_CRLF };
    if (flags === WS_CRLF) return { ok: false, message: (r.stderr || '').trim(), flags };
  }
}

/** Fichiers qui empêchent de créer un dossier voulu par un patch. */
export function findBlockers(ctx, patches) {
  const seen = new Map();
  for (const p of patches) {
    for (const target of patchTargets(p.buf)) {
      const parts = target.split('/');
      for (let i = 1; i < parts.length; i++) {
        const rel = parts.slice(0, i).join('/');
        let st;
        try { st = fs.lstatSync(absPath(ctx.root, rel)); } catch { continue; }
        if (!st.isDirectory() && !seen.has(rel)) seen.set(rel, { path: rel, size: st.size, patch: p.name });
      }
    }
  }
  return [...seen.values()];
}

function describeCheckError(msg) {
  const first = msg.split('\n').slice(0, 4).join('\n      ');
  return first || 'git apply a refusé le patch';
}

/* ------------------------------------------------------------------ */
/* Tests et secrets                                                    */
/* ------------------------------------------------------------------ */

function runTestGate(ctx) {
  const r = spawnSync(process.execPath, [path.join(ctx.root, 'scripts', 'test.mjs'), '--rapide'], {
    cwd: ctx.root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...ctx.env, SARRA_TEST_DEPTH: String(Number(ctx.env.SARRA_TEST_DEPTH || 0) + 1) },
    windowsHide: true,
  });
  return { ok: r.status === 0, output: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

function indent(text, pad = '      ', max = 40) {
  const lines = text.split(/\r?\n/);
  const cut = lines.length > max ? [...lines.slice(0, max), `… (${lines.length - max} lignes de plus)`] : lines;
  return cut.map((l) => pad + l).join('\n');
}

function stagedSecretProblems(ctx) {
  return scanFiles(stagedFiles(ctx.root), {
    read: (f) => readStaged(ctx.root, f),
    size: (f) => sizeStaged(ctx.root, f),
    maxFileMb: maxFileMbFromEnv(ctx.env),
  });
}

/** git add -A + contrôle des secrets + commit. Renvoie null si OK, sinon le texte du problème. */
function commitAll(ctx, message) {
  G(ctx, ['add', '-A']);
  const problems = stagedSecretProblems(ctx);
  if (problems.length) {
    G(ctx, ['reset', '-q']);
    return `Commit refusé, l'état contient des secrets ou des fichiers interdits :\n${formatFindings(problems)}`;
  }
  const r = G(ctx, [...identityArgs(ctx), 'commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
  return r.ok ? null : `git commit a échoué : ${(r.stderr || r.stdout).trim()}`;
}

function rollbackTo(ctx, commit) {
  G(ctx, ['reset', '-q', '--hard', commit]);
  G(ctx, ['clean', '-q', '-fd']);
}

/* ------------------------------------------------------------------ */
/* init                                                                */
/* ------------------------------------------------------------------ */

function ensureGitignore(ctx) {
  const file = absPath(ctx.root, '.gitignore');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const re = new RegExp(`${BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const next = re.test(old) ? old.replace(re, GITIGNORE_BLOCK) : `${old}${old && !old.endsWith('\n') ? '\n' : ''}${GITIGNORE_BLOCK}\n`;
  if (next !== old) fs.writeFileSync(file, next);
}

function detectApplied(ctx, patches, blockers) {
  const blocked = new Set(blockers.map((b) => b.patch));
  let frontier = patches.length;
  for (let i = 0; i < patches.length; i++) {
    if (blocked.has(patches[i].name) || gitApplyCheck(ctx, patches[i].file).ok) { frontier = i; break; }
  }
  const prefix = patches.slice(0, frontier);
  if (prefix.length) {
    const last = prefix[prefix.length - 1];
    if (!gitApplyCheck(ctx, last.file, true).ok) {
      return { error: `${last.name} n'est ni appliqué ni applicable sur ton dossier (modifié à la main ?). Rien n'est marqué comme appliqué.` };
    }
  }
  return { applied: prefix };
}

export function cmdInit(ctx, opts = {}) {
  const say = ctx.log;
  if (!gitAvailable()) { say('git est introuvable. Installe Git for Windows (https://git-scm.com) puis relance.'); return 1; }
  ensureGitignore(ctx);
  if (!isOwnRepo(ctx.root)) {
    const r = G(ctx, ['init', '-q', '-b', 'main']);
    if (!r.ok) { G(ctx, ['init', '-q']); }
    say('Dépôt git créé dans ce dossier.');
  }
  G(ctx, ['config', 'core.autocrlf', 'false']);
  G(ctx, ['config', 'core.safecrlf', 'false']);
  G(ctx, ['config', 'core.hooksPath', 'scripts/hooks']);
  try { fs.chmodSync(absPath(ctx.root, 'scripts/hooks/pre-commit'), 0o755); } catch { /* Windows */ }

  if (!hasCommits(ctx.root)) {
    const files = listProjectFiles(ctx.root);
    const problems = scanFiles(files, {
      read: (f) => readWorking(ctx.root, f),
      size: (f) => sizeWorking(ctx.root, f),
      maxFileMb: maxFileMbFromEnv(ctx.env),
    });
    if (problems.length) {
      say(`Je ne sauvegarde pas ton dossier tel quel :\n${formatFindings(problems)}\nCorrige (ou ajoute le fichier à .gitignore), puis relance init.`);
      return 1;
    }
    const err = commitAll(ctx, `${TAG} état de départ`);
    if (err) { say(err); return 1; }
    say(`État de départ sauvegardé (${files.length} fichiers, ${short(head(ctx))}).`);
  } else {
    say('Dépôt déjà initialisé.');
  }

  // Patchs déjà présents dans ce dossier : on les reconnaît, sans rien modifier.
  const reg = readRegistry(ctx);
  const found = findPatches(ctx, opts);
  for (const p of found.problems) say(`Attention : ${p}`);
  const candidates = found.list.filter((p) => !reg.patches.some((r) => r.name === p.name));
  if (!found.problems.length && candidates.length && !reg.patches.length) {
    const blockers = findBlockers(ctx, candidates);
    const det = detectApplied(ctx, candidates, blockers);
    if (det.error) {
      say(`Attention : ${det.error}`);
    } else if (det.applied.length) {
      const now = new Date().toISOString();
      reg.patches.push(...det.applied.map((p) => ({ name: p.name, sha256: p.sha, appliedAt: now, adopted: true })));
      writeRegistry(ctx, reg);
      const err = commitAll(ctx, `${TAG} registre : déjà présents : ${det.applied.map((p) => p.name).join(', ')}`);
      if (err) { say(err); return 1; }
      say(`Déjà appliqués (reconnus) : ${det.applied.map((p) => p.name).join(', ')}`);
    }
  }
  say('Prêt. Ensuite : node scripts/apply-patches.mjs status');
  return 0;
}

/* ------------------------------------------------------------------ */
/* status                                                              */
/* ------------------------------------------------------------------ */

function requireRepo(ctx) {
  if (!isOwnRepo(ctx.root) || !hasCommits(ctx.root)) {
    ctx.log("Ce dossier n'est pas encore préparé. Lance d'abord : node scripts/apply-patches.mjs init");
    return false;
  }
  return true;
}

function classify(reg, patches) {
  return patches.map((p) => {
    const r = reg.patches.find((x) => x.name === p.name);
    const state = !r ? 'a-appliquer' : r.sha256 === p.sha ? 'applique' : 'change';
    return { ...p, state, reg: r };
  });
}

export function cmdStatus(ctx, opts = {}) {
  const say = ctx.log;
  if (!requireRepo(ctx)) return 1;
  const found = findPatches(ctx, opts);
  const reg = readRegistry(ctx);
  const rows = classify(reg, found.list);
  const dirty = porcelain(ctx).length;
  say(`Dossier : ${ctx.root}`);
  say(`Dernier état sauvegardé : ${G(ctx, ['log', '-1', '--format=%h %s']).stdout.trim()}`);
  say(dirty ? `Modifications non sauvegardées : ${dirty} fichier(s) (elles seront sauvegardées avant le prochain patch).` : 'Aucune modification en attente.');
  say('');
  const label = { applique: 'appliqué      ', 'a-appliquer': 'à appliquer   ', change: 'FICHIER CHANGÉ' };
  for (const r of rows) {
    const extra = r.state === 'applique' ? `le ${r.reg.appliedAt.slice(0, 16).replace('T', ' ')}${r.reg.adopted ? ' (déjà là avant les outils)' : ''}` : r.state === 'change' ? 'le fichier .patch n\'est plus celui qui a été appliqué' : '';
    say(`  ${label[r.state]}  ${r.name}  ${extra}`);
  }
  if (!rows.length) say('  Aucun patch trouvé (cherché dans Patchs/ puis dans le dossier parent).');
  if (found.ignored.length) say(`\n  Ignorés (pas dans la liste connue, ajoute-les à ORDRE.txt) : ${found.ignored.join(', ')}`);
  for (const p of found.problems) say(`\nProblème : ${p}`);
  const pending = rows.filter((r) => r.state === 'a-appliquer');
  const blockers = findBlockers(ctx, pending);
  for (const b of blockers) {
    say(`\nBloqué : « ${b.path} » est un fichier (${b.size} octet${b.size > 1 ? 's' : ''}) alors que ${b.patch} veut y créer un dossier.${b.size === 0 ? ' Il est vide : « appliquer --supprimer-vides » le supprime.' : ' Il n\'est pas vide : déplace-le toi-même.'}`);
  }
  for (const r of rows.filter((x) => x.state === 'change')) {
    say(`\n${r.name} a été appliqué dans une autre version. Pour la remplacer : retour --avant ${r.name}, puis appliquer.`);
  }
  if (pending.length && !blockers.length && !found.problems.length) say(`\nProchaine commande : node scripts/apply-patches.mjs appliquer   (essai sans risque : --a-blanc)`);
  return 0;
}

/* ------------------------------------------------------------------ */
/* appliquer                                                           */
/* ------------------------------------------------------------------ */

function cloneForTrial(ctx) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sarra-essai-'));
  const dir = path.join(tmp, 'copie');
  const r = git(os.tmpdir(), ['clone', '-q', '--no-hardlinks', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ctx.root, dir]);
  if (!r.ok) { fs.rmSync(tmp, { recursive: true, force: true }); return { error: r.stderr.trim() }; }
  return { tmp, dir };
}

export async function cmdAppliquer(ctx, opts = {}) {
  const say = ctx.log;
  if (!requireRepo(ctx)) return 1;
  const found = findPatches(ctx, opts);
  if (found.problems.length) { for (const p of found.problems) say(`Problème : ${p}`); return 1; }
  let rows = classify(readRegistry(ctx), found.list);

  if (opts.fichiers?.length) {
    const wanted = opts.fichiers.map((f) => path.resolve(f));
    const extra = wanted.map((file) => {
      const buf = fs.readFileSync(file);
      return { name: path.basename(file), file, buf, sha: sha256(buf), size: buf.length };
    });
    rows = classify(readRegistry(ctx), extra);
  }
  const changed = rows.filter((r) => r.state === 'change');
  if (changed.length) {
    for (const r of changed) say(`${r.name} : une autre version est déjà appliquée. Fais « retour --avant ${r.name} » puis relance.`);
    return 1;
  }
  let pending = rows.filter((r) => r.state === 'a-appliquer');
  if (opts.jusqua) {
    const i = pending.findIndex((r) => r.name === opts.jusqua);
    if (i < 0) { say(`Patch inconnu ou déjà appliqué : ${opts.jusqua}`); return 1; }
    pending = pending.slice(0, i + 1);
  }
  if (!pending.length) { say('Rien à appliquer : tout est déjà en place.'); return 0; }

  const blockers = findBlockers(ctx, pending);
  const hard = blockers.filter((b) => b.size > 0 || !opts.supprimerVides);
  if (hard.length) {
    for (const b of hard) {
      say(`Bloqué : « ${b.path} » est un fichier (${b.size} octet${b.size > 1 ? 's' : ''}) alors que ${b.patch} veut y créer un dossier.`);
      say(b.size === 0 ? '  Il est vide : relance avec --supprimer-vides (il est sauvegardé dans git avant).' : '  Il n\'est pas vide : déplace-le toi-même, puis relance.');
    }
    return 1;
  }

  if (opts.aBlanc) {
    if (porcelain(ctx).length) {
      const err = commitAll(ctx, `${TAG} sauvegarde avant essai`);
      if (err) { say(err); return 1; }
      say(`Tes modifications ont été sauvegardées (${short(head(ctx))}) pour que l'essai les inclue.`);
    }
    const trial = cloneForTrial(ctx);
    if (trial.error) { say(`Essai impossible : ${trial.error}`); return 1; }
    say(`Essai à blanc dans une copie jetable (ton dossier n'est pas touché)…`);
    try {
      const sub = { ...ctx, root: trial.dir, patchDirs: found.dirs, log: (s = '') => say(`  | ${s}`) };
      const code = await cmdAppliquer(sub, { ...opts, aBlanc: false });
      say(code === 0 ? 'Essai réussi : tu peux lancer la même commande sans --a-blanc.' : 'Essai échoué : rien n\'a été modifié chez toi.');
      return code;
    } finally {
      fs.rmSync(trial.tmp, { recursive: true, force: true });
    }
  }

  // 1. Sauvegarde de l'état actuel
  if (porcelain(ctx).length) {
    const err = commitAll(ctx, `${TAG} sauvegarde avant ${pending[0].name}`);
    if (err) { say(err); return 1; }
    say(`Tes modifications ont été sauvegardées (${short(head(ctx))}).`);
  }

  // 2. Tests avant : si c'est déjà rouge, on ne peut pas juger les patchs
  if (!opts.sansTest && !opts.ignorerTestsInitiaux) {
    const base = runTestGate(ctx);
    if (!base.ok) {
      say(`Les tests échouent déjà AVANT d'appliquer quoi que ce soit :\n${indent(base.output)}`);
      say('Corrige d\'abord, ou relance avec --ignorer-tests-initiaux (déconseillé).');
      return 3;
    }
    say('Tests avant patch : OK.');
  }

  // 3. Un patch à la fois
  for (const p of pending) {
    const before = head(ctx);
    say(`\n> ${p.name}`);
    if (blockers.length) {
      for (const b of blockers.filter((x) => x.patch === p.name)) {
        fs.unlinkSync(absPath(ctx.root, b.path));
        say(`  fichier vide supprimé : ${b.path}`);
      }
    }
    const chk = gitApplyCheck(ctx, p.file);
    if (!chk.ok) {
      rollbackTo(ctx, before);
      say(`  REFUSÉ par git (rien n'a été modifié) :\n${indent(describeCheckError(chk.message), '      ')}`);
      say('  Le dossier a probablement été modifié à la main aux endroits que ce patch touche.');
      return 2;
    }
    const ap = G(ctx, ['apply', ...chk.flags, p.file]);
    if (chk.crlf) say('  (fins de ligne Windows CRLF tolérées)');
    if (!ap.ok) {
      rollbackTo(ctx, before);
      say(`  ÉCHEC à l'application, dossier remis comme avant :\n${indent(ap.stderr.trim())}`);
      return 2;
    }
    const reg = readRegistry(ctx);
    reg.patches.push({ name: p.name, sha256: p.sha, appliedAt: new Date().toISOString() });
    writeRegistry(ctx, reg);

    if (!opts.sansTest) {
      const t = runTestGate(ctx);
      if (!t.ok) {
        rollbackTo(ctx, before);
        say(`  TESTS ROUGES après ce patch, dossier remis comme avant :\n${indent(t.output)}`);
        return 3;
      }
      say('  appliqué, tests OK.');
    } else {
      say('  appliqué (tests sautés).');
    }
    const err = commitAll(ctx, `${TAG} appliqué : ${p.name} (sha256 ${short(p.sha)})`);
    if (err) { rollbackTo(ctx, before); say(`  ${err}\n  Dossier remis comme avant.`); return 4; }
  }
  say(`\nTerminé : ${pending.length} patch(s) appliqué(s) et testés.`);
  say('Pour revenir en arrière : node scripts/apply-patches.mjs retour');
  return 0;
}

/* ------------------------------------------------------------------ */
/* retour                                                              */
/* ------------------------------------------------------------------ */

export function cmdRetour(ctx, opts = {}) {
  const say = ctx.log;
  if (!requireRepo(ctx)) return 1;
  const log = G(ctx, ['log', '--format=%H%x09%s', '-n', '500']).stdout.split('\n').filter(Boolean).map((l) => {
    const [hash, ...rest] = l.split('\t');
    return { hash, subject: rest.join('\t') };
  });
  const applied = log.filter((c) => c.subject.startsWith(`${TAG} appliqué : `));
  if (!applied.length) { say('Aucun patch appliqué par le script : rien à annuler.'); return 1; }
  let target;
  if (opts.avant) {
    target = applied.find((c) => c.subject.startsWith(`${TAG} appliqué : ${opts.avant} `));
    if (!target) { say(`Patch non trouvé dans l'historique : ${opts.avant}`); return 1; }
  } else {
    target = applied[0];
  }
  const parent = G(ctx, ['rev-parse', `${target.hash}~1`]);
  if (!parent.ok) { say('Impossible de trouver l\'état précédent.'); return 1; }
  if (porcelain(ctx).length) {
    const err = commitAll(ctx, `${TAG} sauvegarde avant retour`);
    if (err) { say(err); return 1; }
    say(`Tes modifications non sauvegardées sont gardées dans le commit ${short(head(ctx))} (git reflog pour le retrouver).`);
  }
  const undone = applied.slice(0, applied.indexOf(target) + 1).map((c) => c.subject.replace(`${TAG} appliqué : `, '').replace(/ \(sha256.*$/, ''));
  rollbackTo(ctx, parent.stdout.trim());
  say(`Retour effectué. Patch(s) annulé(s) : ${undone.join(', ')}.`);
  say(`Dossier revenu à : ${G(ctx, ['log', '-1', '--format=%h %s']).stdout.trim()}`);
  return 0;
}

/* ------------------------------------------------------------------ */
/* Ligne de commande                                                   */
/* ------------------------------------------------------------------ */

export const HELP = `Application sûre des patchs de Sarra

  node scripts/apply-patches.mjs init                  à faire une fois
  node scripts/apply-patches.mjs status                où en est-on ?
  node scripts/apply-patches.mjs appliquer [options]   applique les patchs manquants
  node scripts/apply-patches.mjs retour [--avant NOM]  annule le dernier patch (ou tout depuis NOM)

Options de « appliquer » :
  --a-blanc                    essai complet dans une copie jetable, ton dossier n'est pas touché
  --jusqua NOM                 s'arrête après ce patch
  --supprimer-vides            supprime un fichier VIDE qui bloque la création d'un dossier
  --sans-test                  n'exécute pas les tests (déconseillé)
  --ignorer-tests-initiaux     continue même si les tests sont rouges avant le patch
  --dossier CHEMIN             cherche les .patch ici plutôt que dans Patchs/ puis le dossier parent
  FICHIER.patch ...            applique ces fichiers précis, dans cet ordre`;

export function parseArgs(argv) {
  const cmd = argv[0];
  const opts = { fichiers: [] };
  const takes = new Set(['--jusqua', '--avant', '--dossier']);
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (takes.has(a)) { opts[a.slice(2)] = argv[++i]; continue; }
    if (a === '--a-blanc') opts.aBlanc = true;
    else if (a === '--supprimer-vides') opts.supprimerVides = true;
    else if (a === '--sans-test') opts.sansTest = true;
    else if (a === '--ignorer-tests-initiaux') opts.ignorerTestsInitiaux = true;
    else if (a.startsWith('--')) opts.inconnue = a;
    else opts.fichiers.push(a);
  }
  return { cmd, opts };
}

export async function main(argv, ctx = makeCtx()) {
  const { cmd, opts } = parseArgs(argv);
  if (opts.inconnue) { ctx.log(`Option inconnue : ${opts.inconnue}\n\n${HELP}`); return 1; }
  switch (cmd) {
    case 'init': return cmdInit(ctx, opts);
    case 'status': case 'statut': return cmdStatus(ctx, opts);
    case 'appliquer': case 'apply': return cmdAppliquer(ctx, opts);
    case 'retour': case 'rollback': return cmdRetour(ctx, opts);
    default: ctx.log(HELP); return cmd && cmd !== '--aide' && cmd !== '--help' ? 1 : 0;
  }
}

export { makeCtx };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main(process.argv.slice(2)).then((code) => process.exit(code));
