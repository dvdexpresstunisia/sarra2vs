'use strict';

/**
 * Tests du module yeux (cahier V2.2, §5 et §10 « 1 : yeux »).
 * Lancer :  node --test desktop/tests/eyes.test.cjs
 *
 * Critères visés :
 *  1. aucune capture sans demande ;
 *  2. chaque capture apparaît dans le journal ;
 *  3. aucune image n'atteint les logs ni le disque ;
 *  4. le partage s'arrête seul à la fin de la durée fixée, et la pastille reste visible tant qu'il dure.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DESKTOP = path.join(__dirname, '..');
const LIB = path.join(DESKTOP, 'lib');
const { createEyes, DEFAULT_LIMITS } = require(path.join(LIB, 'eyes', 'share-controller.js'));
const { computeGrayGridFromRGBA, computeDiff, GRID_SIZE } = require(path.join(LIB, 'eyes', 'frame-diff.js'));
const { matchIntent, normalize, detectTextMode, INTENTS } = require(path.join(LIB, 'eyes', 'intents.js'));
const { createEyesMachine, EyesStateError } = require(path.join(LIB, 'eyes', 'state-machine.js'));
const { createBroker } = require(path.join(LIB, 'broker', 'broker.js'));
const { createJournal } = require(path.join(LIB, 'broker', 'journal.js'));
const { createDefaultTools } = require(path.join(LIB, 'broker', 'tools.js'));

const silent = { warn() {}, error() {}, log() {} };
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };

/* ----------------------------- horloge et minuteries ---------------------- */

function makeClock(start = 1700000000000) {
  let t = start;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => t,
    setIntervalFn: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms, next: t + ms }); return id; },
    clearIntervalFn: (id) => { timers.delete(id); },
    timers,
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let due = null;
        for (const [id, timer] of timers) if (timer.next <= end && (!due || timer.next < due.timer.next)) due = { id, timer };
        if (!due) break;
        t = due.timer.next;
        due.timer.next += due.timer.ms;
        due.timer.fn();
        await flush();
      }
      t = end;
      await flush();
    }
  };
}

/* ------------------------------- doublures ---------------------------------- */

const grid = (value) => new Array(GRID_SIZE).fill(value);

function makeWorld({ frames, journalFile, limits, voice = true, badgeFails = false } = {}) {
  const clock = makeClock();
  const world = {
    clock,
    voice,
    captures: 0,
    sent: [],
    badge: { visible: false, events: [], timersAtHide: null, shown: 0 },
    states: [],
    visibleAtCapture: [],
    frameQueue: frames || null,
    captureImpl: null
  };
  const badge = {
    show: ({ seconds }) => {
      world.badge.shown += 1;
      if (badgeFails) return false;
      world.badge.visible = true;
      world.badge.events.push(['show', seconds]);
      return true;
    },
    update: ({ remainingMs }) => world.badge.events.push(['update', remainingMs]),
    hide: () => {
      world.badge.timersAtHide = clock.timers.size;
      world.badge.visible = false;
      world.badge.events.push(['hide']);
    },
    isVisible: () => world.badge.visible
  };
  const journal = createJournal({ file: journalFile || null, now: clock.now, logger: silent });
  const eyes = createEyes({
    captureFrame: async (opts) => {
      world.captures += 1;
      world.visibleAtCapture.push(world.badge.visible);
      if (world.captureImpl) return world.captureImpl(world.captures, opts);
      const n = world.captures;
      const value = world.frameQueue ? world.frameQueue(n) : (n * 40) % 200; // l'écran change à chaque image
      return { ok: true, jpegBase64: `MARKER-IMAGE-${n}-`.padEnd(400, 'QUJD'), grid: grid(value), width: 1280, height: 720, bytes: 90000 };
    },
    sendFrame: (data, mime) => { world.sent.push({ data, mime }); return true; },
    hasSession: () => world.voice,
    journal,
    badge,
    onState: (s) => world.states.push(s.state),
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    limits
  });
  return { ...world, world, eyes, journal, badge };
}

