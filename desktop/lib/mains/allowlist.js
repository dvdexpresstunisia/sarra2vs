'use strict';

/**
 * allowlist.js — liste blanche des applications que Sarra peut lancer (cahier V2.2, §6 : open_app, focus_window).
 *
 * Le fichier `apps.json` vit dans le dossier de données de l'application. Seul l'utilisateur le modifie, à la main :
 * aucun outil du broker n'y écrit, et le modèle ne choisit jamais un chemin, seulement un identifiant de la liste.
 *
 * Format :
 *   { "apps": [ { "id": "bloc-notes", "label": "Bloc-notes", "path": "%SystemRoot%\\System32\\notepad.exe",
 *                 "process": "Notepad", "windowTitle": "Bloc-notes" } ] }
 *
 * Règles de validation (une entrée qui les viole est ignorée et signalée, jamais corrigée) :
 *  - champs permis : id, label, path, process, windowTitle (pas d'arguments de ligne de commande) ;
 *  - chemin absolu de lecteur (C:\...), sans « .. », sans chemin réseau (\\serveur), se terminant par .exe ;
 *  - seules trois variables d'environnement sont développées : SystemRoot, ProgramFiles, ProgramFiles(x86).
 */

const fs = require('fs');
const path = require('path');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PROCESS_RE = /^[A-Za-z0-9._ -]{1,64}$/;
const ALLOWED_KEYS = new Set(['id', 'label', 'path', 'process', 'windowTitle']);
const ALLOWED_ENV = ['systemroot', 'programfiles', 'programfiles(x86)'];
const MAX_FILE_BYTES = 64 * 1024;
const MAX_APPS = 50;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const DEFAULT_APPS = Object.freeze([
  Object.freeze({ id: 'bloc-notes', label: 'Bloc-notes', path: '%SystemRoot%\\System32\\notepad.exe', process: 'Notepad', windowTitle: 'Bloc-notes' }),
  Object.freeze({ id: 'calculatrice', label: 'Calculatrice', path: '%SystemRoot%\\System32\\calc.exe', process: 'CalculatorApp', windowTitle: 'Calculatrice' })
]);

