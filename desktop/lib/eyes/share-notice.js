'use strict';

/**
 * share-notice.js — prévient Sarra (la session vocale) quand le partage d'écran commence ou s'arrête.
 *
 * Sans cette note, le modèle reçoit des images sans savoir pourquoi et peut répondre qu'il ne voit rien.
 * Le texte ne contient jamais d'image. `send(texte)` renvoie false si aucune session n'est ouverte.
 */

const startText = (seconds) =>
  `[Système] L'utilisateur vient de partager son écran avec toi${seconds ? ` pendant environ ${seconds} secondes` : ''}. ` +
  "Tu reçois maintenant ses images en direct. Dis en une phrase courte ce que tu vois ; si tu ne reçois aucune image, dis-le franchement.";

const STOP_TEXT = "[Système] Le partage d'écran est terminé : tu ne vois plus son écran. Inutile de répondre.";

/** @param {{send:(text:string)=>boolean}} deps  @returns {(state:{sharing?:boolean,remainingMs?:number})=>void} */
function createShareNotifier({ send }) {
  if (typeof send !== 'function') throw new TypeError('createShareNotifier: send requis');
  let was = false;
  return function onShareState(state) {
    const sharing = Boolean(state && state.sharing);
    if (sharing === was) return;
    was = sharing;
    try {
      if (sharing) {
        const ms = Number(state.remainingMs);
        send(startText(Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0));
      } else {
        send(STOP_TEXT);
      }
    } catch (_) { /* une note manquée ne doit jamais casser le partage */ }
  };
}

module.exports = { createShareNotifier, startText, STOP_TEXT };