/* ------------------------------------------------------------------------ */
/* Intentions vocales                                                         */
/* ------------------------------------------------------------------------ */

test('intents : « regarde mon écran » arme, « arrête de regarder » arrête, le reste ne fait rien', () => {
  for (const phrase of ['Regarde mon écran', 'regarde mon écran !', 'Sarra, regarde mon écran s\'il te plaît', 'ouvre les yeux', 'Tu peux voir mon écran ?', 'partage mon écran', 'regarde mon ecrant']) {
    const m = matchIntent(phrase);
    assert.ok(m && m.intent === INTENTS.WATCH_START, `start : ${phrase}`);
  }
  for (const phrase of ['arrête de regarder', 'Arrête de regarder mon écran', 'ferme les yeux', 'ne regarde plus', 'stop le partage', 'arrete le partage stp']) {
    const m = matchIntent(phrase);
    assert.ok(m && m.intent === INTENTS.WATCH_STOP, `stop : ${phrase}`);
  }
  for (const phrase of ['bonjour Sarra', 'regarde la télé', 'quel temps fait-il', '', '   ', 'regarde']) {
    assert.equal(matchIntent(phrase), null, `rien : « ${phrase} »`);
  }
  // Une phrase négative n'arme jamais le partage (au pire elle l'arrête, ce qui est sans risque).
  for (const phrase of ['ne regarde pas mon écran', 'Sarra ne regarde surtout pas mon écran', 'tu ne peux pas voir mon écran', 'je ne veux pas que tu regardes mon écran', 'ne partage jamais mon écran', 'regarde mon écran sans rien dire']) {
    const m = matchIntent(phrase);
    assert.ok(!m || m.intent === INTENTS.WATCH_STOP, `jamais d'armement : « ${phrase} »`);
  }
  assert.equal(matchIntent('ne regarde pas mon écran').intent, INTENTS.WATCH_STOP);
  assert.equal(matchIntent(undefined), null);
  assert.equal(normalize("Qu'est-ce que tu vois ?"), 'quest ce que tu vois');
  assert.equal(detectTextMode('Lis ce qui est écrit'), true);
  assert.equal(detectTextMode('Que vois-tu ?'), false);
});

/* ------------------------------------------------------------------------ */
/* Différence entre deux images, machine d'états                              */
/* ------------------------------------------------------------------------ */

test('frame-diff : écran identique = 0, écran qui change = grand écart', () => {
  const rgba = (v) => { const d = new Uint8Array(GRID_SIZE * 4); for (let i = 0; i < GRID_SIZE; i += 1) { d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } return d; };
  const a = computeGrayGridFromRGBA(rgba(10));
  const b = computeGrayGridFromRGBA(rgba(200));
  assert.equal(a.length, GRID_SIZE);
  assert.equal(computeDiff(a, a), 0);
  assert.equal(computeDiff(a, b), 190);
  assert.equal(computeDiff(a, [1, 2]), 0, 'grilles incompatibles : pas d\'alerte');
  assert.equal(computeDiff(null, a), 0);
});

test('state-machine : transitions autorisées, une transition interdite lève une erreur', () => {
  const m = createEyesMachine();
  assert.equal(m.state, 'blind');
  assert.equal(m.transition('arm'), 'arming');
  assert.equal(m.transition('granted'), 'watching');
  assert.equal(m.transition('analyze'), 'thinking');
  assert.equal(m.transition('done'), 'watching');
  assert.equal(m.transition('stop'), 'blind');
  assert.throws(() => m.transition('granted'), EyesStateError);
  assert.throws(() => m.transition('analyze'), /Transition interdite/);
  assert.equal(m.transition('snapshot'), 'thinking');
  assert.equal(m.transition('finish'), 'blind');
  m.transition('arm');
  assert.equal(m.transition('fail'), 'error');
  assert.equal(m.transition('stop'), 'blind');
  assert.equal(m.history().length >= 7, true);
  const seen = [];
  const off = m.onTransition((e) => seen.push(e.to));
  m.onTransition(() => { throw new Error('un abonné en échec ne casse pas la machine'); });
  m.transition('arm');
  off();
  m.transition('cancel');
  assert.deepEqual(seen, ['arming']);
});

