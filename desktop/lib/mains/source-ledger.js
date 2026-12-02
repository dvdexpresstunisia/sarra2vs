'use strict';

/**
 * source-ledger.js — mémoire des recherches web de la conversation (cahier V2.2, §6 : « les sources sont
 * conservées pour les rapports »).
 *
 * Uniquement en mémoire vive : rien n'est écrit sur le disque, tout disparaît à la fermeture de l'application ou
 * après deux heures. Seul un rapport (demandé par l'utilisateur, écrit dans Documents\Sarra) en garde une trace.
 */

const MAX_SEARCHES = 20;
const MAX_ANSWER_CHARS = 4000;
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;

function createSourceLedger({ now = Date.now, ttlMs = DEFAULT_TTL_MS, maxSearches = MAX_SEARCHES } = {}) {
  let entries = [];
  let counter = 0;
  let reportCursor = 0; // numéro de la dernière recherche déjà utilisée par un rapport

  const prune = () => {
    const t = now();
    entries = entries.filter((e) => t - e.at < ttlMs).slice(-maxSearches);
  };

  /** @returns {string} identifiant de la recherche (s1, s2…) */
  function add({ query, answer, sources }) {
    prune();
    counter += 1;
    const id = `s${counter}`;
    entries.push({
      id,
      n: counter,
      at: now(),
      query: String(query || '').slice(0, 300),
      answer: String(answer || '').slice(0, MAX_ANSWER_CHARS),
      sources: (Array.isArray(sources) ? sources : []).map((s) => ({ title: String(s.title || '').slice(0, 200), url: String(s.url || '') }))
    });
    return id;
  }

  /** Recherches faites depuis le dernier rapport (ou toutes, si aucun rapport n'a encore été écrit). */
  function pending() {
    prune();
    return entries.filter((e) => e.n > reportCursor).map((e) => ({ ...e, sources: e.sources.slice() }));
  }

  /** Marque ces recherches comme déjà utilisées par un rapport. */
  function markReported(upToN) {
    if (Number.isFinite(upToN)) reportCursor = Math.max(reportCursor, upToN);
  }

  const clear = () => { entries = []; reportCursor = counter; };
  const size = () => { prune(); return entries.length; };

  return { add, pending, markReported, clear, size };
}

module.exports = { createSourceLedger, MAX_SEARCHES, MAX_ANSWER_CHARS };
