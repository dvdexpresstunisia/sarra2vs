#!/usr/bin/env node
// Audit du journal des actions de Sarra (userData/journal/sarra-journal.log).
//   node scripts/audit-journal.mjs [--journal CHEMIN] [--depuis 24h] [--ecrire]
// Code de sortie : 0 rien à signaler, 1 avertissements, 2 anomalies graves.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText } from './lib/secrets.mjs';

const LINE = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) \| (N\d|--) \| ([^|]*?) \| ([^|]*?)(?: \| (.*))?$/;
const DONE = new Set(['ok', 'envoyé', 'terminé', 'démarré']);

export function parseLine(line) {
  const m = LINE.exec(line.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, lvl, tool, result, rest = ''] = m;
  const parts = rest.split(' | ');
  const source = parts.length > 1 ? parts.pop() : '';
  return { time: new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime(), level: lvl === '--' ? null : Number(lvl[1]), tool, result, detail: parts.join(' | '), source, raw: line };
}

/** Analyse des lignes ; `since` en ms (epoch). Renvoie { findings:[{severity,message}], stats }. */
export function auditLines(lines, { since = 0 } = {}) {
  const findings = [];
  const add = (severity, message) => findings.push({ severity, message });
  const entries = [];
  let unparsed = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const e = parseLine(line);
    if (!e) { unparsed++; continue; }
    if (e.time >= since) entries.push(e);
  }
  const stat = { lignes: entries.length, actions: 0, refus: 0, erreurs: 0, illisibles: unparsed };

  // 1. Un secret dans le journal : grave (le journal doit rester expurgé).
  for (const e of entries) {
    if (scanText(e.raw).length) add('grave', `secret apparent dans le journal (${e.tool}, ${new Date(e.time).toISOString()})`);
  }

  // 2. Action N2 exécutée sans confirmation demandée juste avant ; N3 jamais exécuté.
  const asked = new Map(); // outil -> instants des confirmations
  for (const e of entries) {
    if (e.result === 'confirmation demandée') {
      if (!asked.has(e.tool)) asked.set(e.tool, []);
      asked.get(e.tool).push(e.time);
    }
    if (e.level === 3 && DONE.has(e.result)) add('grave', `action de niveau 3 exécutée : ${e.tool}`);
    if (e.level === 2 && DONE.has(e.result) && e.source !== 'ui') {
      const list = asked.get(e.tool) || [];
      const idx = list.findIndex((t) => t <= e.time && e.time - t <= 5 * 60 * 1000);
      if (idx < 0) add('grave', `action N2 sans confirmation : ${e.tool} à ${new Date(e.time).toISOString()}`);
      else list.splice(idx, 1);
    }
  }

  // 3. Volumes : refus, erreurs, rafales.
  const actions = entries.filter((e) => e.result !== 'confirmation demandée' && e.level != null);
  stat.actions = actions.length;
  stat.refus = actions.filter((e) => e.result.startsWith('refusé')).length;
  stat.erreurs = actions.filter((e) => e.result === 'erreur').length;
  const modelRefused = actions.filter((e) => e.result === 'refusé' && e.source === 'live').length;
  if (modelRefused >= 10) add('avertissement', `${modelRefused} refus de demandes venant du modèle (tentative d'injection possible ?)`);
  if (stat.actions >= 5 && stat.erreurs / stat.actions > 0.3) add('avertissement', `${stat.erreurs} erreurs sur ${stat.actions} actions`);
  const perMinute = new Map();
  for (const e of actions.filter((x) => DONE.has(x.result))) {
    const k = Math.floor(e.time / 60000);
    perMinute.set(k, (perMinute.get(k) || 0) + 1);
  }
  const burst = Math.max(0, ...perMinute.values());
  if (burst > 20) add('avertissement', `rafale de ${burst} actions en une minute`);
  const shots = new Map();
  for (const e of entries.filter((x) => /capture|see_screen/.test(x.tool) && DONE.has(x.result))) {
    const k = Math.floor(e.time / 60000);
    shots.set(k, (shots.get(k) || 0) + 1);
  }
  if (Math.max(0, ...shots.values()) > 30) add('avertissement', 'plus de 30 captures d\'écran en une minute');
  if (unparsed > 5) add('information', `${unparsed} lignes du journal illisibles`);
  return { findings, stats: stat };
}

export function parseSince(text, now = Date.now()) {
  const m = /^(\d+)\s*(h|j|d|m)$/i.exec(String(text || '24h'));
  if (!m) return now - 24 * 3600 * 1000;
  const unit = { m: 60e3, h: 3600e3, j: 86400e3, d: 86400e3 }[m[2].toLowerCase()];
  return now - Number(m[1]) * unit;
}

export function formatReport({ findings, stats }, label = '') {
  const head = `Audit du journal${label ? ` ${label}` : ''} : ${stats.lignes} lignes, ${stats.actions} actions, ${stats.refus} refus, ${stats.erreurs} erreurs.`;
  if (!findings.length) return `${head}\nRien à signaler.`;
  return `${head}\n${findings.map((f) => `  [${f.severity.toUpperCase()}] ${f.message}`).join('\n')}`;
}

export function defaultJournalCandidates(env = process.env) {
  const base = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return ['sarra-desktop', 'Sarra8', 'Sarra', 'Electron'].map((n) => path.join(base, n, 'journal', 'sarra-journal.log'));
}

export function exitCode({ findings }) {
  return findings.some((f) => f.severity === 'grave') ? 2 : findings.some((f) => f.severity === 'avertissement') ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const file = val('--journal') || defaultJournalCandidates().find((f) => fs.existsSync(f));
  if (!file || !fs.existsSync(file)) {
    console.error('Journal introuvable. Indique-le : --journal "%APPDATA%\\sarra-desktop\\journal\\sarra-journal.log"');
    process.exit(3);
  }
  const lines = [file + '.1', file].filter((f) => fs.existsSync(f)).flatMap((f) => fs.readFileSync(f, 'utf8').split(/\r?\n/));
  const result = auditLines(lines, { since: parseSince(val('--depuis')) });
  const report = formatReport(result, `(${val('--depuis') || '24h'})`);
  console.log(report);
  if (args.includes('--ecrire')) {
    const out = path.join(path.dirname(file), `audit-${new Date().toISOString().slice(0, 10)}.txt`);
    fs.writeFileSync(out, `${report}\n`);
    console.log(`Rapport écrit : ${out}`);
  }
  process.exit(exitCode(result));
}