/* ------------------------------------------------------------------------ */
/* Critère 1 : aucune capture sans demande                                    */
/* ------------------------------------------------------------------------ */

test('critère 1 : sans démarrage explicite, dix minutes passent sans aucune capture', async () => {
  const w = makeWorld();
  await w.clock.advance(10 * 60 * 1000);
  assert.equal(w.world.captures, 0);
  assert.equal(w.world.sent.length, 0);
  assert.equal(w.world.badge.shown, 0);
  assert.equal(w.clock.timers.size, 0, 'aucune minuterie en route');
  assert.equal(w.eyes.status().state, 'blind');
  assert.equal(w.eyes.isSharing(), false);
});

function brokerWith(w, { approve }) {
  const calls = { approvals: [] };
  const tools = createDefaultTools({
    typeText: { typeIntoActiveField: async () => ({ ok: true }) },
    screenVision: { analyzeCurrentScreen: async () => ({ ok: true, text: 'x' }) },
    gemini: {},
    shell: { openExternal: async () => {} },
    getState: () => ({}),
    eyes: w.eyes,
    sleep: async () => {}
  });
  const broker = createBroker({
    tools,
    journal: w.journal,
    requestApproval: async (req) => { calls.approvals.push(req); return approve(req); },
    now: w.clock.now,
    logger: silent
  });
  return { broker, calls };
}

