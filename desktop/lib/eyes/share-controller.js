'use strict';

/**
 * share-controller.js — partage d'écran limité vers la session Gemini Live (cahier V2.2, §5).
 *
 * Garanties (testées) :
 *  - aucune capture tant qu'un partage n'a pas été démarré : le démarrage suppose que la confirmation du
 *    processus principal (outil `share_screen`, niveau 2) a déjà eu lieu ;
 *  - une pastille doit être visible pour démarrer, et à chaque tick pendant tout le partage ; si elle
 *    disparaît, le partage s'arrête sur-le-champ ;
 *  - le partage s'arrête seul à la fin de la durée fixée (120 s au plus) ; la pastille n'est retirée qu'après
 *    l'arrêt de la capture ;
 *  - chaque capture apparaît dans le journal (envoyée ou ignorée), sans jamais y mettre l'image ;
 *  - les images ne vivent que dans des variables locales : ni disque, ni console, ni journal, ni cache.
 *    Ce module n'importe ni `fs` ni `child_process` et n'appelle jamais `console`.
 *
 * Tout est injecté (capture, envoi, pastille, journal, horloge, minuteries) : testable sans Electron.
 */

const { computeDiff, DEFAULT_DIFF_THRESHOLD } = require('./frame-diff');
const { createEyesMachine } = require('./state-machine');

const DEFAULT_LIMITS = Object.freeze({
  minSeconds: 10,
  defaultSeconds: 60,
  maxSeconds: 120,           // durée documentée d'une session audio + vidéo sans gestion de session
  intervalMs: 2000,          // cadence d'échantillonnage (l'API Live accepte 1 image par seconde au plus)
  diffThreshold: DEFAULT_DIFF_THRESHOLD,
  maxFramesPerMin: 30,
  maxConsecutiveFailures: 5,
  maxSendFailures: 3,
  maxWidth: 1280,
  quality: 70
});

const TICK_MS = 1000;
const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

/**
 * @param {object} deps
 * @param {(opts:{maxWidth:number,quality:number})=>Promise<{ok:boolean,jpegBase64?:string,grid?:number[],width?:number,height?:number,bytes?:number,error?:string}>} deps.captureFrame
 * @param {(jpegBase64:string, mimeType:string)=>boolean} deps.sendFrame
 * @param {()=>boolean} deps.hasSession           session vocale ouverte ?
 * @param {{record:Function}} deps.journal
 * @param {{show:Function, update?:Function, hide:Function, isVisible:()=>boolean}} deps.badge
 */
