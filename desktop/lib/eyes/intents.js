'use strict';

/**
 * intents.js — commandes vocales des yeux (reprises de Sarra-Ocr1, intents.js).
 *
 * Pipeline : normalisation (minuscules, sans accents ni ponctuation) puis comparaison avec des phrases types :
 *   1. phrase exacte                          -> confiance 1,0
 *   2. phrase type contenue en mots entiers   -> confiance 0,9   (ajout : « Sarra, regarde mon écran s'il te plaît »)
 *   3. Levenshtein sur toute la phrase < 0,3  -> confiance 1 - distance
 *
 * Une phrase négative n'arme jamais (« ne regarde pas mon écran » arrête, au contraire).
 * Une commande vocale ne fait qu'ARMER : « regarde mon écran » ouvre la demande de confirmation, jamais la
 * capture elle-même. « arrête de regarder » arrête tout de suite (direction sans risque).
 */

const INTENTS = Object.freeze({ WATCH_START: 'watch.start', WATCH_STOP: 'watch.stop' });

const PATTERNS = Object.freeze({
  [INTENTS.WATCH_START]: Object.freeze([
    'regarde mon ecran',
    'regarde lecran',
    'ouvre les yeux',
    'tu peux voir mon ecran',
    'partage mon ecran',
    'jette un oeil a mon ecran'
  ]),
  [INTENTS.WATCH_STOP]: Object.freeze([
    'arrete de regarder',
    'arrete le partage',
    'ferme les yeux',
    'ne regarde plus',
    'ne regarde pas',
    'stop le partage',
    'stoppe le partage'
  ])
});

/** Minuscules, sans accents, apostrophes supprimées, tout le reste en espaces. */
function normalize(text) {
  if (typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
    .replace(/[-–—]/g, ' ')
    .replace(/['’´`]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= b.length; j += 1) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[b.length];
}

function containsWords(haystack, needle) {
  return ` ${haystack} `.includes(` ${needle} `);
}

/**
 * Une phrase négative (« ne regarde pas mon écran », « surtout pas », « jamais ») ne peut JAMAIS armer le partage.
 * Elle peut en revanche l'arrêter : c'est la direction sans risque.
 */
const NEGATIONS = Object.freeze(['ne', 'pas', 'jamais', 'plus', 'sans', 'interdit', 'interdis']);
function isNegated(spoken) {
  const words = spoken.split(' ');
  return NEGATIONS.some((w) => words.includes(w));
}

/** @returns {{intent:string, confidence:number, matchedPattern:string}|null} */
function matchIntent(text, { levenshteinThreshold = 0.3, confidenceThreshold = 0.5 } = {}) {
  const spoken = normalize(text);
  if (!spoken) return null;
  let best = null;
  const negated = isNegated(spoken);
  for (const [intent, patterns] of Object.entries(PATTERNS)) {
    if (negated && intent === INTENTS.WATCH_START) continue;
    for (const pattern of patterns) {
      let confidence = 0;
      if (spoken === pattern) confidence = 1;
      else if (containsWords(spoken, pattern)) confidence = 0.9;
      else {
        const maxLen = Math.max(spoken.length, pattern.length);
        if (Math.abs(spoken.length - pattern.length) <= maxLen * levenshteinThreshold) {
          const distance = levenshtein(spoken, pattern) / maxLen;
          if (distance < levenshteinThreshold) confidence = 1 - distance;
        }
      }
      if (confidence >= confidenceThreshold && (!best || confidence > best.confidence)) {
        best = { intent, confidence, matchedPattern: pattern };
      }
    }
  }
  return best;
}

/** Une question qui demande de lire du texte demande aussi une capture plus fine. */
function detectTextMode(question) {
  const q = normalize(String(question == null ? '' : question));
  return ['lis', 'texte', 'ecrit', 'code'].some((word) => containsWords(q, word) || q.includes(word));
}

module.exports = { INTENTS, PATTERNS, normalize, matchIntent, detectTextMode };
