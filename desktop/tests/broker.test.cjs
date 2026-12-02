'use strict';

/**
 * Tests du broker d'outils (cahier V2.2, §10 étape 1 « broker »).
 * Lancer :  node --test desktop/tests/broker.test.cjs
 *
 * Critères visés :
 *  1. un appel de niveau 2 sans jeton est refusé et journalisé ;
 *  2. un jeton ne sert qu'une fois et pour une seule action ;
 *  3. le raccourci d'arrêt coupe les tâches en cours et tout partage d'écran.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BROKER_DIR = path.join(__dirname, '..', 'lib', 'broker');
const { createBroker } = require(path.join(BROKER_DIR, 'broker.js'));
const { createJournal, sanitize } = require(path.join(BROKER_DIR, 'journal.js'));
const { createTokenStore } = require(path.join(BROKER_DIR, 'tokens.js'));
const { validate, toGeminiParameters } = require(path.join(BROKER_DIR, 'schema.js'));
const { createDefaultTools, parseOpenUrl, isLocalHost } = require(path.join(BROKER_DIR, 'tools.js'));
const { toGeminiDeclaration } = require(path.join(BROKER_DIR, 'index.js'));

const silent = { warn() {}, error() {}, log() {} };
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Fabrique un broker avec de faux outils et une fausse confirmation. */
function makeBroker({ approve = true, tools, now, tokenStore, maxSequenceActions, sequenceIdleMs } = {}) {
  const log = { ran: [], approvals: [], notified: [], tasksDone: [], minted: [] };
  const clock = { t: 1700000000000 };
  const nowFn = now || (() => clock.t);
  const store = tokenStore || createTokenStore({ now: nowFn });
  const spyStore = {
    mint: (tool, args) => { const m = store.mint(tool, args); log.minted.push(m.token); return m; },
    consume: (...a) => store.consume(...a),
    revokeAll: () => store.revokeAll(),
    size: () => store.size()
  };
  const journal = createJournal({ now: nowFn, logger: silent });
  const defaults = [
    {
      name: 'lvl1', level: 1, exposeToModel: true,
      parameters: { type: 'object', properties: { n: { type: 'integer', minimum: 0, maximum: 9 } }, required: ['n'] },
      describe: (a) => ({ summary: `n=${a.n}` }),
      run: async (a) => { log.ran.push(['lvl1', a]); return { ok: true, n: a.n }; }
    },
    {
      name: 'lvl2', level: 2, exposeToModel: true,
      parameters: { type: 'object', properties: { text: { type: 'string', maxLength: 50 } }, required: ['text'] },
      describe: (a) => ({ summary: `${a.text.length} car.`, preview: a.text }),
      run: async (a) => { log.ran.push(['lvl2', a]); return { ok: true, typedChars: a.text.length }; },
      modelResult: (r) => ({ typedChars: r.typedChars })
    },
    {
      name: 'lvl3', level: 3, exposeToModel: true,
      parameters: { type: 'object', properties: {} }
    }
  ];
  let approveImpl = typeof approve === 'function' ? approve : async () => approve;
  const broker = createBroker({
    tools: tools || defaults,
    journal,
    tokenStore: spyStore,
    now: nowFn,
    maxSequenceActions,
    sequenceIdleMs,
    requestApproval: async (req) => { log.approvals.push(req); return approveImpl(req); },
    onNotify: (n) => log.notified.push(n),
    onTaskDone: (t) => log.tasksDone.push(t),
    logger: silent
  });
  return { broker, journal, log, clock, store, setApprove: (fn) => { approveImpl = fn; } };
}

/* ------------------------------------------------------------------------ */
/* Schémas                                                                    */
/* ------------------------------------------------------------------------ */

test('schema : un argument non déclaré est refusé (pressEnter ne passe plus)', () => {
  const schema = { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 5 } }, required: ['text'] };
  assert.equal(validate(schema, { text: 'abc' }).ok, true);
  assert.match(validate(schema, { text: 'abc', pressEnter: true }).error, /inattendu : pressEnter/);
  assert.match(validate(schema, {}).error, /manquant : text/);
  assert.match(validate(schema, { text: 42 }).error, /texte/);
  assert.match(validate(schema, { text: 'abcdefg' }).error, /trop long/);
  assert.match(validate(schema, { text: 'a\u0000b' }).error, /interdit/);
  assert.equal(validate(schema, JSON.parse('{"__proto__": {"x": 1}, "text": "a"}')).ok, false);
  assert.equal(validate(schema, 'texte').ok, false);
  assert.equal(validate(schema, null).ok, false, 'null = objet vide, donc argument manquant');
  const copy = validate(schema, { text: 'abc' }).value;
  assert.deepEqual(copy, { text: 'abc' });
});

