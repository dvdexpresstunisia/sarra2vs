'use strict';

/**
 * journal.js — journal des actions, une ligne lisible par action.
 *
 *   2026-12-02 02:41:07 | N2 | type_text | refusé | sans jeton | live
 *
 * Jamais d'image, de secret ni de texte intégral : le détail est tronqué et
 * expurgé (clés API, jetons, blocs base64, images en data:).
 */

const fs = require('fs');
const path = require('path');

const MAX_DETAIL = 120;
const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /fva_live_[0-9A-Za-z_-]+/g,
  /\bsk-[0-9A-Za-z_-]{16,}/g,
  /\bgh[pousr]_[0-9A-Za-z]{20,}/g,
  /Bearer\s+[0-9A-Za-z._~+/=-]{12,}/gi,
  /data:[a-z]+\/[a-z0-9.+-]+;base64,[0-9A-Za-z+/=]*/gi,
  /[0-9A-Za-z+/_=-]{60,}/g,
  /\b[0-9a-f]{40,}\b/gi
];

function sanitize(value, max = MAX_DETAIL) {
  let text = String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').replace(/\|/g, '¦');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[masqué]');
  text = text.replace(/\s{2,}/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const pad = (n) => String(n).padStart(2, '0');
function formatTime(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * @param {{file?:string, maxBytes?:number, keep?:number, now?:()=>number, fsImpl?:object, logger?:object}} [options]
 */
function createJournal({ file = null, maxBytes = 1000000, keep = 300, now = Date.now, fsImpl = fs, logger = console } = {}) {
  const lines = [];
  let warned = false;

  function persist(line) {
    if (!file) return;
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fsImpl.statSync(file).size > maxBytes) fsImpl.renameSync(file, `${file}.1`);
      } catch (_) { /* fichier absent : rien à faire tourner */ }
      fsImpl.appendFileSync(file, `${line}\n`, 'utf8');
    } catch (err) {
      if (!warned) {
        warned = true;
        logger.warn(`[journal] écriture impossible : ${err && err.message ? err.message : err}`);
      }
    }
  }

  /**
   * @param {{tool?:string, level?:number|string, result:string, detail?:string, source?:string}} entry
   * @returns {string} la ligne écrite
   */
  function record({ tool = '-', level = '-', result, detail = '', source = '' }) {
    const levelText = level === '-' ? '--' : `N${level}`;
    const parts = [formatTime(now()), levelText, sanitize(tool, 40), sanitize(result, 40)];
    const info = sanitize(detail);
    if (info) parts.push(info);
    if (source) parts.push(sanitize(source, 20));
    const line = parts.join(' | ');
    lines.push(line);
    if (lines.length > keep) lines.splice(0, lines.length - keep);
    persist(line);
    return line;
  }

  const tail = (count = 50) => lines.slice(-Math.max(0, count));

  return { record, tail, sanitize };
}

module.exports = { createJournal, sanitize, formatTime };
