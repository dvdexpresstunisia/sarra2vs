#!/usr/bin/env node
// Veille des dépendances : paquets en retard et failles connues (npm outdated + npm audit).
//   node scripts/deps-watch.mjs [--ecrire]      (réseau nécessaire)
// Code de sortie : 0 rien de notable, 1 mises à jour majeures ou failles modérées, 2 failles élevées/critiques.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const major = (v) => Number(String(v).split('.')[0]);

/** Sortie de `npm outdated --json` -> paquets dont la version majeure disponible dépasse l'installée. */
export function summarizeOutdated(json) {
  const out = [];
  for (const [name, info] of Object.entries(json || {})) {
    const cur = info.current || info.wanted;
    const latest = info.latest;
    if (!cur || !latest) { if (!cur && latest) out.push({ name, current: '(non installé)', latest, major: false }); continue; }
    out.push({ name, current: cur, latest, major: major(latest) > major(cur) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Sortie de `npm audit --json` -> décompte par gravité. */
export function summarizeAudit(json) {
  const v = (json && json.metadata && json.metadata.vulnerabilities) || {};
  const n = (k) => Number(v[k] || 0);
  return { info: n('info'), low: n('low'), moderate: n('moderate'), high: n('high'), critical: n('critical') };
}

export function verdict(projects) {
  let code = 0;
  for (const p of projects) {
    if (p.audit.high || p.audit.critical) code = 2;
    else if ((p.audit.moderate || p.outdated.some((o) => o.major)) && code < 1) code = 1;
  }
  return code;
}

export function formatReport(projects) {
  const lines = [];
  for (const p of projects) {
    lines.push(`${p.name} :`);
    if (p.error) { lines.push(`  impossible à analyser : ${p.error}`); continue; }
    const a = p.audit;
    lines.push(`  failles : ${a.critical} critiques, ${a.high} élevées, ${a.moderate} modérées, ${a.low} faibles`);
    const late = p.outdated.filter((o) => o.major);
    lines.push(late.length ? `  mises à jour majeures disponibles : ${late.map((o) => `${o.name} ${o.current} → ${o.latest}`).join(', ')}` : '  aucune mise à jour majeure en attente');
    lines.push(`  autres retards : ${p.outdated.length - late.length}`);
  }
  return lines.join('\n');
}

function npm(cwd, args) {
  const r = spawnSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  let json = null;
  try { json = JSON.parse(r.stdout || '{}'); } catch { /* sortie vide */ }
  return { json, status: r.status, stderr: r.stderr || '' };
}

export function analyze(dir, name) {
  if (!fs.existsSync(path.join(dir, 'package.json'))) return null;
  if (!fs.existsSync(path.join(dir, 'node_modules'))) return { name, error: 'node_modules absent (npm install d\'abord)', audit: {}, outdated: [] };
  // npm outdated et npm audit renvoient un code non nul quand ils trouvent quelque chose : normal.
  const out = npm(dir, ['outdated', '--json']);
  const aud = npm(dir, ['audit', '--json']);
  if (!aud.json || !aud.json.metadata) return { name, error: `npm audit sans résultat (${aud.stderr.split('\n')[0] || 'réseau ?'})`, audit: {}, outdated: [] };
  return { name, audit: summarizeAudit(aud.json), outdated: summarizeOutdated(out.json) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const projects = ['desktop', 'free-voice-api'].map((d) => analyze(path.join(ROOT, d), d)).filter(Boolean);
  const report = formatReport(projects);
  console.log(report);
  if (process.argv.includes('--ecrire')) {
    const out = path.join(ROOT, `deps-${new Date().toISOString().slice(0, 10)}.txt`);
    fs.writeFileSync(out, `${report}\n`);
    console.log(`Rapport écrit : ${out}`);
  }
  process.exit(verdict(projects.map((p) => ({ ...p, audit: p.audit || {} }))));
}