test('schema : toGeminiParameters produit la forme attendue par l\'API Live', () => {
  const out = toGeminiParameters({
    type: 'object',
    properties: { emotion: { type: 'string', enum: ['joy'], description: 'x' }, level: { type: 'number' } },
    required: ['emotion']
  });
  assert.deepEqual(out, {
    type: 'OBJECT',
    properties: { emotion: { type: 'STRING', enum: ['joy'], description: 'x' }, level: { type: 'NUMBER' } },
    required: ['emotion']
  });
});

/* ------------------------------------------------------------------------ */
/* Jetons                                                                     */
/* ------------------------------------------------------------------------ */

test('jetons : un jeton ne sert qu\'une fois', () => {
  const store = createTokenStore();
  const { token } = store.mint('lvl2', { text: 'a' });
  assert.equal(store.consume(token, 'lvl2', { text: 'a' }).ok, true);
  const again = store.consume(token, 'lvl2', { text: 'a' });
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'inconnu');
});

test('jetons : lié à l\'action exacte, et brûlé s\'il est présenté pour une autre', () => {
  const store = createTokenStore();
  const { token } = store.mint('lvl2', { text: 'a' });
  assert.equal(store.consume(token, 'lvl2', { text: 'b' }).reason, 'autre action');
  assert.equal(store.consume(token, 'lvl2', { text: 'a' }).ok, false, 'le jeton est déjà brûlé');
  const other = store.mint('lvl2', { text: 'a' });
  assert.equal(store.consume(other.token, 'lvl1', { text: 'a' }).reason, 'autre action', 'autre outil');
});

test('jetons : l\'ordre des clés ne change pas l\'empreinte, l\'expiration est respectée', () => {
  let t = 1000;
  const store = createTokenStore({ ttlMs: 500, now: () => t });
  const a = store.mint('x', { a: 1, b: 2 });
  assert.equal(store.consume(a.token, 'x', { b: 2, a: 1 }).ok, true);
  const b = store.mint('x', { a: 1 });
  t += 501;
  assert.equal(store.consume(b.token, 'x', { a: 1 }).reason, 'expiré');
  assert.equal(store.consume('', 'x', {}).reason, 'absent');
  assert.equal(store.consume(undefined, 'x', {}).reason, 'absent');
});

/* ------------------------------------------------------------------------ */
/* Journal                                                                    */
/* ------------------------------------------------------------------------ */

test('journal : une ligne lisible, sans secret, sans image, sans texte long', () => {
  const journal = createJournal({ now: () => 1700000000000, logger: silent });
  const line = journal.record({
    tool: 'type_text',
    level: 2,
    result: 'refusé',
    detail: 'clé AIzaSyA1234567890abcdefghijklmnop et fva_live_abcdef123456 et data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD\nsuite',
    source: 'live'
  });
  assert.match(line, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| N2 \| type_text \| refusé \| /);
  assert.ok(line.endsWith('| live'));
  assert.ok(!line.includes('\n'));
  assert.ok(!line.includes('AIzaSy'));
  assert.ok(!line.includes('fva_live_'));
  assert.ok(!line.includes('/9j/'));
  assert.equal(sanitize('mot '.repeat(200)).length, 120);
  assert.ok(!sanitize('QUJD'.repeat(40)).includes('QUJDQUJD'), 'un long bloc base64 est masqué');
  assert.equal(sanitize('a | b'), 'a ¦ b', 'le séparateur ne casse pas la ligne');
});

