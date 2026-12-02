'use strict';

/**
 * Tests de la fin de la phase 0 : CSP, bibliothèques locales, permissions, sandbox, noms courts 8.3.
 * Lancer :  node --test desktop/tests/phase0b.test.cjs
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DESKTOP = path.join(__dirname, '..');
const ROOT = path.join(DESKTOP, '..');
const { resolveStaticPath } = require(path.join(DESKTOP, 'lib', 'static-guard.js'));
const { cspHeader, buildCsp, DIRECTIVES } = require(path.join(DESKTOP, 'lib', 'csp.js'));
const { createPermissionPolicy, sameOrigin } = require(path.join(DESKTOP, 'lib', 'permissions.js'));

const APP_HTML = path.join(ROOT, 'Sarra — avatar VRM & lipsync avancé.html');
const read = (file) => fs.readFileSync(file, 'utf8');

/* ------------------------------------------------------------------------ */
/* Noms courts 8.3                                                            */
/* ------------------------------------------------------------------------ */

test('static-guard : les noms courts 8.3 de Windows sont refusés', () => {
  const root = path.resolve('/srv/sarra');
  for (const url of ['/desktop/STATE~1.JSO', '/desktop/state~1.json', '/FREE-V~1/data/KEYS~1.JSO', '/desktop/TTS-HO~1.LOG', '/PROGRA~1/x']) {
    assert.equal(resolveStaticPath(root, url).ok, false, url);
  }
  for (const url of ['/vendor/three/build/three.module.js', '/avatar-core/index.js', '/desktop/shell.html']) {
    assert.equal(resolveStaticPath(root, url).ok, true, url);
  }
});

/* ------------------------------------------------------------------------ */
/* CSP                                                                        */
/* ------------------------------------------------------------------------ */

test('csp : aucune origine distante, ni objet, ni formulaire, ni base, ni eval', () => {
  const policy = buildCsp();
  assert.ok(!/https?:|\*/.test(policy), 'pas de schéma http(s) ni de joker');
  assert.ok(!policy.includes("'unsafe-eval'"), 'pas d\'eval JavaScript (seul wasm-unsafe-eval est permis)');
  for (const [name, values] of Object.entries(DIRECTIVES)) {
    assert.ok(!values.some((v) => /^https?:|^\*|^ws/.test(v)), `${name} : aucune origine distante`);
  }
  assert.deepEqual(DIRECTIVES['object-src'], ["'none'"]);
  assert.deepEqual(DIRECTIVES['base-uri'], ["'none'"]);
  assert.deepEqual(DIRECTIVES['form-action'], ["'none'"]);
  assert.deepEqual(DIRECTIVES['connect-src'].filter((v) => v.includes(':') && !v.endsWith(':')), []);
  assert.ok(DIRECTIVES['script-src'].includes("'self'"));
});

test('csp : application par défaut, mode observation et arrêt par variable d\'environnement', () => {
  assert.equal(cspHeader({}).name, 'Content-Security-Policy');
  assert.equal(cspHeader({ SARRA_CSP: 'report' }).name, 'Content-Security-Policy-Report-Only');
  assert.equal(cspHeader({ SARRA_CSP: 'OFF' }), null);
  assert.equal(cspHeader({ SARRA_CSP: 'n-importe-quoi' }).name, 'Content-Security-Policy', 'valeur inconnue = protection active');
  assert.equal(cspHeader({}).value, buildCsp());
});

/* ------------------------------------------------------------------------ */
/* Permissions                                                                */
/* ------------------------------------------------------------------------ */

test('permissions : micro seul, audio seul, origine locale seule', () => {
  const base = 'http://127.0.0.1:5000';
  const policy = createPermissionPolicy({ getBaseUrl: () => base });
  const ask = (permission, url, details) => {
    let answer;
    policy.request({ getURL: () => url }, permission, (ok) => { answer = ok; }, details);
    return answer;
  };
  assert.equal(ask('media', `${base}/page.html`, { mediaTypes: ['audio'] }), true);
  assert.equal(ask('media', `${base}/page.html`, {}), true);
  assert.equal(ask('media', `${base}/page.html`, { mediaTypes: ['audio', 'video'] }), false, 'pas de caméra');
  assert.equal(ask('geolocation', `${base}/`, {}), false);
  assert.equal(ask('notifications', `${base}/`, {}), false);
  assert.equal(ask('clipboard-read', `${base}/`, {}), false);
  assert.equal(ask('media', 'https://evil.example/', { mediaTypes: ['audio'] }), false);
  assert.equal(ask('media', 'http://127.0.0.1:5001/', { mediaTypes: ['audio'] }), false, 'autre port local');
  assert.equal(ask('media', 'http://127.0.0.1:5000.evil.example/', { mediaTypes: ['audio'] }), false);
  assert.equal(ask('media', '', {}), false);

  assert.equal(policy.check(null, 'media', `${base}/`, { mediaType: 'audio' }), true);
  assert.equal(policy.check(null, 'media', `${base}/`, { mediaType: 'video' }), false);
  assert.equal(policy.check(null, 'media', 'https://evil.example', {}), false);
  assert.equal(policy.check({ getURL: () => `${base}/x` }, 'media', '', {}), true, 'origine déduite de la page');
  assert.equal(policy.check(null, 'fullscreen', `${base}/`, {}), false);
  assert.equal(sameOrigin('not a url', base), false);
});

