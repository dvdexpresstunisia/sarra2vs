'use strict';

/**
 * csp.js — Content-Security-Policy des pages servies par le serveur local.
 *
 * La page principale garde des scripts en ligne (carte d'import, modules) : `'unsafe-inline'` reste donc
 * nécessaire pour les scripts. Ce que la politique ferme : tout script, image, média, fenêtre ou connexion
 * venant d'un autre site (plus de CDN), les <object>/<embed>, les formulaires et les balises <base>.
 *
 * SARRA_CSP=off     désactive l'en-tête (en dernier recours si une page se casse)
 * SARRA_CSP=report  mode observation : le navigateur signale les violations dans la console sans rien bloquer
 */

const DIRECTIVES = Object.freeze({
  'default-src': ["'self'"],
  'script-src': ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", 'blob:'],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'media-src': ["'self'", 'data:', 'blob:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': ["'self'", 'data:', 'blob:'],
  'worker-src': ["'self'", 'blob:'],
  'frame-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'frame-ancestors': ["'self'"]
});

function buildCsp() {
  return Object.entries(DIRECTIVES).map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

/** @returns {{name:string,value:string}|null} */
function cspHeader(env = process.env) {
  const mode = String((env && env.SARRA_CSP) || '').trim().toLowerCase();
  if (mode === 'off') return null;
  return {
    name: mode === 'report' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
    value: buildCsp()
  };
}

module.exports = { DIRECTIVES, buildCsp, cspHeader };
