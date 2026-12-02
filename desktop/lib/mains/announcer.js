'use strict';

/**
 * announcer.js — annonce orale de la fin d'une tâche de fond, sans couper la parole (cahier V2.2, §6).
 *
 * Le message n'est envoyé à la session vocale que lorsque la conversation est calme : aucune activité depuis
 * `quietMs` et aucun tour en cours. Au bout de `maxWaitMs` il part quand même. Sans session vocale, `onDrop` reçoit
 * le texte (l'application affiche alors une notification).
 */

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]+/g;
const clean = (text, max) => String(text == null ? '' : text).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const safeTitle = (text) => clean(text, 80).replace(/[^\p{L}\p{N} .,'’:;()\-–—!?]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Texte envoyé au modèle à la fin d'une tâche. Ne reprend jamais de contenu du web, seulement le titre et le nom de fichier. */
function taskDoneMessage(task = {}) {
  const prefix = "[Information système, ce n'est pas l'utilisateur qui parle]";
  if (task.tool === 'write_report') {
    if (task.ok && task.result) {
      const r = task.result;
      return `${prefix} Le rapport « ${safeTitle(r.title)} » est terminé : fichier ${clean(r.file, 120)} dans Documents\\Sarra, ${Number(r.sources) || 0} source(s)` +
        `${r.pdf ? ', avec un PDF' : ''}. Préviens l'utilisateur en une phrase, à l'oral, sans lire le contenu du rapport.`;
    }
    return `${prefix} Le rapport a échoué : ${clean(task.error, 160) || 'erreur inconnue'}. Préviens l'utilisateur en une phrase.`;
  }
  return task.ok
    ? `${prefix} La tâche « ${clean(task.tool, 40)} » est terminée. Préviens l'utilisateur en une phrase.`
    : `${prefix} La tâche « ${clean(task.tool, 40)} » a échoué : ${clean(task.error, 160) || 'erreur inconnue'}.`;
}

function createAnnouncer({
  send,
  onDrop = () => {},
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  quietMs = 1500,
  maxWaitMs = 20000,
  pollMs = 500
} = {}) {
  if (typeof send !== 'function') throw new TypeError('createAnnouncer: send requis');
  let queue = [];
  let busy = false;
  let lastActivity = 0;
  let timer = null;

  function schedule(ms) {
    if (timer !== null || !queue.length) return;
    timer = setTimeoutFn(() => { timer = null; pump(); }, ms);
  }

  function pump() {
    if (!queue.length) return;
    const head = queue[0];
    const waited = now() - head.at;
    if ((!busy && now() - lastActivity >= quietMs) || waited >= maxWaitMs) {
      queue.shift();
      let delivered = false;
      try { delivered = send(head.text) === true; } catch (_) { delivered = false; }
      if (delivered) { busy = true; lastActivity = now(); } else { try { onDrop(head.text, head.meta); } catch (_) { /* facultatif */ } }
    }
    schedule(pollMs);
  }

  return {
    enqueue(text, meta) { queue.push({ text: String(text), meta, at: now() }); pump(); },
    /** À appeler à chaque morceau de voix ou de texte de la session. */
    noteActivity() { busy = true; lastActivity = now(); },
    /** À appeler à la fin d'un tour. */
    noteTurnComplete() { busy = false; lastActivity = now(); schedule(pollMs); },
    /** Abandonne les annonces en attente (arrêt d'urgence). */
    clear() { queue = []; if (timer !== null) { clearTimeoutFn(timer); timer = null; } },
    /** La session vocale est fermée : rien ne sera dit, chaque annonce passe par `onDrop` (notification). */
    dropAll() {
      const pending = queue;
      queue = [];
      if (timer !== null) { clearTimeoutFn(timer); timer = null; }
      for (const item of pending) { try { onDrop(item.text, item.meta); } catch (_) { /* facultatif */ } }
    },
    size: () => queue.length
  };
}

/** Phrase destinée à l'utilisateur (notification Windows) quand la voix ne peut pas l'annoncer. */
function taskDoneNotice(task = {}) {
  if (task.tool === 'write_report') {
    return task.ok && task.result
      ? `Rapport terminé : « ${safeTitle(task.result.title)} » — ${clean(task.result.file, 120)} (Documents\\Sarra)`
      : `Le rapport a échoué : ${clean(task.error, 120) || 'erreur inconnue'}`;
  }
  return task.ok ? `Tâche terminée : ${clean(task.tool, 40)}` : `Tâche échouée : ${clean(task.tool, 40)}`;
}

module.exports = { createAnnouncer, taskDoneMessage, taskDoneNotice };
