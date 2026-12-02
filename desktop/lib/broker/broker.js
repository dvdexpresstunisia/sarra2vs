'use strict';

/**
 * broker.js — point de passage unique des actions de Sarra (cahier V2.2, §3, §4 et §6).
 *
 * Niveaux (fixés dans la définition de l'outil, jamais choisis par le modèle) :
 *   1  exécuté tout de suite, notification visible, journal ;
 *   2  exige un jeton à usage unique, créé par le processus principal après un clic ;
 *   3  refusé, même si le modèle le demande.
 *
 * Deux entrées :
 *   request(call, {source})  chemin des appels venant du modèle ou de l'interface. Elle ignore tout
 *                            jeton fourni, ouvre la confirmation (niveau 2) puis appelle invoke().
 *   invoke(call)             exécuteur strict : un appel de niveau 2 sans jeton valide est refusé et journalisé.
 *
 * Aucune dépendance à Electron : la confirmation, la notification et le journal sont injectés.
 */

const { validate } = require('./schema');
const { createTokenStore } = require('./tokens');

const MAX_SEQUENCE_ACTIONS = 3;
const SEQUENCE_IDLE_MS = 60000;

function createBroker({
  tools = [],
  journal,
  requestApproval,
  tokenStore = createTokenStore(),
  now = Date.now,
  maxSequenceActions = MAX_SEQUENCE_ACTIONS,
  sequenceIdleMs = SEQUENCE_IDLE_MS,
  onNotify = () => {},
  onTaskDone = () => {},
  logger = console
} = {}) {
  if (!journal || typeof journal.record !== 'function') throw new TypeError('createBroker: journal requis');
  if (typeof requestApproval !== 'function') throw new TypeError('createBroker: requestApproval requis');

  const registry = new Map();
  for (const def of tools) {
    if (!def || !def.name || ![1, 2, 3].includes(def.level)) throw new TypeError(`outil invalide : ${def && def.name}`);
    if (def.level < 3 && typeof def.run !== 'function') throw new TypeError(`outil sans run : ${def.name}`);
    if (registry.has(def.name)) throw new TypeError(`outil en double : ${def.name}`);
    registry.set(def.name, def);
  }

  let epoch = 0;
  let nextId = 1;
  let sequence = { count: 0, last: 0 };
  let approvalController = null;
  const running = new Map();
  const stopHooks = [];
  const hits = new Map(); // outil -> horodatages des exécutions récentes (limite de cadence)

  /* ------------------------------ utilitaires ------------------------------ */

  function refuse(def, name, reason, source, status = 'refused') {
    journal.record({
      tool: def ? def.name : name || '?',
      level: def ? def.level : '-',
      result: 'refusé',
      detail: reason,
      source
    });
    return { ok: false, status, tool: def ? def.name : undefined, error: reason };
  }

  function sequenceFull() {
    if (sequence.count && now() - sequence.last > sequenceIdleMs) sequence = { count: 0, last: 0 };
    return sequence.count >= maxSequenceActions;
  }

  function checkCall(call, source) {
    const name = call && call.tool;
    const def = typeof name === 'string' ? registry.get(name) : undefined;
    if (!def) return { error: refuse(null, name, 'outil inconnu', source) };
    if (def.level === 3) return { error: refuse(def, name, 'niveau 3 : action interdite', source) };
    const checked = validate(def.parameters, call.args);
    if (!checked.ok) return { error: refuse(def, name, `arguments invalides : ${checked.error}`, source) };
    if (Array.isArray(def.allowedSources) && !def.allowedSources.includes(source)) {
      return { error: refuse(def, name, `origine non autorisée pour cet outil (${source || 'inconnue'})`, source) };
    }
    const blocked = def.precheck ? def.precheck(checked.value, { source }) : null;
    if (blocked) return { error: refuse(def, name, blocked, source) };
    if (rateLimited(def, source)) {
      return { error: refuse(def, name, `trop d'appels : ${def.rateLimit.max} par ${Math.round(def.rateLimit.perMs / 1000)} s au maximum`, source, 'rate_limited') };
    }
    return { def, args: checked.value };
  }

  /** Limite de cadence par outil : un modèle qui boucle ne peut pas ouvrir cinquante fenêtres. */
  function rateLimited(def, source) {
    if (!def.rateLimit || source === 'ui') return false; // un clic de l'utilisateur n'est pas une boucle
    const t = now();
    const recent = (hits.get(def.name) || []).filter((ts) => t - ts < def.rateLimit.perMs);
    hits.set(def.name, recent);
    return recent.length >= def.rateLimit.max;
  }
  function noteHit(def, source) {
    if (!def.rateLimit || source === 'ui') return;
    const list = hits.get(def.name) || [];
    list.push(now());
    hits.set(def.name, list);
  }

  /* ------------------------------ exécution -------------------------------- */

  async function execute(def, args, source, startEpoch) {
    const controller = new AbortController();
    const id = `t${nextId++}`;
    running.set(id, { id, tool: def.name, level: def.level, controller });
    const described = def.describe ? def.describe(args) : { summary: '' };
    const summary = described.summary || '';
    const ctx = { signal: controller.signal, source, taskId: id };
    noteHit(def, source);
    const outcome = (result) => {
      if (typeof def.summarize !== 'function') return summary;
      try { const extra = def.summarize(result); return extra ? `${summary} · ${extra}` : summary; } catch (_) { return summary; }
    };

    if (def.level === 1) {
      try { onNotify({ tool: def.name, level: 1, summary, source }); } catch (_) { /* notification facultative */ }
    }

    const stopped = () => controller.signal.aborted || epoch !== startEpoch;

    if (def.background) {
      journal.record({ tool: def.name, level: def.level, result: 'démarré', detail: `${id} ${summary}`, source });
      Promise.resolve()
        .then(() => def.run(args, ctx))
        .then((result) => {
          running.delete(id);
          if (stopped()) {
            journal.record({ tool: def.name, level: def.level, result: 'arrêté', detail: id, source });
            return;
          }
          const failed = result && result.ok === false;
          journal.record({ tool: def.name, level: def.level, result: failed ? 'erreur' : 'terminé', detail: `${id} ${failed ? result.error : outcome(result)}`, source });
          onTaskDone({ taskId: id, tool: def.name, ok: !failed, result, error: failed ? result.error : undefined });
        })
        .catch((err) => {
          running.delete(id);
          if (stopped()) {
            journal.record({ tool: def.name, level: def.level, result: 'arrêté', detail: id, source });
            return;
          }
          const message = err && err.message ? err.message : String(err);
          journal.record({ tool: def.name, level: def.level, result: 'erreur', detail: `${id} ${message}`, source });
          onTaskDone({ taskId: id, tool: def.name, ok: false, error: message });
        });
      return { ok: true, status: 'started', tool: def.name, taskId: id };
    }

    let result;
    try {
      result = await def.run(args, ctx);
    } catch (err) {
      running.delete(id);
      const message = err && err.message ? err.message : String(err);
      if (stopped()) {
        journal.record({ tool: def.name, level: def.level, result: 'arrêté', detail: message, source });
        return { ok: false, status: 'stopped', tool: def.name, error: 'Arrêt demandé.' };
      }
      journal.record({ tool: def.name, level: def.level, result: 'erreur', detail: message, source });
      return { ok: false, status: 'error', tool: def.name, error: message };
    }
    running.delete(id);

    if (stopped()) {
      journal.record({ tool: def.name, level: def.level, result: 'arrêté', detail: summary, source });
      return { ok: false, status: 'stopped', tool: def.name, error: 'Arrêt demandé.' };
    }
    if (result && result.ok === false) {
      journal.record({ tool: def.name, level: def.level, result: 'erreur', detail: result.error || summary, source });
      return { ok: false, status: 'error', tool: def.name, error: result.error || 'Échec.' };
    }
    const verified = def.verifies === true;
    journal.record({ tool: def.name, level: def.level, result: verified ? 'ok' : 'envoyé', detail: outcome(result), source });
    return { ok: true, status: 'done', tool: def.name, result, verified };
  }

  /* ------------------------------- API -------------------------------------- */

  /** Exécuteur strict. Un niveau 2 exige un jeton valide pour cette action exacte. */
  async function invoke(call = {}) {
    const source = String(call.source || '');
    const startEpoch = epoch;
    const checked = checkCall(call, source);
    if (checked.error) return checked.error;
    const { def, args } = checked;

    if (def.level === 2) {
      if (sequenceFull()) {
        return refuse(def, def.name, `séquence limitée à ${maxSequenceActions} actions de niveau 2`, source);
      }
      const verdict = tokenStore.consume(call.token, def.name, args);
      if (!verdict.ok) {
        const reason = verdict.reason === 'absent' ? 'sans jeton' : `jeton refusé (${verdict.reason})`;
        return refuse(def, def.name, reason, source, 'approval_required');
      }
      sequence = { count: sequence.count + 1, last: now() };
    }
    return execute(def, args, source, startEpoch);
  }

  /**
   * Chemin des appels du modèle et de l'interface. Tout jeton présent dans `call` est ignoré :
   * seule la confirmation du processus principal peut en créer un.
   */
  async function request(call = {}, { source = '' } = {}) {
    const startEpoch = epoch;
    const clean = { tool: call && call.tool, args: call && call.args, source };
    const checked = checkCall(clean, source);
    if (checked.error) return checked.error;
    const { def, args } = checked;
    if (def.level !== 2) return invoke({ ...clean, args });

    if (sequenceFull()) {
      return refuse(def, def.name, `séquence limitée à ${maxSequenceActions} actions de niveau 2`, source);
    }
    if (approvalController) {
      return refuse(def, def.name, 'une confirmation est déjà en attente', source, 'busy');
    }

    const described = def.describe ? def.describe(args) : { summary: '', preview: '' };
    journal.record({ tool: def.name, level: 2, result: 'confirmation demandée', detail: described.summary, source });

    const controller = new AbortController();
    approvalController = controller;
    let accepted = false;
    try {
      accepted = (await requestApproval({
        tool: def.name,
        level: 2,
        title: def.approvalTitle || 'Autoriser cette action ?',
        confirmLabel: def.confirmLabel || 'Autoriser',
        note: def.approvalNote || '',
        preview: described.preview || described.summary || '',
        source,
        signal: controller.signal
      })) === true;
    } catch (_) {
      accepted = false;
    } finally {
      approvalController = null;
    }

    if (epoch !== startEpoch) {
      journal.record({ tool: def.name, level: 2, result: 'arrêté', detail: 'arrêt pendant la confirmation', source });
      return { ok: false, status: 'stopped', tool: def.name, error: 'Arrêt demandé.' };
    }
    if (!accepted) {
      journal.record({ tool: def.name, level: 2, result: 'refusé (utilisateur)', detail: described.summary, source });
      return { ok: false, status: 'declined', tool: def.name, error: "Refusé par l'utilisateur." };
    }

    const { token } = tokenStore.mint(def.name, args);
    return invoke({ tool: def.name, args, token, source });
  }

  /** Nouvelle séquence : à appeler quand l'utilisateur reprend la main (nouveau message, nouveau tour de parole). */
  function newSequence() {
    sequence = { count: 0, last: 0 };
  }

  /** Arrêt d'urgence : interrompt tâches et confirmation en cours, révoque les jetons, coupe les partages. */
  function stopAll(reason = 'arrêt demandé') {
    epoch += 1;
    const tasks = running.size;
    for (const entry of running.values()) entry.controller.abort();
    running.clear();
    if (approvalController) approvalController.abort();
    const revoked = tokenStore.revokeAll();
    sequence = { count: 0, last: 0 };
    let hooksRun = 0;
    for (const hook of stopHooks.slice()) {
      try { hook(reason); hooksRun += 1; } catch (err) { logger.warn(`[broker] hook d'arrêt en échec : ${err && err.message}`); }
    }
    journal.record({
      tool: 'ARRÊT',
      level: '-',
      result: reason,
      detail: `${tasks} tâche(s), ${revoked} jeton(s) révoqué(s), ${hooksRun} coupure(s)`,
      source: 'arrêt'
    });
    return { ok: true, tasks, revokedTokens: revoked, hooks: hooksRun };
  }

  /** Enregistre une coupure à exécuter à l'arrêt d'urgence (fin d'un partage d'écran, par exemple). */
  function onStop(fn) {
    stopHooks.push(fn);
    return () => {
      const i = stopHooks.indexOf(fn);
      if (i >= 0) stopHooks.splice(i, 1);
    };
  }

  /** Réponse renvoyée au modèle : jamais d'empreinte, de jeton ni de données brutes. */
  function forModel(res) {
    if (!res) return { ok: false, error: 'Aucune réponse.' };
    const def = res.tool ? registry.get(res.tool) : undefined;
    switch (res.status) {
      case 'done': {
        const extra = def && def.modelResult ? def.modelResult(res.result) : {};
        return {
          ...extra,
          ok: true,
          status: 'done',
          ...(res.verified ? {} : { note: 'Action envoyée, résultat non vérifié.' })
        };
      }
      case 'started':
        return { ok: true, status: 'started', taskId: res.taskId, note: (def && def.startedNote) || 'Tâche lancée en arrière-plan.' };
      case 'declined':
        return { ok: false, status: 'declined', error: "L'utilisateur a refusé. N'insiste pas." };
      default:
        return { ok: false, status: res.status || 'error', error: res.error || 'Échec.' };
    }
  }

  function list() {
    return [...registry.values()].map((d) => ({
      name: d.name,
      level: d.level,
      description: d.description || '',
      parameters: d.parameters,
      exposeToModel: d.exposeToModel === true
    }));
  }

  const isModelTool = (name) => {
    const def = typeof name === 'string' ? registry.get(name) : undefined;
    return Boolean(def) && def.exposeToModel === true && def.level < 3;
  };

  function status() {
    return {
      running: [...running.values()].map((r) => ({ id: r.id, tool: r.tool, level: r.level })),
      sequenceCount: sequence.count,
      pendingApproval: Boolean(approvalController),
      tokens: tokenStore.size()
    };
  }

  return { invoke, request, newSequence, stopAll, onStop, forModel, list, isModelTool, status };
}

module.exports = { createBroker, MAX_SEQUENCE_ACTIONS, SEQUENCE_IDLE_MS };
