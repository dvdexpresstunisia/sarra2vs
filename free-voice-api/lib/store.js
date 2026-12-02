"use strict";
/* Stockage local : catalogue, clés API chiffrées (AES-256-GCM), usage mensuel. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const os = require("os");

const REPO_DATA_DIR = path.join(__dirname, "..", "data");
const PERSISTENT_DATA_DIR = process.env.FVA_DATA_DIR
  || (process.platform === "win32" && process.env.APPDATA
    ? path.join(process.env.APPDATA, "Sarra-Free-Voice-API")
    : path.join(os.homedir(), ".sarra-free-voice-api"));
const DATA_DIR = PERSISTENT_DATA_DIR;
const KEYS_FILE = path.join(DATA_DIR, "keys.json");
const APPKEYS_FILE = path.join(DATA_DIR, "appkeys.json");
const USAGE_FILE = path.join(DATA_DIR, "usage.json");
const SECRET_FILE = path.join(DATA_DIR, ".secret");
const PROVIDERS_FILE = path.join(REPO_DATA_DIR, "providers.json");

function migrateLegacyDataOnce() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const name of [".secret", "keys.json", "appkeys.json", "usage.json"]) {
    const src = path.join(REPO_DATA_DIR, name);
    const dst = path.join(DATA_DIR, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      try { fs.copyFileSync(src, dst); } catch { /* noop */ }
    }
  }
}
migrateLegacyDataOnce();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function saveJSON(file, obj) {
  ensureDataDir();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/* ---------- Secret local (généré au premier lancement) ---------- */
function getSecret() {
  ensureDataDir();
  if (!fs.existsSync(SECRET_FILE)) {
    const secret = crypto.randomBytes(32);
    fs.writeFileSync(SECRET_FILE, secret.toString("hex"), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(SECRET_FILE, "utf8").trim(), "hex");
}

/* ---------- Chiffrement des clés API (AES-256-GCM) ---------- */
function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getSecret(), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

function decrypt(record) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getSecret(),
    Buffer.from(record.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(record.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(record.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/* ---------- Clés API ---------- */
function getKeys() {
  return loadJSON(KEYS_FILE, {});
}

function setKey(providerId, apiKey) {
  const keys = getKeys();
  keys[providerId] = encrypt(apiKey);
  saveJSON(KEYS_FILE, keys);
}

function deleteKey(providerId) {
  const keys = getKeys();
  delete keys[providerId];
  saveJSON(KEYS_FILE, keys);
}

function revealKey(providerId) {
  const keys = getKeys();
  if (!keys[providerId]) return null;
  try {
    return decrypt(keys[providerId]);
  } catch {
    return null;
  }
}

function maskKey(key) {
  if (!key) return null;
  if (key.length <= 8) return "••••" + key.slice(-2);
  return key.slice(0, 4) + "…" + "•".repeat(6) + key.slice(-4);
}

function keysStatus() {
  const keys = getKeys();
  const out = {};
  for (const [id, rec] of Object.entries(keys)) {
    const plain = (() => { try { return decrypt(rec); } catch { return null; } })();
    out[id] = { configured: !!plain, masked: maskKey(plain) };
  }
  return out;
}

/* ---------- Usage mensuel ---------- */
function monthKey(d = new Date()) {
  return d.toISOString().slice(0, 7); // ex. "2026-11"
}

function getUsage(month = monthKey()) {
  const all = loadJSON(USAGE_FILE, {});
  return all[month] || {};
}

function recordUsage(providerId, { characters = 0, requests = 1 } = {}) {
  const all = loadJSON(USAGE_FILE, {});
  const month = monthKey();
  if (!all[month]) all[month] = {};
  const row = all[month][providerId] || { characters: 0, requests: 0 };
  row.characters += characters;
  row.requests += requests;
  all[month][providerId] = row;
  // Garde 6 mois d'historique maximum
  const months = Object.keys(all).sort();
  while (months.length > 6) delete all[months.shift()];
  saveJSON(USAGE_FILE, all);
  return row;
}

function resetUsage(providerId, month = monthKey()) {
  const all = loadJSON(USAGE_FILE, {});
  if (!all[month]) return;
  if (providerId) delete all[month][providerId];
  else all[month] = {};
  saveJSON(USAGE_FILE, all);
}

/* ---------- Catalogue ---------- */
function getCatalog() {
  return loadJSON(PROVIDERS_FILE, { meta: {}, providers: [] });
}

/* ---------- Clés API unifiées (pour vos applications) ----------
   Une clé unifiée (fva_live_…) authentifie votre application sur /v1
   et donne accès aux IA vocales qui lui sont attachées. */

function genAppKey() {
  return "fva_live_" + crypto.randomBytes(24).toString("hex");
}

function publicAppKey(rec) {
  return {
    id: rec.id,
    name: rec.name,
    masked: rec.masked,
    providers: rec.providers,
    createdAt: rec.createdAt,
    lastUsedAt: rec.lastUsedAt,
    requests: rec.requests || 0,
  };
}

function listAppKeys() {
  return loadJSON(APPKEYS_FILE, []).map(publicAppKey);
}

function createAppKey({ name, providers } = {}) {
  const key = genAppKey();
  const all = loadJSON(APPKEYS_FILE, []);
  const record = {
    id: "appkey_" + crypto.randomBytes(4).toString("hex"),
    name: (name || "Mon application").slice(0, 60),
    encrypted: encrypt(key),
    masked: maskKey(key),
    providers: Array.isArray(providers) && providers.length ? providers : "all",
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    requests: 0,
  };
  all.push(record);
  saveJSON(APPKEYS_FILE, all);
  return { record: publicAppKey(record), key }; // clé complète : renvoyée une seule fois
}

function findAppKey(id) {
  return loadJSON(APPKEYS_FILE, []).find((k) => k.id === id) || null;
}

function revealAppKey(id) {
  const rec = findAppKey(id);
  if (!rec) return null;
  try { return decrypt(rec.encrypted); } catch { return null; }
}

function deleteAppKey(id) {
  const all = loadJSON(APPKEYS_FILE, []);
  const next = all.filter((k) => k.id !== id);
  saveJSON(APPKEYS_FILE, next);
  return next.length < all.length;
}

function verifyAppKey(token) {
  if (!token) return null;
  const all = loadJSON(APPKEYS_FILE, []);
  const tokenHash = crypto.createHash("sha256").update(String(token)).digest();
  for (const rec of all) {
    let plain;
    try { plain = decrypt(rec.encrypted); } catch { continue; }
    const recHash = crypto.createHash("sha256").update(plain).digest();
    if (crypto.timingSafeEqual(recHash, tokenHash)) {
      rec.lastUsedAt = new Date().toISOString();
      rec.requests = (rec.requests || 0) + 1;
      saveJSON(APPKEYS_FILE, all);
      return rec;
    }
  }
  return null;
}

function ensureDefaultAppKey() {
  const all = loadJSON(APPKEYS_FILE, []);
  for (const rec of all) {
    try {
      const plain = decrypt(rec.encrypted);
      if (plain) return { record: publicAppKey(rec), key: plain };
    } catch { /* clé illisible, on continue */ }
  }
  return createAppKey("Sarra Desktop (Auto)", "all");
}

module.exports = {
  DATA_DIR,
  monthKey,
  getCatalog,
  getKeys,
  setKey,
  deleteKey,
  revealKey,
  maskKey,
  keysStatus,
  getUsage,
  recordUsage,
  resetUsage,
  listAppKeys,
  createAppKey,
  ensureDefaultAppKey,
  findAppKey,
  revealAppKey,
  deleteAppKey,
  verifyAppKey,
};
