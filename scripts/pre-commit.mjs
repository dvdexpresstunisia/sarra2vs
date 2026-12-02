#!/usr/bin/env node
// Hook git pre-commit : refuse un commit qui contient une clé, un fichier interdit
// (state.json, .env…), un fichier trop gros ou un fichier JS qui ne compile pas.
// Les tests complets ne tournent que si SARRA_PRECOMMIT_TESTS=1.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkSecrets } from './check-secrets.mjs';
import { formatFindings } from './lib/secrets.mjs';
import { git, stagedFiles } from './lib/files.mjs';
import { syntaxTargets, checkSyntax } from './test.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function runPreCommit({ root = ROOT, env = process.env, log = console.error } = {}) {
  const problems = [];

  const { findings } = checkSecrets({ root, mode: 'staged', env });
  if (findings.length) problems.push(`Secrets / fichiers interdits :\n${formatFindings(findings)}`);

  const staged = new Set(stagedFiles(root));
  const targets = syntaxTargets(root).filter((f) => staged.has(f));
  const bad = await checkSyntax(root, targets);
  if (bad.length) {
    problems.push(
      `Fichiers JS qui ne compilent pas :\n${bad.map((b) => `  ${b.file} — ${b.message}`).join('\n')}\n  (faux positif ? git commit --no-verify)`,
    );
  }

  if (!problems.length && env.SARRA_PRECOMMIT_TESTS === '1') {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'test.mjs'), '--seulement=tests', '--rapide'], {
      cwd: root, stdio: 'inherit', env,
    });
    if (r.status !== 0) problems.push('Les tests échouent (SARRA_PRECOMMIT_TESTS=1).');
  }

  if (problems.length) {
    log(`\nCommit refusé.\n\n${problems.join('\n\n')}\n`);
    return 1;
  }
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const root = top.ok ? path.resolve(top.stdout.trim()) : ROOT;
  runPreCommit({ root }).then((code) => process.exit(code));
}
