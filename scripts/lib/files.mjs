// Aides communes : appels git, liste des fichiers du projet, lecture du contenu indexé.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { forbiddenReason } from './secrets.mjs';

export const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'Patchs']);

/** Exécute git dans `root`. Ne lève jamais : renvoie { ok, status, stdout, stderr }. */
export function git(root, args, { input, buffer = false } = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root,
    input,
    encoding: buffer ? 'buffer' : 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) {
    return { ok: false, status: -1, stdout: buffer ? Buffer.alloc(0) : '', stderr: `git introuvable ou illisible : ${r.error.message}` };
  }
  return { ok: r.status === 0, status: r.status, stdout: r.stdout, stderr: buffer ? r.stderr.toString('utf8') : r.stderr };
}

export function gitAvailable() {
  return git(process.cwd(), ['--version']).ok;
}

/** Vrai si `root` est lui-même la racine d'un dépôt (pas un dossier d'un dépôt parent). */
export function isOwnRepo(root) {
  return fs.existsSync(path.join(root, '.git')) && git(root, ['rev-parse', '--git-dir']).ok;
}

export function hasCommits(root) {
  return git(root, ['rev-parse', '--verify', '-q', 'HEAD']).ok;
}

function walk(root, dir, out) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, rel, out);
    } else if (e.isFile()) {
      out.push(rel);
    }
  }
}

/**
 * Fichiers du projet, chemins relatifs avec « / ».
 * Dans un dépôt : ce que git suit ou verrait (hors .gitignore).
 * Sinon : parcours du dossier, sans les fichiers qui n'ont rien à faire dans git (state.json, .env…).
 */
export function listProjectFiles(root) {
  if (isOwnRepo(root)) {
    const r = git(root, ['ls-files', '-co', '--exclude-standard', '-z']);
    if (r.ok) {
      return [...new Set(r.stdout.split('\0').filter(Boolean))].filter((f) => fs.existsSync(path.join(root, f))).sort();
    }
  }
  const out = [];
  walk(root, '', out);
  return out.filter((f) => !forbiddenReason(f)).sort();
}

export function absPath(root, rel) {
  return path.join(root, ...rel.split('/'));
}

export function readWorking(root, rel) {
  try {
    return fs.readFileSync(absPath(root, rel));
  } catch {
    return null;
  }
}

export function sizeWorking(root, rel) {
  try {
    return fs.statSync(absPath(root, rel)).size;
  } catch {
    return null;
  }
}

/** Fichiers indexés (git add) à valider. */
export function stagedFiles(root) {
  const r = git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']);
  return r.ok ? r.stdout.split('\0').filter(Boolean) : [];
}

export function readStaged(root, rel) {
  const r = git(root, ['cat-file', '-p', `:${rel}`], { buffer: true });
  return r.ok ? r.stdout : null;
}

export function sizeStaged(root, rel) {
  const r = git(root, ['cat-file', '-s', `:${rel}`]);
  return r.ok ? Number(r.stdout.trim()) : null;
}

export const maxFileMbFromEnv = (env = process.env) => {
  const n = Number(env.SARRA_MAX_FILE_MB);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
