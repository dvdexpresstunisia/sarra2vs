'use strict';

/**
 * state-machine.js — états des yeux (repris de Sarra-Ocr1, state-machine.js).
 *
 *   blind --arm--> arming --granted--> watching --analyze--> thinking --done--> watching
 *                  |  cancel/stop        |  stop                |  stop
 *                  v                     v                      v
 *                blind <------------- blind <------------------ blind
 *   blind --snapshot--> thinking --finish--> blind          (coup d'œil unique, sans partage)
 *   tout état actif : fail --> error ;  error --stop--> blind
 *
 * Aucune capture, aucun appel réseau : la machine ne fait que dire où l'on en est. Une transition interdite
 * lève une erreur (un événement ignoré en silence cacherait un bogue).
 */

const STATES = Object.freeze(['blind', 'arming', 'watching', 'thinking', 'error']);

const TRANSITIONS = Object.freeze({
  blind: Object.freeze({ arm: 'arming', snapshot: 'thinking' }),
  arming: Object.freeze({ granted: 'watching', cancel: 'blind', stop: 'blind', fail: 'error' }),
  watching: Object.freeze({ analyze: 'thinking', stop: 'blind', fail: 'error' }),
  thinking: Object.freeze({ done: 'watching', finish: 'blind', stop: 'blind', fail: 'error' }),
  error: Object.freeze({ stop: 'blind' })
});

class EyesStateError extends Error {
  constructor(event, from) {
    super(`Transition interdite : « ${event} » depuis l'état « ${from} »`);
    this.name = 'EyesStateError';
    this.event = event;
    this.from = from;
  }
}

function createEyesMachine({ now = Date.now } = {}) {
  let state = 'blind';
  const history = [];
  const listeners = new Set();

  function transition(event) {
    const next = TRANSITIONS[state] && TRANSITIONS[state][event];
    if (!next) throw new EyesStateError(event, state);
    const from = state;
    state = next;
    const entry = { event, from, to: next, at: now() };
    history.push(entry);
    if (history.length > 100) history.shift();
    for (const listener of [...listeners]) {
      try { listener(entry); } catch (_) { /* un abonné ne casse jamais la machine */ }
    }
    return state;
  }

  return {
    get state() { return state; },
    can: (event) => Boolean(TRANSITIONS[state] && TRANSITIONS[state][event]),
    transition,
    history: () => history.map((e) => ({ ...e })),
    onTransition: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }
  };
}

module.exports = { STATES, TRANSITIONS, EyesStateError, createEyesMachine };
