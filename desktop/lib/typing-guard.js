'use strict';

/**
 * typing-guard.js — toute saisie dans une autre application passe par ici.
 *
 * Règles (phase 0 du cahier des charges V2.2, outil de niveau 2) :
 *  - la confirmation vient du processus principal (boîte de dialogue native),
 *    jamais du modèle ni d'un « oui » prononcé ;
 *  - jamais de touche Entrée envoyée (le paramètre `pressEnter` n'existe plus) ;
 *  - une seule confirmation à la fois : un modèle qui enchaîne les appels ne
 *    peut pas noyer l'utilisateur sous les boîtes de dialogue.
 *
 * Aucune dépendance : `confirm`, `typeText` et `sleep` sont injectés.
 */

const MAX_CHARS = 5000;
const DEFAULT_SETTLE_MS = 250;

function createTypingGuard({ confirm, typeText, settleMs = DEFAULT_SETTLE_MS, sleep } = {}) {
  if (typeof confirm !== 'function') throw new TypeError('createTypingGuard: confirm est requis');
  if (!typeText || typeof typeText.typeIntoActiveField !== 'function') {
    throw new TypeError('createTypingGuard: typeText.typeIntoActiveField est requis');
  }
  const wait = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let pending = false;

  /**
   * @param {string} text
   * @param {{ source?: 'live' | 'chat' | 'ipc' }} [opts]
   */
  async function guardedType(text, { source = 'ipc' } = {}) {
    const value = String(text == null ? '' : text);
    if (!value.trim()) return { ok: false, error: 'Texte vide.' };
    if (value.length > MAX_CHARS) {
      return { ok: false, error: `Texte trop long (${MAX_CHARS} caractères max).` };
    }
    if (pending) {
      return { ok: false, busy: true, error: 'Une confirmation de saisie est déjà en attente.' };
    }

    pending = true;
    let accepted = false;
    try {
      accepted = (await confirm({ text: value, source })) === true;
    } catch (_) {
      accepted = false;
    } finally {
      pending = false;
    }
    if (!accepted) {
      return { ok: false, declined: true, error: "Saisie refusée par l'utilisateur." };
    }

    // Laisse Windows rendre le focus à la fenêtre qui était active avant la boîte.
    await wait(settleMs);
    return typeText.typeIntoActiveField(value, { pressEnter: false });
  }

  return { guardedType };
}

module.exports = { createTypingGuard, MAX_CHARS };