/** Minuscules, sans accents, tout ce qui n'est pas lettre ou chiffre devient un tiret. */
function normalizeName(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function expandEnv(rawPath, env) {
  let failed = null;
  const expanded = rawPath.replace(/%([^%]+)%/g, (_m, name) => {
    const key = String(name).toLowerCase();
    if (!ALLOWED_ENV.includes(key)) { failed = `variable non autorisée : %${name}%`; return ''; }
    const found = Object.keys(env || {}).find((k) => k.toLowerCase() === key);
    if (!found || !env[found]) { failed = `variable absente : %${name}%`; return ''; }
    return String(env[found]);
  });
  return failed ? { error: failed } : { value: expanded };
}

/** @returns {{ok:true, entry:object}|{ok:false, error:string}} */
function validateEntry(raw, { env = process.env } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: "entrée qui n'est pas un objet" };
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) return { ok: false, error: `champ non permis : ${key}` };
  }
  const { id, label, path: rawPath } = raw;
  if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, error: `identifiant invalide : ${String(id).slice(0, 40)}` };
  if (typeof label !== 'string' || !label.trim() || label.length > 60 || CONTROL_RE.test(label)) return { ok: false, error: `${id} : libellé invalide` };
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 260 || CONTROL_RE.test(rawPath)) return { ok: false, error: `${id} : chemin invalide` };

  const expanded = expandEnv(rawPath, env);
  if (expanded.error) return { ok: false, error: `${id} : ${expanded.error}` };
  const exe = expanded.value.replace(/\//g, '\\');
  if (!/^[A-Za-z]:\\/.test(exe)) return { ok: false, error: `${id} : le chemin doit être absolu (lecteur:\\...)` };
  if (/[<>"|?*]/.test(exe)) return { ok: false, error: `${id} : caractère interdit dans le chemin` };
  if (exe.split('\\').some((part) => part === '..' || part === '.')) return { ok: false, error: `${id} : « .. » interdit dans le chemin` };
  if (!/\.exe$/i.test(exe)) return { ok: false, error: `${id} : seuls les fichiers .exe sont permis` };

  const base = exe.slice(exe.lastIndexOf('\\') + 1).replace(/\.exe$/i, '');
  const processName = raw.process == null ? base : raw.process;
  if (typeof processName !== 'string' || !PROCESS_RE.test(processName)) return { ok: false, error: `${id} : nom de processus invalide` };
  let windowTitle = '';
  if (raw.windowTitle != null) {
    if (typeof raw.windowTitle !== 'string' || raw.windowTitle.length > 80 || CONTROL_RE.test(raw.windowTitle)) {
      return { ok: false, error: `${id} : titre de fenêtre invalide` };
    }
    windowTitle = raw.windowTitle;
  }
  return { ok: true, entry: { id, label: label.trim(), path: exe, process: processName, windowTitle } };
}

/**
 * @param {{file?:string|null, env?:object, fsImpl?:object, logger?:object}} opts
 */
function createAppAllowlist({ file = null, env = process.env, fsImpl = fs, logger = console } = {}) {
  let cache = { apps: [], errors: [] };

  function parse(text) {
    let data;
    try { data = JSON.parse(text); } catch (_) { return { apps: [], errors: ['apps.json : JSON invalide'] }; }
    const list = data && Array.isArray(data.apps) ? data.apps : null;
    if (!list) return { apps: [], errors: ['apps.json : la propriété « apps » doit être une liste'] };
    const apps = [];
    const errors = [];
    const seen = new Set();
    for (const raw of list.slice(0, MAX_APPS)) {
      const res = validateEntry(raw, { env });
      if (!res.ok) { errors.push(res.error); continue; }
      if (seen.has(res.entry.id)) { errors.push(`${res.entry.id} : identifiant en double`); continue; }
      seen.add(res.entry.id);
      apps.push(Object.freeze(res.entry));
    }
    if (list.length > MAX_APPS) errors.push(`apps.json : ${list.length - MAX_APPS} entrée(s) au-delà de ${MAX_APPS} ignorée(s)`);
    return { apps, errors };
  }

  /** Relit le fichier à chaque appel : l'utilisateur peut le modifier sans relancer Sarra. */
  function load() {
    if (!file) { cache = parse(JSON.stringify({ apps: DEFAULT_APPS })); return cache; }
    try {
      const stat = fsImpl.statSync(file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        cache = { apps: [], errors: ['apps.json : fichier absent, trop gros ou illisible'] };
        return cache;
      }
      cache = parse(fsImpl.readFileSync(file, 'utf8'));
    } catch (_) {
      cache = { apps: [], errors: ['apps.json : fichier absent ou illisible'] };
    }
    return cache;
  }

  /** Crée le fichier avec Bloc-notes et Calculatrice s'il n'existe pas. Ne remplace jamais un fichier existant. */
  function ensureDefault() {
    if (!file) return false;
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      fsImpl.writeFileSync(file, `${JSON.stringify({ apps: DEFAULT_APPS }, null, 2)}\n`, { flag: 'wx' });
      return true;
    } catch (error) {
      if (error && error.code !== 'EEXIST') logger.warn(`[mains] apps.json non créé : ${error.message}`);
      return false;
    }
  }

  const list = () => load().apps;
  const errors = () => load().errors;

  /** Retrouve une entrée par identifiant ou par libellé (accents et casse ignorés). Jamais par chemin. */
  function resolve(name) {
    // Un nom n'est jamais un chemin ni une commande : ces caractères n'ont rien à faire dans un identifiant ou un libellé.
    if (typeof name !== 'string' || /[\\/:*?"<>|&;$`()%=]|\.\./.test(name)) return null;
    const wanted = normalizeName(name);
    if (!wanted) return null;
    const apps = list();
    return apps.find((a) => a.id === wanted) || apps.find((a) => normalizeName(a.label) === wanted) || null;
  }

  return { list, errors, resolve, ensureDefault, file };
}

module.exports = { createAppAllowlist, validateEntry, normalizeName, DEFAULT_APPS, ID_RE };
