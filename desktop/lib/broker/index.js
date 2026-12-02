'use strict';

/**
 * Assemblage du broker pour l'application : journal fichier + outils par défaut + broker.
 * Tout ce qui touche Electron (confirmation, notification, coupures) est injecté par main.js.
 */

const { createBroker } = require('./broker');
const { createJournal } = require('./journal');
const { createDefaultTools } = require('./tools');
const { toGeminiParameters } = require('./schema');

function createBrokerRuntime({
  journalFile = null,
  requestApproval,
  onNotify,
  onTaskDone,
  typeText,
  screenVision,
  gemini,
  shell,
  getState,
  eyes,
  mains,
  now,
  logger = console
} = {}) {
  const journal = createJournal({ file: journalFile, now, logger });
  const tools = createDefaultTools({ typeText, screenVision, gemini, shell, getState, eyes, mains });
  const broker = createBroker({ tools, journal, requestApproval, onNotify, onTaskDone, now, logger });
  return { broker, journal };
}

/** Déclaration d'une fonction pour l'API Live. Sans argument : pas de `parameters` (un objet vide est refusé par l'API). */
function toGeminiDeclaration(def) {
  const declaration = { name: def.name, description: def.description };
  if (def.parameters && Object.keys(def.parameters.properties || {}).length) {
    declaration.parameters = toGeminiParameters(def.parameters);
  }
  return declaration;
}

module.exports = { createBrokerRuntime, toGeminiDeclaration };
