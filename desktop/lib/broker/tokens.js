'use strict';

/**
 * tokens.js — jetons de validation à usage unique pour les actions de niveau 2.
 *
 * Un jeton :
 *  - n'est créé que par le processus principal, après un clic de l'utilisateur ;
 *  - est lié à l'empreinte de l'action exacte (outil + arguments) ;
 *  - ne sert qu'une fois : il est retiré dès qu'on le présente, même pour une autre action ;
 *  - expire (60 s par défaut) ;
 *  - est révoqué par l'arrêt d'urgence.
 */

const crypto = require('crypto');
const { canonicalize } = require('./schema');

function fingerprint(tool, args) {
  return crypto.createHash('sha256').update(`${tool}\n${canonicalize(args)}`).digest('hex');
}

function createTokenStore({ ttlMs = 60000, now = Date.now, randomHex } = {}) {
  const tokens = new Map();
  const makeToken = randomHex || (() => crypto.randomBytes(32).toString('hex'));

  function prune() {
    const t = now();
    for (const [token, entry] of tokens) if (entry.expiresAt <= t) tokens.delete(token);
  }

  /** @returns {{token:string, fingerprint:string, expiresAt:number}} */
  function mint(tool, args) {
    prune();
    const token = makeToken();
    const entry = { fingerprint: fingerprint(tool, args), expiresAt: now() + ttlMs };
    tokens.set(token, entry);
    return { token, ...entry };
  }

  /**
   * Consomme un jeton pour une action donnée.
   * @returns {{ok:true}|{ok:false,reason:'absent'|'inconnu'|'expiré'|'autre action'}}
   */
  function consume(token, tool, args) {
    if (typeof token !== 'string' || !token) return { ok: false, reason: 'absent' };
    const entry = tokens.get(token);
    if (!entry) return { ok: false, reason: 'inconnu' };
    tokens.delete(token); // usage unique : retiré dans tous les cas
    if (entry.expiresAt <= now()) return { ok: false, reason: 'expiré' };
    if (entry.fingerprint !== fingerprint(tool, args)) return { ok: false, reason: 'autre action' };
    return { ok: true };
  }

  function revokeAll() {
    const count = tokens.size;
    tokens.clear();
    return count;
  }

  return { mint, consume, revokeAll, size: () => { prune(); return tokens.size; } };
}

module.exports = { createTokenStore, fingerprint };
