"use strict";
/* Jeton local : protège /api/auto-key, la seule route qui rend la clé unifiée.
   - Le jeton vit dans le dossier de données du routeur (hors du dépôt), droits 0600.
   - L'application de bureau le lit sur le disque et le renvoie dans un en-tête ;
     une page web ne peut ni lire ce fichier ni envoyer cet en-tête sans preflight CORS
     (et /api/* n'envoie jamais d'en-tête CORS).
   - Un processus local qui lit déjà `.secret` peut lire le jeton : cette protection
     vise les pages web et les attaques par « DNS rebinding », pas les autres programmes
     de la même session. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TOKEN_FILE = ".local-token";
const TOKEN_RE = /^[a-f0-9]{64}$/;

function ensureLocalToken(dataDir) {
  const file = path.join(dataDir, TOKEN_FILE);
  const read = () => {
    try {
      const value = fs.readFileSync(file, "utf8").trim();
      return TOKEN_RE.test(value) ? value : "";
    } catch {
      return "";
    }
  };
  const existing = read();
  if (existing) return existing;

  fs.mkdirSync(dataDir, { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(file, token, { mode: 0o600, flag: "wx" });
    return token;
  } catch (err) {
    if (err && err.code === "EEXIST") {
      // Fichier vide ou invalide laissé par un arrêt brutal : on le remplace.
      const again = read();
      if (again) return again;
      fs.writeFileSync(file, token, { mode: 0o600 });
      return token;
    }
    throw err;
  }
}

function verifyLocalToken(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (!b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/* Contre le DNS rebinding : l'en-tête Host doit nommer le routeur lui-même. */
function isLocalHostHeader(hostHeader, port) {
  const host = String(hostHeader || "").trim().toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

module.exports = { TOKEN_FILE, ensureLocalToken, verifyLocalToken, isLocalHostHeader };