test('journal : écrit dans un fichier, tourne au-delà de la taille max, survit à une erreur disque', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarra-journal-'));
  try {
    const file = path.join(dir, 'sous', 'journal.log');
    const journal = createJournal({ file, maxBytes: 200, logger: silent });
    for (let i = 0; i < 12; i += 1) journal.record({ tool: 'lvl1', level: 1, result: 'ok', detail: `ligne ${i}` });
    assert.ok(fs.existsSync(file));
    assert.ok(fs.existsSync(`${file}.1`), 'rotation');
    assert.equal(journal.tail(3).length, 3);

    const warnings = [];
    const broken = createJournal({
      file: path.join(dir, 'x.log'),
      fsImpl: { ...fs, appendFileSync: () => { throw new Error('disque plein'); } },
      logger: { ...silent, warn: (m) => warnings.push(m) }
    });
    assert.doesNotThrow(() => broken.record({ tool: 't', level: 1, result: 'ok' }));
    broken.record({ tool: 't', level: 1, result: 'ok' });
    assert.equal(warnings.length, 1, 'un seul avertissement');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------------ */
/* Critère 1 : niveau 2 sans jeton                                            */
/* ------------------------------------------------------------------------ */

test('critère 1 : un appel de niveau 2 sans jeton est refusé et journalisé', async () => {
  const { broker, journal, log } = makeBroker();
  const res = await broker.invoke({ tool: 'lvl2', args: { text: 'bonjour' }, source: 'live' });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'approval_required');
  assert.equal(log.ran.length, 0, 'rien n\'est exécuté');
  const lines = journal.tail();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\| N2 \| lvl2 \| refusé \| sans jeton \| live$/);
});

test('critère 1 : un jeton inventé est refusé et journalisé', async () => {
  const { broker, journal, log } = makeBroker();
  const res = await broker.invoke({ tool: 'lvl2', args: { text: 'x' }, token: 'a'.repeat(64), source: 'ipc' });
  assert.equal(res.ok, false);
  assert.equal(log.ran.length, 0);
  assert.match(journal.tail()[0], /jeton refusé \(inconnu\)/);
});

test('critère 1 : le modèle ne peut pas fournir son propre jeton via request()', async () => {
  const { broker, log } = makeBroker({ approve: false });
  const res = await broker.request({ tool: 'lvl2', args: { text: 'x' }, token: 'a'.repeat(64) }, { source: 'live' });
  assert.equal(res.status, 'declined');
  assert.equal(log.approvals.length, 1, 'la confirmation native est toujours demandée');
  assert.equal(log.ran.length, 0);
});

test('niveau 3 refusé même demandé, outil inconnu refusé, arguments invalides refusés (tout journalisé)', async () => {
  const { broker, journal, log } = makeBroker();
  assert.equal((await broker.request({ tool: 'lvl3', args: {} }, { source: 'live' })).status, 'refused');
  assert.equal((await broker.request({ tool: 'rm_rf', args: {} }, { source: 'live' })).status, 'refused');
  assert.equal((await broker.request({ tool: 'lvl2', args: { text: 'x', pressEnter: true } }, { source: 'live' })).status, 'refused');
  assert.equal((await broker.request({ tool: 42, args: {} }, { source: 'live' })).status, 'refused');
  assert.equal(log.approvals.length, 0, 'aucune boîte de dialogue pour un appel invalide');
  assert.equal(log.ran.length, 0);
  const text = journal.tail().join('\n');
  assert.match(text, /niveau 3 : action interdite/);
  assert.match(text, /outil inconnu/);
  assert.match(text, /inattendu : pressEnter/);
});

/* ------------------------------------------------------------------------ */
/* Critère 2 : usage unique et lié à l'action                                 */
/* ------------------------------------------------------------------------ */

test('critère 2 : après un clic, l\'action s\'exécute une fois ; rejouer le jeton est refusé', async () => {
  const { broker, log, journal } = makeBroker();
  const res = await broker.request({ tool: 'lvl2', args: { text: 'bonjour' } }, { source: 'chat' });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'done');
  assert.equal(log.ran.length, 1);
  assert.equal(log.minted.length, 1);

  const replay = await broker.invoke({ tool: 'lvl2', args: { text: 'bonjour' }, token: log.minted[0] });
  assert.equal(replay.ok, false);
  assert.equal(log.ran.length, 1, 'pas de seconde exécution');
  assert.match(journal.tail().join('\n'), /jeton refusé \(inconnu\)/);
});

test('critère 2 : le jeton d\'une action ne sert pas pour une autre action', async () => {
  const { broker, log, store, journal } = makeBroker();
  const { token } = store.mint('lvl2', { text: 'inoffensif' });
  const res = await broker.invoke({ tool: 'lvl2', args: { text: 'dangereux' }, token });
  assert.equal(res.ok, false);
  assert.equal(log.ran.length, 0);
  assert.match(journal.tail()[0], /jeton refusé \(autre action\)/);
  const retry = await broker.invoke({ tool: 'lvl2', args: { text: 'inoffensif' }, token });
  assert.equal(retry.ok, false, 'le jeton a été brûlé par la tentative');
});