test('permissions : tant que le serveur n\'est pas démarré, rien n\'est accordé', () => {
  const policy = createPermissionPolicy({ getBaseUrl: () => '' });
  assert.equal(policy.check(null, 'media', 'http://127.0.0.1:5000/', {}), false);
});

/* ------------------------------------------------------------------------ */
/* Bibliothèques locales                                                      */
/* ------------------------------------------------------------------------ */

const VENDOR = path.join(ROOT, 'vendor');
const manifest = JSON.parse(read(path.join(VENDOR, 'MANIFEST.json')));

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

test('vendor : chaque fichier correspond à l\'empreinte du manifeste, et aucun fichier n\'est en trop', () => {
  const expected = Object.keys(manifest.sha256).sort();
  for (const rel of expected) {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(VENDOR, rel))).digest('hex');
    assert.equal(digest, manifest.sha256[rel], rel);
  }
  const present = listFiles(VENDOR).filter((f) => f !== 'MANIFEST.json' && f !== 'README.md').sort();
  assert.deepEqual(present, expected);
  for (const pkg of Object.values(manifest.packages)) {
    assert.match(pkg.tarballIntegrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.equal(pkg.license, 'MIT');
  }
});

test('vendor : chaque import relatif existe, chaque import nu est dans la carte d\'import', () => {
  const html = read(APP_HTML);
  const importMap = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  const files = listFiles(VENDOR).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 6);
  for (const rel of files) {
    const source = read(path.join(VENDOR, rel));
    for (const match of source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;}])import\s*['"]([^'"]+)['"]/gm)) {
      const spec = match[1] || match[2];
      if (spec.startsWith('.')) {
        const target = path.join(VENDOR, path.dirname(rel), spec);
        assert.ok(fs.existsSync(target), `${rel} importe ${spec} : fichier absent`);
      } else {
        assert.ok(
          Object.keys(importMap).some((key) => (key.endsWith('/') ? spec.startsWith(key) : spec === key)),
          `${rel} importe ${spec} : absent de la carte d'import`
        );
      }
    }
  }
});

test('page principale : plus aucun script ni module distant, carte d\'import 100 % locale', () => {
  const html = read(APP_HTML);
  assert.ok(!/cdn\.jsdelivr|unpkg\.com|cdnjs|esm\.sh|googleapis\.com\/ajax/.test(html), 'plus de CDN');
  assert.ok(!/<script[^>]+src=["']https?:/i.test(html));
  assert.ok(!/<link[^>]+href=["']https?:[^>]*stylesheet/i.test(html));
  const importMap = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  for (const [key, target] of Object.entries(importMap)) {
    assert.ok(target.startsWith('/vendor/'), `${key} -> ${target}`);
    const resolved = resolveStaticPath(ROOT, target);
    assert.equal(resolved.ok, true, `${target} doit être servi`);
    if (!key.endsWith('/')) assert.ok(fs.existsSync(resolved.filePath), `${target} existe`);
  }
  // Tout module importé par la page est couvert par la carte.
  const moduleBlock = html.slice(html.indexOf('<script type="module">'));
  for (const match of moduleBlock.matchAll(/from\s*['"]([^'"]+)['"]/g)) {
    const spec = match[1];
    if (spec.startsWith('.') || spec.startsWith('/')) continue;
    assert.ok(Object.keys(importMap).some((key) => (key.endsWith('/') ? spec.startsWith(key) : spec === key)), spec);
    const rewritten = Object.entries(importMap).map(([key, target]) => (key.endsWith('/') ? (spec.startsWith(key) ? target + spec.slice(key.length) : null) : (spec === key ? target : null))).find(Boolean);
    assert.ok(fs.existsSync(resolveStaticPath(ROOT, rewritten).filePath), `${spec} -> ${rewritten}`);
  }
});

/* ------------------------------------------------------------------------ */
/* Branchement dans main.js                                                   */
/* ------------------------------------------------------------------------ */

test('main.js : sandbox activé, CSP envoyée, permissions et navigation verrouillées', () => {
  const main = read(path.join(DESKTOP, 'main.js'));
  assert.ok(!/sandbox:\s*false/.test(main), 'plus de sandbox: false');
  assert.equal((main.match(/sandbox:\s*true/g) || []).length, 3, 'splash, avatar et réglages');
  assert.match(main, /\[csp\.name\]: csp\.value/);
  assert.match(main, /setPermissionRequestHandler\(permissions\.request\)/);
  assert.match(main, /setPermissionCheckHandler\(permissions\.check\)/);
  assert.match(main, /will-attach-webview/);
  assert.match(main, /will-navigate/);
  const pkg = JSON.parse(read(path.join(DESKTOP, 'package.json')));
  assert.equal(pkg.scripts['start:safe'], 'electron .');
  assert.match(pkg.scripts.start, /--no-sandbox/, 'le lancement habituel ne change pas');
});

test('preload : compatible avec un rendu isolé (seul `electron` est importé)', () => {
  const preload = read(path.join(DESKTOP, 'preload.js'));
  const requires = [...preload.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(requires)], ['electron']);
  assert.ok(!/\b(process\.|Buffer\b|__dirname|__filename)/.test(preload));
});
