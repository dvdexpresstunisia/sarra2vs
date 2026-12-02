'use strict';
// Aides pour les tests des outils (pas un fichier de test lui-même).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const SCRIPTS = path.resolve(__dirname, '..');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `sarra-outils-${name}-`));
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const load = (rel) => import(pathToFileURL(path.join(SCRIPTS, rel)).href);

function write(root, rel, text) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const exists = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));

/** Copie scripts/ (sans les tests des outils) dans root/scripts. */
function copyScripts(root) {
  const dest = path.join(root, 'scripts');
  fs.cpSync(SCRIPTS, dest, { recursive: true, filter: (src) => path.basename(src) !== 'tests' });
}

/** Petit projet de démonstration avec un test qui passe. */
function makeProject(root, { withScripts = true } = {}) {
  write(root, 'package.json', '{"name":"fx","private":true}\n');
  write(root, 'src/app.js', 'module.exports = { version: 1 };\n');
  write(
    root,
    'tests/app.test.cjs',
    "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst app = require('../src/app.js');\ntest('version', () => assert.ok(app.version >= 1));\n",
  );
  if (withScripts) copyScripts(root);
}

/** Patch « fichier entier » : old/neu = texte (null = absent). Fonctionne avec git apply. */
function makePatch(changes) {
  let out = '';
  for (const { path: p, old, neu } of changes) {
    const oldLines = old == null ? [] : old.replace(/\n$/, '').split('\n');
    const newLines = neu == null ? [] : neu.replace(/\n$/, '').split('\n');
    out += `--- ${old == null ? '/dev/null' : `a/${p}`}\n+++ ${neu == null ? '/dev/null' : `b/${p}`}\n`;
    out += `@@ -${old == null ? '0,0' : `1,${oldLines.length}`} +${neu == null ? '0,0' : `1,${newLines.length}`} @@\n`;
    out += oldLines.map((l) => `-${l}`).join('\n') + (oldLines.length ? '\n' : '');
    out += newLines.map((l) => `+${l}`).join('\n') + (newLines.length ? '\n' : '');
  }
  return out;
}

const APP = (v) => `module.exports = { version: ${v} };\n`;

module.exports = { SCRIPTS, tmp, rm, load, write, read, exists, copyScripts, makeProject, makePatch, APP };