test('critère 2 : un jeton expiré est refusé', async () => {
  const { broker, log, store, clock } = makeBroker();
  const { token } = store.mint('lvl2', { text: 'a' });
  clock.t += 61000;
  const res = await broker.invoke({ tool: 'lvl2', args: { text: 'a' }, token });
  assert.equal(res.ok, false);
  assert.equal(log.ran.length, 0);
});

test('refus de l\'utilisateur : rien ne s\'exécute, aucun jeton ne reste', async () => {
  const { broker, log, journal, store } = makeBroker({ approve: false });
  const res = await broker.request({ tool: 'lvl2', args: { text: 'a' } }, { source: 'live' });
  assert.equal(res.status, 'declined');
  assert.equal(log.ran.length, 0);
  assert.equal(log.minted.length, 0);
  assert.equal(store.size(), 0);
  assert.match(journal.tail().join('\n'), /refusé \(utilisateur\)/);
  assert.deepEqual(broker.forModel(res), { ok: false, status: 'declined', error: "L'utilisateur a refusé. N'insiste pas." });
});

test('une confirmation qui plante ou répond autre chose que true vaut refus', async () => {
  for (const impl of [async () => { throw new Error('boom'); }, async () => 'oui', async () => 1, async () => undefined]) {
    const { broker, log } = makeBroker({ approve: impl });
    const res = await broker.request({ tool: 'lvl2', args: { text: 'a' } }, { source: 'live' });
    assert.equal(res.status, 'declined');
    assert.equal(log.ran.length, 0);
  }
});

test('la confirmation reçoit l\'aperçu exact et un signal d\'annulation', async () => {
  const { broker, log } = makeBroker();
  await broker.request({ tool: 'lvl2', args: { text: 'texte exact' } }, { source: 'live' });
  const req = log.approvals[0];
  assert.equal(req.preview, 'texte exact');
  assert.equal(req.tool, 'lvl2');
  assert.equal(req.level, 2);
  assert.equal(typeof req.signal.aborted, 'boolean');
});

test('une seule confirmation à la fois', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { broker, log } = makeBroker({ approve: async () => { await gate; return true; } });
  const first = broker.request({ tool: 'lvl2', args: { text: 'un' } }, { source: 'live' });
  await tick();
  const second = await broker.request({ tool: 'lvl2', args: { text: 'deux' } }, { source: 'live' });
  assert.equal(second.status, 'busy');
  release();
  assert.equal((await first).ok, true);
  assert.equal(log.ran.length, 1);
  assert.equal(log.approvals.length, 1);
});

test('une séquence de niveau 2 compte 3 actions au maximum', async () => {
  const { broker, log, clock } = makeBroker();
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await broker.request({ tool: 'lvl2', args: { text: `a${i}` } }, { source: 'live' })).ok, true);
  }
  const fourth = await broker.request({ tool: 'lvl2', args: { text: 'a3' } }, { source: 'live' });
  assert.equal(fourth.ok, false);
  assert.match(fourth.error, /limitée à 3/);
  assert.equal(log.approvals.length, 3, 'pas de quatrième boîte de dialogue');
  assert.equal(log.ran.length, 3);

  broker.newSequence();
  assert.equal((await broker.request({ tool: 'lvl2', args: { text: 'b0' } }, { source: 'live' })).ok, true, 'nouvelle séquence');

  for (let i = 0; i < 2; i += 1) await broker.request({ tool: 'lvl2', args: { text: `c${i}` } }, { source: 'live' });
  assert.equal((await broker.request({ tool: 'lvl2', args: { text: 'x' } }, { source: 'live' })).ok, false);
  clock.t += 61000;
  assert.equal((await broker.request({ tool: 'lvl2', args: { text: 'y' } }, { source: 'live' })).ok, true, 'la séquence se réinitialise après une minute d\'inactivité');
});

