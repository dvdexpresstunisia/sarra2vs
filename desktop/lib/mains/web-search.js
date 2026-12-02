'use strict';

/**
 * web-search.js — outil `web_search` (niveau 1) : une requête Gemini ancrée Google Search (cahier V2.2, §6).
 * Le résultat est conservé en mémoire (tampon de sources) pour les rapports ; rien n'est écrit sur le disque.
 */

function createWebSearch({ client, ledger }) {
  /** @returns {Promise<{ok:true,searchId:string,answer:string,sources:{title:string,url:string}[],queries:string[]}|{ok:false,error:string}>} */
  async function run(query, { signal } = {}) {
    const text = String(query == null ? '' : query).trim();
    if (!text) return { ok: false, error: 'Recherche vide.' };
    const res = await client.search({ prompt: text, signal });
    if (!res.ok) return res;
    const searchId = ledger.add({ query: text, answer: res.cited, sources: res.sources });
    return { ok: true, searchId, answer: res.text, sources: res.sources, queries: res.queries };
  }
  return { run };
}

module.exports = { createWebSearch };
