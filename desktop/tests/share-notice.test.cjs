'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createShareNotifier, STOP_TEXT } = require('../lib/eyes/share-notice');
const eyes = require('../lib/eyes');

test('exporté par lib/eyes', () => assert.equal(eyes.createShareNotifier, createShareNotifier));

test('une note au début, une à la fin, rien entre les deux', () => {
  const sent = [];
  const on = createShareNotifier({ send: (t) => { sent.push(t); return true; } });
  on({ sharing: false });
  on({ sharing: true, remainingMs: 30000 });
  on({ sharing: true, remainingMs: 20000 });
  on({ sharing: false });
  on({ sharing: false });
  assert.equal(sent.length, 2);
  assert.match(sent[0], /partag/);
  assert.match(sent[0], /30 secondes/);
  assert.equal(sent[1], STOP_TEXT);
});

test('un send qui plante ne casse pas le partage', () => {
  const on = createShareNotifier({ send: () => { throw new Error('boom'); } });
  assert.doesNotThrow(() => { on({ sharing: true }); on({ sharing: false }); });
});

test('état invalide ignoré, send obligatoire', () => {
  const sent = [];
  const on = createShareNotifier({ send: (t) => sent.push(t) });
  on(null); on(undefined);
  assert.equal(sent.length, 0);
  assert.throws(() => createShareNotifier({}), TypeError);
});

test('sans durée connue, pas de « pendant environ »', () => {
  const sent = [];
  createShareNotifier({ send: (t) => sent.push(t) })({ sharing: true });
  assert.doesNotMatch(sent[0], /environ/);
});