test('niveau 1 : exécuté sans confirmation, notification visible, journal', async () => {
  const { broker, log, journal } = makeBroker();
  const res = await broker.request({ tool: 'lvl1', args: { n: 3 } }, { source: 'live' });
  assert.equal(res.ok, true);
  assert.equal(log.approvals.length, 0);
  assert.deepEqual(log.notified.map((n) => [n.tool, n.summary]), [['lvl1', 'n=3']]);
  assert.match(journal.tail()[0], /\| N1 \| lvl1 \| envoyé \| n=3 \| live$/);
});

test('une erreur de l\'outil est journalisée et renvoyée proprement', async () => {
  const { broker, journal } = makeBroker({
    tools: [{
      name: 'boom', level: 1, parameters: { type: 'object', properties: {} },
      run: async () => { throw new Error('PowerShell exit 1'); }
    }]
  });
  const res = await broker.request({ tool: 'boom', args: {} }, { source: 'live' });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'error');
  assert.match(journal.tail()[0], /\| boom \| erreur \| PowerShell exit 1/);
});

test('forModel : « résultat non vérifié », aucun jeton ni empreinte, pas de données brutes', async () => {
  const { broker, log } = makeBroker();
  const res = await broker.request({ tool: 'lvl2', args: { text: 'abc' } }, { source: 'live' });
  const reply = broker.forModel(res);
  assert.deepEqual(reply, { typedChars: 3, ok: true, status: 'done', note: 'Action envoyée, résultat non vérifié.' });
  assert.ok(!JSON.stringify(reply).includes(log.minted[0]));
  assert.deepEqual(broker.forModel(null), { ok: false, error: 'Aucune réponse.' });
});

test('le journal ne contient jamais le texte saisi', async () => {
  const { broker, journal } = makeBroker();
  const secret = 'AIzaSyA1234567890abcdefghijklmnopq mon mot de passe';
  await broker.request({ tool: 'lvl2', args: { text: secret.slice(0, 50) } }, { source: 'live' });
  const all = journal.tail().join('\n');
  assert.ok(!all.includes('AIzaSy'));
  assert.ok(!all.includes('mot de passe'));
  assert.match(all, /50 car\./);
});

/* ------------------------------------------------------------------------ */
/* Critère 3 : arrêt d'urgence                                                */
/* ------------------------------------------------------------------------ */

function backgroundTool(state) {
  return {
    name: 'long', level: 1, background: true,
    parameters: { type: 'object', properties: {} },
    describe: () => ({ summary: 'tâche longue' }),
    run: (args, ctx) => new Promise((resolve, reject) => {
      state.signal = ctx.signal;
      state.finish = (v) => resolve(v);
      ctx.signal.addEventListener('abort', () => { state.aborted = true; reject(new Error('annulée')); });
    })
  };
}

test('tâche de fond : rend tout de suite un identifiant, annonce la fin une seule fois', async () => {
  const state = {};
  const { broker, log, journal } = makeBroker({ tools: [backgroundTool(state)] });
  const res = await broker.request({ tool: 'long', args: {} }, { source: 'live' });
  assert.equal(res.status, 'started');
  assert.match(res.taskId, /^t\d+$/);
  assert.equal(broker.status().running.length, 1);
  assert.equal(log.tasksDone.length, 0);
  state.finish({ ok: true });
  await tick(); await tick();
  assert.equal(log.tasksDone.length, 1);
  assert.equal(log.tasksDone[0].ok, true);
  assert.equal(broker.status().running.length, 0);
  assert.match(journal.tail().join('\n'), /terminé/);
});

test('critère 3 : l\'arrêt coupe les tâches en cours, sans message de fin', async () => {
  const state = {};
  const { broker, log, journal } = makeBroker({ tools: [backgroundTool(state)] });
  await broker.request({ tool: 'long', args: {} }, { source: 'live' });
  const res = broker.stopAll('arrêt demandé (raccourci)');
  assert.equal(res.tasks, 1);
  assert.equal(state.aborted, true, 'le signal d\'annulation est déclenché');
  await tick(); await tick();
  assert.equal(log.tasksDone.length, 0, 'aucune annonce de fin pour une tâche coupée');
  assert.equal(broker.status().running.length, 0);
  assert.match(journal.tail().join('\n'), /ARRÊT .*1 tâche\(s\)/);
});

