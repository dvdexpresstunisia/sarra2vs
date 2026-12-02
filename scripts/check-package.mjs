#!/usr/bin/env node
// Contrôle du contenu du paquet Electron (desktop/package.json > build).
//   node scripts/check-package.mjs                       configuration seulement
//   node scripts/check-package.mjs --liste fichiers.txt  + liste de ce qui est dans le paquet
//   (liste : npx @electron/asar list desktop/dist/.../resources/app.asar > fichiers.txt)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { forbiddenReason } from './lib/secrets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Exclusions que `build.files` doit contenir (motif accepté -> explication). */
const REQUIRED_EXCLUDES = [
  { any: ['!tests/**', '!**/tests/**', '!tests', '!tests/**/*'], why: 'les tests (dossier tests/)' },
  { any: ['!state.json', '!**/state.json'], why: 'state.json (clés API)' },
  { any: ['!.env*', '!**/.env*', '!.env.*', '!.env.development'], why: 'les fichiers .env' },
  { any: ['!**/*.log', '!*.log'], why: 'les journaux (*.log)' },
];

export function checkConfig(pkg, { root = ROOT } = {}) {
  const problems = [];
  const build = pkg.build || {};
  const files = Array.isArray(build.files) ? build.files : [];
  if (!files.length) problems.push('build.files est absent : tout le dossier serait empaqueté.');
  for (const req of REQUIRED_EXCLUDES) {
    if (!req.any.some((p) => files.includes(p))) problems.push(`build.files n'exclut pas ${req.why} (ajoute « ${req.any[0]} »).`);
  }
  if (build.asar === false) problems.push('build.asar est désactivé : le code serait lisible tel quel dans le paquet.');
  for (const r of build.extraResources || []) {
    const from = typeof r === 'string' ? r : r.from;
    if (from && !fs.existsSync(path.resolve(root, 'desktop', from))) problems.push(`extraResources : « ${from} » est introuvable.`);
  }
  return problems;
}

/** Liste des fichiers réellement empaquetés (un chemin par ligne). */
export function checkList(text) {
  const problems = [];
  for (const raw of text.split(/\r?\n/)) {
    const f = raw.trim().replace(/\\/g, '/').replace(/^\//, '');
    if (!f) continue;
    const why = forbiddenReason(f);
    if (why) problems.push(`${f} : ${why}`);
    else if (/(^|\/)tests\//.test(f) || /\.test\.(cjs|mjs|js)$/.test(f)) problems.push(`${f} : fichier de test dans le paquet`);
  }
  return problems;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const pkgFile = path.join(ROOT, 'desktop', 'package.json');
  const problems = checkConfig(JSON.parse(fs.readFileSync(pkgFile, 'utf8')));
  const i = process.argv.indexOf('--liste');
  if (i >= 0) problems.push(...checkList(fs.readFileSync(process.argv[i + 1], 'utf8')));
  if (problems.length) {
    console.error(`Paquet : ${problems.length} problème(s)\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
  console.log('Paquet : configuration correcte.');
}
