'use strict';

/**
 * static-guard.js — résolution sûre des chemins du serveur statique local.
 *
 * Remplace l'ancien test `DENY.has(pathname)` fait AVANT `path.normalize`,
 * contournable par `/desktop//state.json`, `/Desktop/State.json` (NTFS ignore
 * la casse) ou `/desktop/state.json.` (Windows ignore les points finaux).
 *
 * Ici, le chemin est d'abord découpé et nettoyé, puis comparé en minuscules.
 * Aucune dépendance : testable avec `node --test` hors Electron.
 */

const path = require('path');

const DENIED_BASENAMES = new Set([
  '.secret',
  'keys.json',
  'appkeys.json',
  'usage.json',
  '.local-token'
]);

/**
 * @param {string} relPosix chemin relatif à la racine, séparé par « / »
 * @returns {boolean} true si le fichier ne doit jamais être servi
 */
function isDeniedRelative(relPosix) {
  const parts = String(relPosix || '').toLowerCase().split('/').filter(Boolean);
  if (!parts.length) return false;

  if (parts.includes('.git')) return true;

  for (let i = 0; i < parts.length - 1; i += 1) {
    if (parts[i] === 'free-voice-api' && parts[i + 1] === 'data') return true;
  }

  const base = parts[parts.length - 1];
  if (base.startsWith('.env')) return true;           // .env, .env.development…
  if (base.startsWith('state.json')) return true;     // state.json et ses copies .tmp-/.corrupt-
  if (base.endsWith('.log') || base.includes('.log.')) return true;
  if (DENIED_BASENAMES.has(base)) return true;
  return false;
}

/**
 * @param {string} root      racine servie (chemin absolu)
 * @param {string} rawPath   `URL.pathname` brut (encore encodé)
 * @returns {{ ok: true, filePath: string, rel: string } | { ok: false, status: number }}
 */
function resolveStaticPath(root, rawPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(rawPath || ''));
  } catch (_) {
    return { ok: false, status: 400 };
  }

  // NUL, antislash (séparateur Windows) et « : » (flux NTFS `fichier::$DATA`).
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes(':')) {
    return { ok: false, status: 403 };
  }

  const clean = [];
  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return { ok: false, status: 403 };
    // Windows ignore les points et espaces finaux : `state.json.` == `state.json`.
    if (/[. ]$/.test(segment)) return { ok: false, status: 403 };
    // Noms courts 8.3 de Windows (`STATE~1.JSO` désigne `state.json`) : aucun fichier légitime n'en porte.
    if (/~\d/.test(segment)) return { ok: false, status: 403 };
    clean.push(segment);
  }

  const rel = clean.join('/');
  if (isDeniedRelative(rel)) return { ok: false, status: 403 };

  const filePath = path.join(root, ...clean);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (filePath !== root && !filePath.startsWith(rootWithSep)) {
    return { ok: false, status: 403 };
  }
  return { ok: true, filePath, rel };
}

module.exports = { isDeniedRelative, resolveStaticPath };