test('critère 3 : l\'arrêt coupe les partages d\'écran (coupures enregistrées)', () => {
  const { broker, journal } = makeBroker();
  const calls = [];
  const off = broker.onStop(() => calls.push('partage coupé'));
  broker.onStop(() => { throw new Error('une coupure en échec ne bloque pas les autres'); });
  broker.onStop(() => calls.push('capture éteinte'));
  const res = broker.stopAll('arrêt demandé (raccourci)');
  assert.deepEqual(calls, ['partage coupé', 'capture éteinte']);
  assert.equal(res.hooks, 2);
  assert.match(journal.tail().at(-1), /ARRÊT/);
  off();
  calls.length = 0;
  broker.stopAll('x');
  assert.deepEqual(calls, ['capture éteinte']);
});

test('critère 3 : l\'arrêt pendant une confirmation annule la boîte et rien ne s\'exécute', async () => {
  let signalSeen;
  let resolveApproval;
  const { broker, log, journal } = makeBroker({
    approve: (req) => new Promise((resolve) => { signalSeen = req.signal; resolveApproval = resolve; })
  });
  const pending = broker.request({ tool: 'lvl2', args: { text: 'a' } }, { source: 'live' });
  await tick();
  assert.equal(broker.status().pendingApproval, true);
  broker.stopAll('arrêt demandé (raccourci)');
  assert.equal(signalSeen.aborted, true, 'la boîte de dialogue reçoit l\'ordre de se fermer');
  resolveApproval(true); // l'utilisateur avait cliqué « Autoriser » juste avant l'arrêt
  const res = await pending;
  assert.equal(res.status, 'stopped');
  assert.equal(log.ran.length, 0, 'un accord arrivé après l\'arrêt ne déclenche rien');
  assert.equal(log.minted.length, 0);
  assert.match(journal.tail().join('\n'), /arrêt pendant la confirmation/);
});

test('critère 3 : l\'arrêt révoque les jetons déjà créés et remet la séquence à zéro', async () => {
  const { broker, log, store } = makeBroker();
  const { token } = store.mint('lvl2', { text: 'a' });
  const res = broker.stopAll('x');
  assert.equal(res.revokedTokens, 1);
  assert.equal((await broker.invoke({ tool: 'lvl2', args: { text: 'a' }, token })).ok, false);
  assert.equal(log.ran.length, 0);

  for (let i = 0; i < 3; i += 1) await broker.request({ tool: 'lvl2', args: { text: `a${i}` } }, { source: 'live' });
  broker.stopAll('x');
  assert.equal((await broker.request({ tool: 'lvl2', args: { text: 'après arrêt' } }, { source: 'live' })).ok, true);
});

test('critère 3 : un outil lent en cours d\'exécution quand l\'arrêt tombe ne renvoie pas de succès', async () => {
  let finish;
  const slow = {
    name: 'slow', level: 1, parameters: { type: 'object', properties: {} },
    run: () => new Promise((resolve) => { finish = resolve; })
  };
  const { broker, journal } = makeBroker({ tools: [slow] });
  const pending = broker.request({ tool: 'slow', args: {} }, { source: 'live' });
  await tick();
  broker.stopAll('x');
  finish({ ok: true });
  const res = await pending;
  assert.equal(res.status, 'stopped');
  assert.match(journal.tail().join('\n'), /slow \| arrêté/);
});

/* ------------------------------------------------------------------------ */
/* Outils par défaut                                                          */
/* ------------------------------------------------------------------------ */

function makeRealTools({ approve = true, sleepImpl } = {}) {
  const calls = { typed: [], opened: [], analyzed: [] };
  const typeText = { typeIntoActiveField: async (text, opts) => { calls.typed.push({ text, opts }); return { ok: true, typedChars: text.length, pressEnter: false }; } };
  const screenVision = {
    analyzeCurrentScreen: async (args) => {
      calls.analyzed.push(args);
      return { ok: true, text: 'Un navigateur est ouvert.', width: 1280, height: 720, bytes: 90000, image: 'SECRETBASE64'.repeat(20) };
    }
  };
  const shell = { openExternal: async (href) => { calls.opened.push(href); } };
  const tools = createDefaultTools({
    typeText, screenVision, gemini: { name: 'gemini' }, shell, getState: () => ({ geminiApiKey: 'k' }),
    sleep: sleepImpl || (async () => {})
  });
  const ctx = makeBroker({ tools, approve });
  return { ...ctx, calls, tools };
}