test('critère 1 : le partage ne démarre que par l\'outil de niveau 2, après un clic', async () => {
  const w = makeWorld();
  const { broker, calls } = brokerWith(w, { approve: () => false });

  // Refus de l'utilisateur : rien ne part.
  const declined = await broker.request({ tool: 'share_screen', args: {} }, { source: 'voice' });
  assert.equal(declined.status, 'declined');
  // Appel direct sans jeton : refusé.
  const direct = await broker.invoke({ tool: 'share_screen', args: { seconds: 30 }, source: 'live' });
  assert.equal(direct.ok, false);
  // Un jeton inventé : refusé.
  assert.equal((await broker.invoke({ tool: 'share_screen', args: {}, token: 'f'.repeat(64) })).ok, false);
  await w.clock.advance(60000);
  assert.equal(w.world.captures, 0);
  assert.equal(w.eyes.isSharing(), false);
  assert.match(calls.approvals[0].note, /Gemini/);
  assert.match(calls.approvals[0].note, /Aucune image n'est enregistrée/);
  assert.match(calls.approvals[0].note, /Ctrl\+Maj\+X/);
});

test('critère 1 : après le clic, le partage démarre, avec la durée demandée et bornée', async () => {
  const w = makeWorld();
  const { broker } = brokerWith(w, { approve: () => true });
  const res = await broker.request({ tool: 'share_screen', args: { seconds: 45 } }, { source: 'menu' });
  assert.equal(res.ok, true);
  assert.equal(w.eyes.isSharing(), true);
  assert.deepEqual(w.world.badge.events[0], ['show', 45]);
  // Hors bornes : l'appel est refusé par le schéma, pas corrigé en silence.
  w.eyes.stopShare('test');
  for (const seconds of [5, 500, 'dix']) {
    const refused = await broker.request({ tool: 'share_screen', args: { seconds } }, { source: 'menu' });
    assert.equal(refused.ok, false, `seconds=${seconds}`);
  }
  assert.equal(w.eyes.isSharing(), false);
});

test('partage : refus propres (pas de session vocale, pastille impossible, déjà en cours)', async () => {
  const noVoice = makeWorld({ voice: false });
  assert.match(noVoice.eyes.startShare({ seconds: 30 }).error, /conversation vocale/);
  await noVoice.clock.advance(10000);
  assert.equal(noVoice.world.captures, 0);

  const noBadge = makeWorld({ badgeFails: true });
  const res = noBadge.eyes.startShare({ seconds: 30 });
  assert.equal(res.ok, false);
  assert.match(res.error, /pastille/);
  await noBadge.clock.advance(10000);
  assert.equal(noBadge.world.captures, 0, 'pas de pastille, pas de capture');
  assert.equal(noBadge.eyes.status().state, 'blind');
  assert.equal(noBadge.clock.timers.size, 0);

  const w = makeWorld();
  assert.equal(w.eyes.startShare({ seconds: 30 }).ok, true);
  assert.match(w.eyes.startShare({ seconds: 30 }).error, /déjà en cours/);
  w.eyes.stopShare('fin');
});

test('durée : 60 s par défaut, au minimum 10 s, au maximum 120 s', async () => {
  for (const [asked, expected] of [[undefined, 60], [1, 10], [9999, 120], [75, 75], [Number.NaN, 60]]) {
    const w = makeWorld();
    const res = w.eyes.startShare({ seconds: asked });
    assert.equal(res.seconds, expected, `demandé ${asked}`);
    w.eyes.stopShare('fin');
  }
  assert.equal(DEFAULT_LIMITS.maxSeconds, 120);
});

/* ------------------------------------------------------------------------ */
/* Critère 4 : arrêt automatique, pastille visible pendant tout le partage    */
/* ------------------------------------------------------------------------ */

test('critère 4 : le partage s\'arrête seul à la fin de la durée, la pastille reste visible jusque-là', async () => {
  const w = makeWorld();
  assert.equal(w.eyes.startShare({ seconds: 20 }).ok, true);
  await w.clock.advance(19000);
  assert.equal(w.eyes.isSharing(), true, 'encore en cours à 19 s');
  assert.equal(w.world.badge.visible, true);
  assert.ok(w.world.captures >= 9, `captures régulières (${w.world.captures})`);

  await w.clock.advance(1000);
  assert.equal(w.eyes.isSharing(), false, 'arrêt automatique à 20 s');
  assert.equal(w.eyes.status().state, 'blind');

  // La pastille est visible à chaque capture, et retirée seulement après l'arrêt des minuteries.
  assert.ok(w.world.visibleAtCapture.every(Boolean), 'pastille visible à chaque capture');
  assert.equal(w.world.badge.timersAtHide, 0, 'la capture était déjà coupée quand la pastille est retirée');
  assert.deepEqual(w.world.badge.events.at(-1), ['hide']);
  assert.equal(w.world.badge.events.filter((e) => e[0] === 'hide').length, 1);

  const capturesAtEnd = w.world.captures;
  const sentAtEnd = w.world.sent.length;
  await w.clock.advance(120000);
  assert.equal(w.world.captures, capturesAtEnd, 'aucune capture après la fin');
  assert.equal(w.world.sent.length, sentAtEnd, 'aucune image envoyée après la fin');
});

test('critère 4 : le temps restant est donné à la pastille chaque seconde', async () => {
  const w = makeWorld();
  w.eyes.startShare({ seconds: 10 });
  await w.clock.advance(3000);
  const updates = w.world.badge.events.filter((e) => e[0] === 'update').map((e) => e[1]);
  assert.deepEqual(updates, [9000, 8000, 7000]);
  w.eyes.stopShare('fin');
});

test('critère 4 : si la pastille disparaît, le partage s\'arrête et plus rien ne part', async () => {
  const w = makeWorld();
  w.eyes.startShare({ seconds: 60 });
  await w.clock.advance(4000);
  const sentBefore = w.world.sent.length;
  w.world.badge.visible = false; // l'utilisateur ferme la pastille (Alt+F4)
  await w.clock.advance(5000);
  assert.equal(w.eyes.isSharing(), false);
  assert.equal(w.world.sent.length, sentBefore, 'aucune image après la disparition de la pastille');
  assert.match(w.journal.tail(1)[0], /pastille fermée/);
});

test('critère 4 : la pastille est contrôlée à chaque seconde, et encore juste avant chaque envoi', async () => {
  // (a) À chaque tick : la pastille disparaît entre deux captures, l'arrêt suit dès la seconde suivante.
  const a = makeWorld();
  a.eyes.startShare({ seconds: 60 });
  await a.clock.advance(2000); // dernière capture à t+2 s, la prochaine à t+4 s
  a.world.badge.visible = false;
  await a.clock.advance(1000); // un seul tick, aucune capture due
  assert.equal(a.eyes.isSharing(), false, 'arrêt au tick suivant, sans attendre la capture suivante');

  // (b) Juste avant l'envoi : la pastille disparaît PENDANT la capture, l'image part-elle ? Non.
  const b = makeWorld();
  let release;
  b.world.captureImpl = () => new Promise((resolve) => { release = () => resolve({ ok: true, jpegBase64: 'MARKER-LATE'.padEnd(300, 'A'), grid: grid(120), width: 1, height: 1, bytes: 1 }); });
  b.eyes.startShare({ seconds: 60 });
  await flush();
  b.world.badge.visible = false; // fermée pendant que la capture est en vol
  release();
  await flush();
  assert.equal(b.world.sent.length, 0, 'aucune image envoyée sans pastille visible');
  assert.equal(b.eyes.isSharing(), false);
  assert.match(b.journal.tail(1)[0], /pastille fermée/);
});

test('arrêt : session vocale fermée, arrêt manuel, arrêt d\'urgence — la capture en vol est jetée', async () => {
  const w = makeWorld();
  w.eyes.startShare({ seconds: 60 });
  await w.clock.advance(2000);
  w.world.voice = false;
  await w.clock.advance(1000);
  assert.equal(w.eyes.isSharing(), false);
  assert.match(w.journal.tail(1)[0], /session vocale fermée/);

  // Capture en vol au moment de l'arrêt : l'image est jetée, rien n'est envoyé.
  const slow = makeWorld();
  let release;
  slow.world.captureImpl = () => new Promise((resolve) => { release = () => resolve({ ok: true, jpegBase64: 'MARKER-LATE'.padEnd(300, 'A'), grid: grid(99), width: 1, height: 1, bytes: 1 }); });
  slow.eyes.startShare({ seconds: 60 });
  await flush();
  const res = slow.eyes.stopShare('arrêt d\'urgence');
  assert.equal(res.wasSharing, true);
  release();
  await flush();
  assert.equal(slow.world.sent.length, 0, 'l\'image arrivée après l\'arrêt n\'est pas envoyée');
  assert.match(slow.journal.tail(1)[0], /capture jetée \| arrêt pendant la capture/, 'la capture jetée reste au journal');
  assert.equal(slow.eyes.stopShare('encore').wasSharing, false, 'arrêt répété sans effet');
});

test('arrêt : erreurs de capture ou d\'envoi répétées', async () => {
  const failing = makeWorld();
  failing.world.captureImpl = async () => ({ ok: false, error: 'écran verrouillé' });
  failing.eyes.startShare({ seconds: 60 });
  await failing.clock.advance(30000);
  assert.equal(failing.eyes.isSharing(), false);
  assert.match(failing.journal.tail(1)[0], /erreurs de capture répétées/);

  const w = makeWorld();
  const noSend = createEyes({
    captureFrame: async () => ({ ok: true, jpegBase64: 'X'.repeat(200), grid: grid(Math.random() * 255), width: 1, height: 1, bytes: 1 }),
    sendFrame: () => false,
    hasSession: () => true,
    journal: w.journal,
    badge: { show: () => true, hide() {}, isVisible: () => true },
    now: w.clock.now,
    setIntervalFn: w.clock.setIntervalFn,
    clearIntervalFn: w.clock.clearIntervalFn
  });
  noSend.startShare({ seconds: 60 });
  await w.clock.advance(20000);
  assert.equal(noSend.isSharing(), false);
  assert.match(w.journal.tail(1)[0], /envoi impossible/);
});

/* ------------------------------------------------------------------------ */
/* Échantillonnage                                                            */
/* ------------------------------------------------------------------------ */

test('échantillonnage : première image envoyée, écran inchangé ignoré, changement envoyé', async () => {
  // Écran stable pendant 6 captures, puis il change.
  const w = makeWorld({ frames: (n) => (n <= 6 ? 50 : 200) });
  w.eyes.startShare({ seconds: 60 });
  await w.clock.advance(15000);
  const sentCaptures = w.world.sent.map((s) => Number(s.data.match(/MARKER-IMAGE-(\d+)-/)[1]));
  assert.deepEqual(sentCaptures.slice(0, 2), [1, 7], 'image n°1 puis le premier changement (n°7)');
  assert.ok(w.world.captures > sentCaptures.length, 'des captures ont été ignorées');
  assert.ok(w.world.sent.every((s) => s.mime === 'image/jpeg'));
  w.eyes.stopShare('fin');
});

test('échantillonnage : au plus 30 images par minute', async () => {
  const w = makeWorld({ limits: { intervalMs: 1000 } }); // une capture par seconde, l'écran change à chaque fois
  w.eyes.startShare({ seconds: 120 });
  await w.clock.advance(59000);
  assert.ok(w.world.sent.length <= 30, `envoyées : ${w.world.sent.length}`);
  assert.equal(w.world.sent.length, 30);
  assert.match(w.journal.tail(1)[0], /limite de 30 images par minute/);
  w.eyes.stopShare('fin');
});

/* ------------------------------------------------------------------------ */
/* Critère 2 : chaque capture apparaît dans le journal                        */
/* ------------------------------------------------------------------------ */

test('critère 2 : une ligne de journal par capture, envoyée ou ignorée', async () => {
  const w = makeWorld({ frames: (n) => (n % 3 === 0 ? 220 : 40) });
  w.eyes.startShare({ seconds: 30 });
  await w.clock.advance(30000);
  const lines = w.journal.tail(300);
  const captureLines = lines.filter((l) => /capture (envoyée|ignorée|échouée|non envoyée)/.test(l));
  assert.equal(captureLines.length, w.world.captures, 'une ligne par capture');
  assert.ok(captureLines.some((l) => l.includes('capture envoyée')));
  assert.ok(captureLines.some((l) => l.includes('capture ignorée')));
  assert.match(lines[0], /\| partage_écran \| démarré \| 30 s/);
  assert.match(lines.at(-1), /terminé \| durée atteinte · \d+ envoyée\(s\)/);
  assert.ok(lines.every((l) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| N2 \| /.test(l)));
});

/* ------------------------------------------------------------------------ */
/* Critère 3 : aucune image dans les logs ni sur le disque                    */
/* ------------------------------------------------------------------------ */

test('critère 3 : pendant tout un partage, aucune image dans la console, la sortie, le journal ni sur le disque', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarra-eyes-'));
  const recorded = { console: [], stdio: [], fsWrites: [] };
  const restore = [];
  try {
    for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
      const original = console[method];
      console[method] = (...args) => recorded.console.push(args.map(String).join(' '));
      restore.push(() => { console[method] = original; });
    }
    for (const stream of [process.stdout, process.stderr]) {
      const original = stream.write;
      stream.write = function spy(chunk, ...rest) { recorded.stdio.push(String(chunk)); return original.call(this, chunk, ...rest); };
      restore.push(() => { stream.write = original; });
    }
    for (const name of ['writeFileSync', 'appendFileSync', 'writeFile', 'appendFile', 'createWriteStream', 'writeSync', 'write']) {
      const original = fs[name];
      if (typeof original !== 'function') continue;
      fs[name] = function spy(...args) { recorded.fsWrites.push(args.map((a) => (Buffer.isBuffer(a) ? a.toString('latin1') : String(a))).join('|')); return original.apply(this, args); };
      restore.push(() => { fs[name] = original; });
    }
    for (const name of ['writeFile', 'appendFile']) {
      const original = fs.promises[name];
      fs.promises[name] = async function spy(...args) { recorded.fsWrites.push(args.map(String).join('|')); return original.apply(this, args); };
      restore.push(() => { fs.promises[name] = original; });
    }

    const journalFile = path.join(dir, 'journal', 'sarra-journal.log');
    const w = makeWorld({ journalFile });
    w.eyes.startShare({ seconds: 20 });
    await w.clock.advance(25000);
    assert.equal(w.eyes.isSharing(), false);
    assert.ok(w.world.sent.length >= 5, 'des images ont bien été envoyées (témoin positif)');
    assert.ok(w.world.sent[0].data.startsWith('MARKER-IMAGE-1-'));

    while (restore.length) restore.pop()();

    const everything = [...recorded.console, ...recorded.stdio, ...recorded.fsWrites].join('\n');
    assert.ok(!/MARKER-IMAGE/.test(everything), 'aucune image dans la console, la sortie ou une écriture disque');
    assert.ok(!/QUJDQUJD/.test(everything), 'aucun bloc base64 en clair');
    assert.ok(!/data:image/i.test(everything));
    assert.ok(recorded.fsWrites.some((w2) => /capture envoyée/.test(w2)), 'le journal est bien écrit sur le disque (témoin positif)');

    const onDisk = fs.readFileSync(journalFile, 'utf8');
    assert.ok(!/MARKER-IMAGE|QUJDQUJD/.test(onDisk), 'journal sur disque sans image');
    assert.ok(!/MARKER-IMAGE|QUJDQUJD/.test(w.journal.tail(500).join('\n')), 'journal en mémoire sans image');
    const leftovers = fs.readdirSync(dir, { recursive: true });
    assert.deepEqual(leftovers.map(String).sort(), ['journal', path.join('journal', 'sarra-journal.log')].sort(), 'rien d\'autre sur le disque');
  } finally {
    while (restore.length) restore.pop()();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('critère 3 : le code du partage n\'écrit jamais lui-même (ni fs, ni console, ni processus)', () => {
  for (const file of ['share-controller.js', 'frame-diff.js', 'state-machine.js', 'intents.js']) {
    const source = fs.readFileSync(path.join(LIB, 'eyes', file), 'utf8');
    assert.ok(!/require\(['"](fs|child_process|net|http|https|electron)['"]\)/.test(source), `${file} : aucun module d'écriture ou réseau`);
    assert.ok(!/\bconsole\./.test(source), `${file} : pas de console`);
    assert.ok(!/localStorage|indexedDB|writeFile|appendFile|createWriteStream/.test(source), `${file} : pas de stockage`);
  }
  const vision = fs.readFileSync(path.join(LIB, 'screen-vision.js'), 'utf8');
  const fnStart = vision.indexOf('async function captureFrameForShare');
  const fnBody = vision.slice(fnStart, vision.indexOf('/**', fnStart));
  assert.ok(!/writeFile|appendFile|console\.|lastCapture\s*=/.test(fnBody), 'la capture du partage ne touche ni au disque, ni à la console, ni au cache');
});

/* ------------------------------------------------------------------------ */
/* Outils et branchement                                                      */
/* ------------------------------------------------------------------------ */

test('outils : stop_screen_share (niveau 1) arrête le partage ; see_screen refuse pendant un partage', async () => {
  const w = makeWorld();
  const { broker, calls } = brokerWith(w, { approve: () => true });
  await broker.request({ tool: 'share_screen', args: { seconds: 30 } }, { source: 'menu' });
  assert.equal(w.eyes.isSharing(), true);

  const look = await broker.request({ tool: 'see_screen', args: { question: 'Que vois-tu ?' } }, { source: 'live' });
  assert.equal(look.ok, false);
  assert.match(look.error, /partage d'écran est déjà actif/);
  assert.equal(calls.approvals.length, 1, 'aucune boîte pour le coup d\'œil pendant le partage');

  const again = await broker.request({ tool: 'share_screen', args: {} }, { source: 'voice' });
  assert.equal(again.ok, false);
  assert.match(again.error, /déjà en cours/);

  const stop = await broker.request({ tool: 'stop_screen_share', args: {} }, { source: 'live' });
  assert.equal(stop.ok, true);
  assert.equal(calls.approvals.length, 1, 'arrêter ne demande aucun clic');
  assert.deepEqual(broker.forModel(stop), { wasSharing: true, ok: true, status: 'done' });
  assert.equal(w.eyes.isSharing(), false);
  assert.equal((await broker.request({ tool: 'stop_screen_share', args: {} }, { source: 'live' })).ok, true, 'arrêt sans partage : sans effet');
});

test('outils : le modèle ne peut pas démarrer de partage (share_screen n\'est pas exposé)', () => {
  const tools = createDefaultTools({ getState: () => ({}) });
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.equal(byName.share_screen.exposeToModel, false);
  assert.equal(byName.share_screen.level, 2);
  assert.equal(byName.stop_screen_share.exposeToModel, true);
  assert.equal(byName.stop_screen_share.level, 1);
  assert.equal(byName.see_screen.level, 2);
  const { buildSetup } = require(path.join(DESKTOP, 'live.js'));
  const names = buildSetup({ model: 'm', voice: 'v', instruction: 'i' }).tools.flatMap((t) => t.functionDeclarations.map((d) => d.name));
  assert.ok(!names.includes('share_screen'));
  assert.ok(names.includes('stop_screen_share'));
});

test('main.js : voix, menu et raccourci n\'arment que la confirmation ; aucun canal vidéo pour l\'interface', () => {
  const main = fs.readFileSync(path.join(DESKTOP, 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(DESKTOP, 'preload.js'), 'utf8');
  assert.match(main, /handleEyesIntent\(matchEyesIntent\(liveEvent\.text\)\)/);
  assert.match(main, /tool: 'share_screen', args: \{\} \}, \{ source: 'voice' \}/);
  assert.match(main, /SHORTCUT_EYES = 'CommandOrControl\+Shift\+E'/);
  assert.match(main, /register\(SHORTCUT_EYES, \(\) => toggleEyes\('shortcut'\), 'eyes'\)/);
  assert.match(main, /Partager l’écran avec Sarra…/);
  assert.match(main, /broker\.onStop\(\(\) => eyesRef\.stopShare/);
  assert.equal((main.match(/liveManager\.sendVideo\(/g) || []).length, 1, 'une seule voie vers la vidéo : le partage');
  assert.ok(!/live:video/.test(main) && !/live:video/.test(preload), 'pas de canal IPC pour pousser des images');
  assert.ok(!/sendVideo/.test(preload));
  assert.match(main, /activeLiveSessionId = null;\s*eyesRef\.stopShare\('session vocale fermée'\)/);
  assert.match(preload, /'eyes:state'/);
  assert.match(main, /ipcMain\.handle\('eyes:start'[\s\S]*?broker\.request\(\{ tool: 'share_screen'/);
});

test('pastille : page sans réseau, texte sans innerHTML, pont minimal, fenêtre isolée', () => {
  const html = fs.readFileSync(path.join(DESKTOP, 'eyes-badge.html'), 'utf8');
  const preload = fs.readFileSync(path.join(DESKTOP, 'eyes-badge-preload.js'), 'utf8');
  const badge = fs.readFileSync(path.join(DESKTOP, 'eyes-badge.js'), 'utf8');
  assert.ok(!/https?:\/\//.test(html), 'aucune ressource distante');
  assert.match(html, /default-src 'none'/);
  assert.ok(!/innerHTML|eval\(|document\.write/.test(html));
  assert.match(html, /Sarra voit votre écran/);
  assert.match(html, /Arrêter/);
  assert.deepEqual([...preload.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]), ['stop', 'onTick']);
  assert.match(badge, /sandbox: true/);
  assert.match(badge, /devTools: false/);
  assert.match(badge, /contextIsolation: true/);
  assert.match(badge, /alwaysOnTop: true/);
  assert.match(badge, /event\.sender === win\.webContents/, 'seule la pastille peut demander l\'arrêt');
  assert.match(badge, /showInactive\(\)/);
});

test('instruction Live : explique les yeux sans promettre ce que Sarra ne peut pas faire', () => {
  const { composeLiveInstruction } = require(path.join(LIB, 'live-instruction.js'));
  const text = composeLiveInstruction({ state: { avatarName: 'Sarra', userName: 'Test' } });
  assert.match(text, /see_screen/);
  assert.match(text, /stop_screen_share/);
  assert.match(text, /Ctrl\+Maj\+E/);
  assert.match(text, /tu ne peux pas le démarrer toi-même/);
  assert.ok(!/pressEnter/.test(text));
});