function createEyes({
  captureFrame,
  sendFrame,
  hasSession,
  journal,
  badge,
  onState = () => {},
  now = Date.now,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  limits = {}
} = {}) {
  for (const [name, fn] of Object.entries({ captureFrame, sendFrame, hasSession })) {
    if (typeof fn !== 'function') throw new TypeError(`createEyes: ${name} est requis`);
  }
  if (!journal || typeof journal.record !== 'function') throw new TypeError('createEyes: journal requis');
  if (!badge || typeof badge.show !== 'function' || typeof badge.hide !== 'function' || typeof badge.isVisible !== 'function') {
    throw new TypeError('createEyes: pastille requise (show, hide, isVisible)');
  }

  const L = { ...DEFAULT_LIMITS, ...limits };
  const machine = createEyesMachine({ now });
  let session = null;
  let generation = 0;

  const log = (result, detail) => journal.record({ tool: 'partage_écran', level: 2, result, detail, source: 'yeux' });
  const emit = () => { try { onState(status()); } catch (_) { /* l'interface ne casse pas le partage */ } };

  function status() {
    const s = session;
    return {
      state: machine.state,
      sharing: Boolean(s),
      endsAt: s ? s.endsAt : null,
      remainingMs: s ? Math.max(0, s.endsAt - now()) : 0,
      captured: s ? s.stats.captured : 0,
      sent: s ? s.stats.sent : 0
    };
  }

  /** Démarre un partage. Appelé uniquement par l'outil `share_screen`, après le clic de l'utilisateur. */
  function startShare({ seconds, source = '' } = {}) {
    if (session) return { ok: false, error: 'Un partage est déjà en cours.' };
    if (!hasSession()) return { ok: false, error: "Démarrez d'abord la conversation vocale : le partage passe par elle." };

    const duration = clampInt(seconds, L.minSeconds, L.maxSeconds, L.defaultSeconds);
    const startedAt = now();
    const endsAt = startedAt + duration * 1000;

    machine.transition('arm');
    machine.transition('granted');

    // Pas de pastille, pas de capture.
    let shown = false;
    try { shown = badge.show({ endsAt, seconds: duration }) === true; } catch (_) { shown = false; }
    if (!shown) {
      machine.transition('stop');
      log('refusé', 'pastille impossible à afficher');
      emit();
      return { ok: false, error: "Impossible d'afficher la pastille de partage : le partage n'a pas démarré." };
    }

    generation += 1;
    const gen = generation;
    session = {
      gen,
      endsAt,
      capturing: false,
      prevGrid: null,
      recent: [],
      failures: 0,
      sendFailures: 0,
      lastCaptureAt: null,
      stats: { captured: 0, sent: 0, skipped: 0 },
      timer: null
    };
    session.timer = setIntervalFn(() => tick(gen), TICK_MS);
    log('démarré', `${duration} s${source ? `, demandé par ${source}` : ''}`);
    emit();
    void capture(gen); // première image tout de suite : Sarra voit l'écran dès le début
    return { ok: true, seconds: duration, endsAt };
  }

  function tick(gen) {
    const s = session;
    if (!s || s.gen !== gen) return;
    if (now() >= s.endsAt) {
      stopShare('durée atteinte');
      return;
    }
    let visible = false;
    try { visible = badge.isVisible() === true; } catch (_) { visible = false; }
    if (!visible) {
      stopShare('pastille fermée');
      return;
    }
    if (!hasSession()) {
      stopShare('session vocale fermée');
      return;
    }
    try { if (badge.update) badge.update({ remainingMs: Math.max(0, s.endsAt - now()), endsAt: s.endsAt }); } catch (_) { /* non bloquant */ }
    if (s.lastCaptureAt == null || now() - s.lastCaptureAt >= L.intervalMs) void capture(gen);
  }

  async function capture(gen) {
    const s = session;
    if (!s || s.gen !== gen || s.capturing) return;
    s.capturing = true;
    s.lastCaptureAt = now();
    try {
      let frame;
      try {
        frame = await captureFrame({ maxWidth: L.maxWidth, quality: L.quality });
      } catch (error) {
        frame = { ok: false, error: error && error.message ? error.message : 'capture impossible' };
      }
      if (!session || session.gen !== gen) {
        // Arrêt pendant la capture : l'image est jetée, mais la capture reste au journal.
        log('capture jetée', 'arrêt pendant la capture');
        return;
      }

      s.stats.captured += 1;
      const n = s.stats.captured;
      if (!frame || frame.ok !== true || typeof frame.jpegBase64 !== 'string' || !frame.jpegBase64) {
        s.failures += 1;
        log('capture échouée', `n°${n} : ${(frame && frame.error) || 'image vide'}`);
        if (s.failures >= L.maxConsecutiveFailures) stopShare('erreurs de capture répétées');
        return;
      }
      s.failures = 0;

      const diff = s.prevGrid ? computeDiff(s.prevGrid, frame.grid) : Infinity;
      s.prevGrid = frame.grid;
      if (diff < L.diffThreshold) {
        s.stats.skipped += 1;
        log('capture ignorée', `n°${n} : écran inchangé`);
        return;
      }

      const t = now();
      s.recent = s.recent.filter((ts) => t - ts < 60000);
      if (s.recent.length >= L.maxFramesPerMin) {
        s.stats.skipped += 1;
        log('capture ignorée', `n°${n} : limite de ${L.maxFramesPerMin} images par minute`);
        return;
      }

      if (!hasSession()) {
        stopShare('session vocale fermée');
        return;
      }
      let visible = false;
      try { visible = badge.isVisible() === true; } catch (_) { visible = false; }
      if (!visible) {
        stopShare('pastille fermée');
        return;
      }

      let sent = false;
      try { sent = sendFrame(frame.jpegBase64, 'image/jpeg') === true; } catch (_) { sent = false; }
      if (!sent) {
        s.sendFailures += 1;
        log('capture non envoyée', `n°${n} : session indisponible`);
        if (s.sendFailures >= L.maxSendFailures) stopShare('envoi impossible');
        return;
      }
      s.sendFailures = 0;
      s.recent.push(t);
      s.stats.sent += 1;
      log('capture envoyée', `n°${n}, ${frame.width || '?'}×${frame.height || '?'}, ${Math.round((frame.bytes || 0) / 1024)} ko`);
    } finally {
      if (session && session.gen === gen) session.capturing = false;
    }
  }

  /** Arrête le partage. La capture est coupée AVANT le retrait de la pastille. */
  function stopShare(reason = 'arrêt demandé') {
    const s = session;
    if (!s) return { ok: true, wasSharing: false };
    session = null;
    try { clearIntervalFn(s.timer); } catch (_) { /* déjà arrêtée */ }
    try { machine.transition('stop'); } catch (_) { /* état déjà revenu à blind */ }
    log('terminé', `${reason} · ${s.stats.sent} envoyée(s), ${s.stats.skipped} ignorée(s) sur ${s.stats.captured}`);
    try { badge.hide(); } catch (_) { /* la pastille peut déjà être fermée */ }
    emit();
    return { ok: true, wasSharing: true, reason, ...s.stats };
  }

  return {
    startShare,
    stopShare,
    isSharing: () => Boolean(session),
    status,
    machine
  };
}

module.exports = { createEyes, DEFAULT_LIMITS };