test('type_text : confirmation, puis collage sans Entrée', async () => {
  const { broker, calls, log } = makeRealTools();
  const res = await broker.request({ tool: 'type_text', args: { text: 'Bonjour à tous' } }, { source: 'live' });
  assert.equal(res.ok, true);
  assert.deepEqual(calls.typed, [{ text: 'Bonjour à tous', opts: { pressEnter: false } }]);
  assert.match(log.approvals[0].preview, /Bonjour à tous/);
  assert.match(log.approvals[0].note, /Entrée/);
  const refused = await broker.request({ tool: 'type_text', args: { text: 'x', pressEnter: true } }, { source: 'live' });
  assert.equal(refused.ok, false);
  assert.equal(calls.typed.length, 1);
  assert.equal((await broker.request({ tool: 'type_text', args: { text: '   ' } }, { source: 'live' })).ok, false);
  assert.equal((await broker.request({ tool: 'type_text', args: { text: 'a'.repeat(5001) } }, { source: 'live' })).ok, false);
});

test('type_text : un arrêt pendant le délai de mise au point annule la saisie', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { broker, calls } = makeRealTools({ sleepImpl: () => gate });
  const pending = broker.request({ tool: 'type_text', args: { text: 'a' } }, { source: 'live' });
  await tick(); await tick();
  broker.stopAll('x');
  release();
  const res = await pending;
  assert.equal(res.ok, false);
  assert.equal(calls.typed.length, 0, 'rien n\'a été collé');
});

test('see_screen : niveau 2, la réponse au modèle ne contient que le texte, jamais l\'image', async () => {
  const { broker, calls, journal, log } = makeRealTools();
  const res = await broker.request({ tool: 'see_screen', args: { question: 'Que vois-tu ?' } }, { source: 'live' });
  assert.equal(res.ok, true);
  assert.equal(log.approvals.length, 1, 'une capture demande un clic');
  assert.equal(calls.analyzed[0].prompt, 'Que vois-tu ?');
  const reply = broker.forModel(res);
  assert.deepEqual(reply, { text: 'Un navigateur est ouvert.', ok: true, status: 'done' });
  assert.ok(!JSON.stringify(reply).includes('SECRETBASE64'));
  assert.ok(!journal.tail().join('\n').includes('SECRETBASE64'));
  assert.match(journal.tail().join('\n'), /see_screen \| ok \| capture, question de 13 caractères/);
  assert.equal((await broker.request({ tool: 'see_screen', args: { question: 'q'.repeat(301) } }, { source: 'live' })).ok, false);
});

test('open_url : seules les adresses http(s) publiques, domaine affiché et journalisé', async () => {
  const { broker, calls, journal, log } = makeRealTools();
  const ok = await broker.request({ tool: 'open_url', args: { url: 'https://example.com/page?q=1' } }, { source: 'ui' });
  assert.equal(ok.ok, true);
  assert.deepEqual(calls.opened, ['https://example.com/page?q=1']);
  assert.equal(log.approvals.length, 0);
  assert.deepEqual(log.notified.map((n) => n.summary), ['ouvre example.com']);
  assert.match(journal.tail().join('\n'), /open_url \| envoyé \| ouvre example\.com/);

  for (const bad of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'ftp://example.com/x', 'ms-msdt:/id', 'https://user:pass@example.com/', 'pas une adresse', '']) {
    const res = await broker.request({ tool: 'open_url', args: { url: bad } }, { source: 'ui' });
    assert.equal(res.ok, false, `refusée : ${bad}`);
  }
  assert.equal(calls.opened.length, 1);
});

test('open_url : les adresses locales ne sont ouvertes que par l\'interface, pas par le modèle', async () => {
  const { broker, calls } = makeRealTools();
  for (const local of ['http://127.0.0.1:3000/', 'http://localhost:3000/api/auto-key', 'http://[::1]/', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://2130706433/', 'http://169.254.169.254/latest/meta-data/']) {
    assert.equal((await broker.request({ tool: 'open_url', args: { url: local } }, { source: 'live' })).ok, false, `modèle : ${local}`);
    assert.equal((await broker.request({ tool: 'open_url', args: { url: local } }, { source: 'ipc' })).ok, false, `ipc : ${local}`);
  }
  assert.equal(calls.opened.length, 0);
  assert.equal((await broker.request({ tool: 'open_url', args: { url: 'http://127.0.0.1:3000/' } }, { source: 'ui' })).ok, true, 'le bouton « ouvrir le tableau de bord » reste possible');
  assert.deepEqual(calls.opened, ['http://127.0.0.1:3000/']);
  assert.equal(isLocalHost('example.com'), false);
  assert.equal(isLocalHost('172.32.0.1'), false);
  assert.equal(isLocalHost('172.16.0.1'), true);
  assert.equal(parseOpenUrl('https://exämple.com/').url.hostname, 'xn--exmple-cua.com', 'le domaine affiché est la forme punycode');
});

/* ------------------------------------------------------------------------ */
/* Branchement dans l'application (contrôles sur le code source)             */
/* ------------------------------------------------------------------------ */

const DESKTOP = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(DESKTOP, rel), 'utf8');

