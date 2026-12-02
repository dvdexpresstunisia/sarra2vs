#!/usr/bin/env node
// Cherche des clés / secrets et des fichiers interdits.
//   node scripts/check-secrets.mjs --all       tout le projet (défaut)
//   node scripts/check-secrets.mjs --staged    ce qui est prêt à être commité
//   node scripts/check-secrets.mjs fichier...  fichiers précis
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanFiles, formatFindings } from './lib/secrets.mjs';
import {
  isOwnRepo, listProjectFiles, readWorking, sizeWorking,
  stagedFiles, readStaged, sizeStaged, maxFileMbFromEnv,
} from './lib/files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** mode : 'all' | 'staged' | 'files'. Renvoie { findings, count }. */
export function checkSecrets({ root = ROOT, mode = 'all', files = [], env = process.env } = {}) {
  const maxFileMb = maxFileMbFromEnv(env);
  if (mode === 'staged') {
    const list = stagedFiles(root);
    return {
      count: list.length,
      findings: scanFiles(list, { read: (f) => readStaged(root, f), size: (f) => sizeStaged(root, f), maxFileMb }),
    };
  }
  const own = isOwnRepo(root);
  const list = mode === 'files' ? files : listProjectFiles(root);
  return {
    count: list.length,
    // hors dépôt, les fichiers locaux (state.json…) sont déjà écartés de la liste
    findings: scanFiles(list, {
      read: (f) => readWorking(root, f),
      size: (f) => sizeWorking(root, f),
      maxFileMb,
      checkForbidden: own || mode === 'files',
    }),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const mode = args.includes('--staged') ? 'staged' : args.some((a) => !a.startsWith('--')) ? 'files' : 'all';
  const files = args.filter((a) => !a.startsWith('--')).map((a) => path.relative(ROOT, path.resolve(a)).split(path.sep).join('/'));
  const { findings, count } = checkSecrets({ mode, files });
  if (findings.length) {
    console.error(`Secrets : ${findings.length} problème(s) sur ${count} fichier(s).\n${formatFindings(findings)}`);
    process.exit(1);
  }
  console.log(`Secrets : ${count} fichier(s) analysé(s), rien à signaler.`);
}