test('main.js : le modèle n\'a aucun autre canal que le broker', () => {
  const main = read('main.js');
  assert.ok(!/typingGuard|createTypingGuard/.test(main), 'ancienne garde de saisie retirée');
  assert.equal((main.match(/typeText\.typeIntoActiveField\(/g) || []).length, 0);
  assert.equal((main.match(/shell\.openExternal\(/g) || []).length, 0, 'openExternal ne passe plus que par open_url');
  assert.equal((main.match(/screenVision\.(analyzeCurrentScreen|capturePrimaryScreen)\(/g) || []).length, 1, 'une seule capture directe : le chemin « includeScreen » explicite');
  assert.match(main, /broker\.isModelTool\(liveEvent\.name\)/);
  assert.ok(!/liveEvent\.name === 'type_text'|liveEvent\.name === 'see_screen'/.test(main), 'plus d\'aiguillage direct dans le gestionnaire Live');
});

test('main.js : tools:invoke ignore tout jeton venu de l\'interface', () => {
  const main = read('main.js');
  const block = main.slice(main.indexOf("ipcMain.handle('tools:invoke'"), main.indexOf("ipcMain.handle('tools:stop'"));
  assert.ok(block.includes('broker.request('));
  assert.ok(!/token/i.test(block), 'le gestionnaire ne lit aucun jeton');
  assert.ok(!/broker\.invoke\(/.test(main), 'main.js n\'appelle jamais l\'exécuteur strict directement');
});

test('main.js : raccourci d\'arrêt global, entrée de menu visible, coupure de la capture', () => {
  const main = read('main.js');
  assert.match(main, /SHORTCUT_STOP = 'CommandOrControl\+Shift\+X'/);
  assert.match(main, /register\(SHORTCUT_STOP, \(\) => emergencyStop\('raccourci'\), 'stop'\)/);
  assert.match(main, /label: 'Arrêt d’urgence'/);
  assert.match(main, /broker\.onStop\(\(\) => \{\s*const res = screenVision\.setEnabled\(false\)/);
  assert.match(main, /ipcMain\.handle\('tools:stop'/);
  assert.match(read('preload.js'), /'broker:event'/);
});

test('screen:capture ne renvoie plus d\'image à l\'interface', () => {
  const main = read('main.js');
  const block = main.slice(main.indexOf("ipcMain.handle('screen:capture'"), main.indexOf("ipcMain.handle('screen:analyze'"));
  assert.match(block, /ok: false/);
  assert.ok(!/capturePrimaryScreen/.test(block));
});

test('live.js : chaque outil déclaré au modèle existe dans le broker, avec le même schéma', () => {
  const { buildSetup } = require(path.join(DESKTOP, 'live.js'));
  const declarations = buildSetup({ model: 'm', voice: 'v', instruction: 'i' }).tools.flatMap((t) => t.functionDeclarations || []);
  const { tools } = makeRealTools();
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const decl of declarations) {
    if (decl.name === 'set_emotion') continue; // animation de l'avatar : aucune action sur l'ordinateur
    const def = byName.get(decl.name);
    assert.ok(def && def.exposeToModel, `${decl.name} doit être un outil du broker exposé au modèle`);
    assert.deepEqual(decl, toGeminiDeclaration(def), `déclaration de ${decl.name}`);
  }
  for (const def of tools.filter((t) => t.exposeToModel)) {
    assert.ok(declarations.some((d) => d.name === def.name), `${def.name} est exposé mais non déclaré`);
  }
  assert.ok(declarations.some((d) => d.name === 'open_url'), 'open_url est proposé au modèle depuis l\'étape « mains API »');
});
