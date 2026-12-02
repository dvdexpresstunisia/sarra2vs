#!/usr/bin/env node
"use strict";
/* ============================================================
   Free-IA-vocales-Apis — routeur d'API vocales gratuites
   Inspiré de freellmapi : un endpoint /v1 unique, des clés
   chiffrées, du routage intelligent avec failover, et un
   tableau de bord de suivi des quotas gratuits.
   Zéro dépendance — Node.js >= 18.
   ============================================================ */
const http = require("http");
const fs = require("fs");
const path = require("path");
const url = require("url");

const store = require("./lib/store");
const { forwardTts } = require("./lib/forward");
const { generateDemoWav } = require("./lib/demo");
const { ensureLocalToken, verifyLocalToken, isLocalHostHeader } = require("./lib/local-token");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1"; // local uniquement par défaut (HOST=0.0.0.0 pour exposer)
const PUBLIC_DIR = path.join(__dirname, "public");
const CHARS_PER_MINUTE = 1000;
/* Jeton local (dossier de données du routeur, droits 0600) : exigé par /api/auto-key. */
const LOCAL_TOKEN = ensureLocalToken(store.DATA_DIR);

/* ---- Mémoire courte des modèles Gemini : évite de retenter un modèle saturé ---- */
const modelCooldownUntil = new Map();
let lastGoodChatModel = null;
const CHAT_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.5-flash",
];

function modelReady(id) {
  const until = modelCooldownUntil.get(id) || 0;
  return Date.now() >= until;
}

function coolDownModel(id, ms) {
  modelCooldownUntil.set(id, Date.now() + ms);
}

/* ---------------- Utilitaires HTTP ---------------- */
function json(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, xi-api-key",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > limit) { reject(new Error("Corps trop volumineux")); req.destroy(); }
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new Error("JSON invalide")); }
    });
    req.on("error", reject);
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serveStatic(res, pathname) {
  let file = path.normalize(path.join(PUBLIC_DIR, pathname === "/" ? "index.html" : pathname));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "Accès refusé" });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(PUBLIC_DIR, "index.html");
    if (!fs.existsSync(file)) return json(res, 404, { error: "Introuvable" });
  }
  const ext = path.extname(file);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

/* ---------------- Vues catalogue ---------------- */
function quotaState(provider) {
  // monthly → caractères/mois ; one-time → caractères uniques ; free → illimité
  const o = provider.offer;
  if (o.type === "free") return { kind: "unlimited", freeCharacters: -1 };
  if (o.type === "monthly") return { kind: "monthly", freeCharacters: o.estCharactersPerMonth || 0 };
  return { kind: "one-time", freeCharacters: o.oneTimeCharacters || 0 };
}

function listView(p, usageRow, keyStatus) {
  const quota = quotaState(p);
  const used = usageRow ? usageRow.characters : 0;
  return {
    id: p.id,
    name: p.name,
    tagline: p.tagline,
    category: p.category,
    offerType: p.offer.type,
    offerLabel: p.offer.label,
    quantity: p.offer.quantity,
    estMinutesPerMonth: p.offer.estMinutesPerMonth,
    cardRequired: p.cardRequired,
    commercialUse: p.commercialUse,
    models: p.models,
    score: p.score,
    verifiedAt: p.verifiedAt,
    keyUrl: p.links.key,
    routable: !!p.api.routable,
    keyConfigured: !!(keyStatus && keyStatus.configured),
    quota: { ...quota, usedCharacters: used, remainingCharacters: quota.freeCharacters < 0 ? -1 : Math.max(0, quota.freeCharacters - used) },
  };
}

/* ---- Mémoire courte des fournisseurs TTS : évite de retenter un fournisseur saturé ---- */
const ttsCooldownUntil = new Map();

function ttsProviderReady(id) {
  return Date.now() >= (ttsCooldownUntil.get(id) || 0);
}

function buildChain(providers, usage, keysStatus, allowedIds = null) {
  /* Chaîne de routage : fournisseurs routables, avec clé, quota restant,
     triés par priorité (free tiers mensuels d'abord, puis crédits uniques).
     allowedIds : restreint la chaîne aux IA vocales attachées à la clé unifiée. */
  const full = providers
    .filter((p) => p.api.routable && (!allowedIds || allowedIds.includes(p.id)))
    .map((p) => {
      const used = (usage[p.id] || {}).characters || 0;
      const quota = quotaState(p);
      const remaining = quota.freeCharacters < 0 ? Infinity : Math.max(0, quota.freeCharacters - used);
      return { provider: p, used, quota, remaining, hasKey: !!(keysStatus[p.id] || {}).configured };
    })
    .filter((c) => c.hasKey && c.remaining > 0)
    .sort((a, b) => a.provider.priority - b.provider.priority);

  // On saute les fournisseurs en quarantaine (429/503 récents), sauf s'ils sont tous indisponibles.
  const ready = full.filter((c) => ttsProviderReady(c.provider.id));
  return ready.length ? ready : full;
}

/* ---------------- Clés API unifiées ---------------- */
function allowedIdsFor(appKeyRecord) {
  if (!appKeyRecord || appKeyRecord.providers === "all") return null;
  return appKeyRecord.providers;
}

function keyInfoOf(rec) {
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

function attachedProvidersView(appKeyRecord) {
  const catalog = store.getCatalog();
  const usage = store.getUsage();
  const keysStatus = store.keysStatus();
  const allowed = allowedIdsFor(appKeyRecord);
  const attached = catalog.providers
    .filter((p) => p.api.routable && (!allowed || allowed.includes(p.id)))
    .map((p) => {
      const used = (usage[p.id] || {}).characters || 0;
      const quota = quotaState(p);
      return {
        id: p.id,
        name: p.name,
        models: p.models,
        freeTier: p.offer.quantity,
        keyConfigured: !!(keysStatus[p.id] || {}).configured,
        remainingCharacters: quota.freeCharacters < 0 ? -1 : Math.max(0, quota.freeCharacters - used),
      };
    });
  return {
    key: keyInfoOf(appKeyRecord),
    attachedCount: attached.length,
    attached,
  };
}

function overview(catalog) {
  const providers = catalog.providers;
  const monthly = providers.filter((p) => p.offer.type === "monthly");
  const oneTime = providers.filter((p) => p.offer.type === "one-time");
  const openSource = providers.filter((p) => p.offer.type === "free");
  const freeMinutes = monthly.reduce((s, p) => s + (p.offer.estMinutesPerMonth || 0), 0);
  const modelCount = providers.reduce((s, p) => s + p.models.length + p.sttModels.length, 0);
  return {
    product: catalog.meta.product,
    tagline: catalog.meta.tagline,
    verifiedAt: catalog.meta.verifiedAt,
    stats: {
      providers: providers.length,
      monthlyOffers: monthly.length,
      oneTimeOffers: oneTime.length,
      openSourceOffers: openSource.length,
      noCard: providers.filter((p) => !p.cardRequired).length,
      commercialYes: providers.filter((p) => p.commercialUse === "yes").length,
      modelFamilies: modelCount,
      freeMinutesPerMonth: freeMinutes,
      routableProviders: providers.filter((p) => p.api.routable).length,
    },
  };
}

/* ---------------- Routeur /v1/audio/speech ---------------- */
async function routeSpeech(res, body, query, allowedIds = null) {
  const text = String(body.input || body.text || "").trim();
  if (!text) return json(res, 400, { error: { message: "Champ « input » requis." } });

  const catalog = store.getCatalog();
  const providers = catalog.providers;
  const usage = store.getUsage();
  const keysStatus = store.keysStatus();
  const chain = buildChain(providers, usage, keysStatus, allowedIds);
  const demoAllowed = query.demo !== "0";
  const chainInfo = chain.map((c) => ({
    provider: c.provider.id,
    model: body.model || c.provider.models[0],
    remainingCharacters: c.remaining === Infinity ? "illimité" : c.remaining,
  }));

  /* Aucun fournisseur disponible : mode démonstration (ou 402) */
  if (chain.length === 0) {
    if (!demoAllowed) {
      return json(res, 402, {
        error: {
          message: "Aucun fournisseur avec clé API et quota restant. Ajoutez une clé dans l'onglet « Clés API » ou activez le mode démonstration (?demo=1).",
          chain: chainInfo,
        },
      });
    }
    const wav = generateDemoWav(text);
    res.writeHead(200, {
      "Content-Type": "audio/wav",
      "Content-Length": wav.length,
      "X-Router-Mode": "demo",
      "X-Provider-Used": "demo",
      "X-Routing-Chain": chainInfo.map((c) => c.provider).join(",") || "aucun",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(wav);
  }

  /* Tentative en cascade (failover) */
  const attempts = [];
  const wanted = body.provider ? chain.filter((c) => c.provider.id === body.provider) : chain;
  for (const candidate of (wanted.length ? wanted : chain)) {
    const p = candidate.provider;
    const result = await forwardTts(p, {
      key: store.revealKey(p.id),
      text,
      voice: body.voice,
      model: body.model,
    });
    attempts.push({ provider: p.id, ok: result.ok, status: result.status, error: result.error });
    if (!result.ok && (result.status === 429 || result.status === 503)) {
      // Quota épuisé / service saturé : on l'écarte quelque temps pour les prochaines requêtes.
      ttsCooldownUntil.set(p.id, Date.now() + (result.status === 429 ? 120000 : 60000));
    }
    if (result.ok) {
      const chars = text.length;
      store.recordUsage(p.id, { characters: chars, requests: 1 });
      const after = candidate.remaining === Infinity ? "illimité" : Math.max(0, candidate.remaining - chars);
      res.writeHead(200, {
        "Content-Type": result.contentType || "audio/mpeg",
        "Content-Length": result.buffer.length,
        "X-Router-Mode": "live",
        "X-Provider-Used": p.id,
        "X-Model-Used": body.model || p.models[0],
        "X-Characters-Billed": String(chars),
        "X-Quota-Remaining": String(after),
        "X-Failover-Count": String(attempts.length - 1),
        "Access-Control-Allow-Origin": "*",
      });
      return res.end(result.buffer);
    }
  }

  /* Failover épuisé : repli en mode démonstration, ou erreur explicite */
  if (!demoAllowed) {
    return json(res, 502, {
      error: {
        message: "Tous les fournisseurs ont échoué (failover épuisé).",
        attempts,
        chain: chainInfo,
      },
    });
  }
  const wav = generateDemoWav(text);
  const errorSummary = attempts.map((a) => `${a.provider} (${a.status || "err"}): ${String(a.error || "").replace(/[\r\n]+/g, " ").slice(0, 160)}`).join(" | ");
  res.writeHead(200, {
    "Content-Type": "audio/wav",
    "Content-Length": wav.length,
    "X-Router-Mode": "demo-fallback",
    "X-Provider-Used": "demo",
    "X-Failed-Attempts": attempts.map((a) => `${a.provider}:${a.status || "err"}`).join(","),
    "X-Failover-Errors": encodeURIComponent(errorSummary.slice(0, 900)),
    "Access-Control-Expose-Headers": "*",
    "Access-Control-Allow-Origin": "*",
  });
  return res.end(wav);
}

/* ---------------- Serveur ---------------- */
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);
  const query = parsed.query;
  const method = req.method;

  /* Les routes /api (tableau de bord local) ne doivent pas être lisibles par
     un site web tiers : sans en-tête CORS, le navigateur bloque la réponse.
     Cela empêche le vol de la clé unifiée via http://127.0.0.1:3000/api/auto-key. */
  if (pathname.startsWith("/api/")) {
    const originalWriteHead = res.writeHead.bind(res);
    res.writeHead = (status, headers) => {
      if (headers && typeof headers === "object" && !Array.isArray(headers)) {
        const copy = { ...headers };
        delete copy["Access-Control-Allow-Origin"];
        return originalWriteHead(status, copy);
      }
      return originalWriteHead(status, headers);
    };
  }

  if (method === "OPTIONS") {
    const corsHeaders = {
      "Access-Control-Allow-Headers": "Content-Type, Authorization, xi-api-key",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    };
    if (!pathname.startsWith("/api/")) corsHeaders["Access-Control-Allow-Origin"] = "*";
    res.writeHead(204, corsHeaders);
    return res.end();
  }

  /* ---- Authentification des routes /v1 par clé API unifiée ---- */
  let appKeyRecord = null;
  if (pathname.startsWith("/v1/")) {
    const authHeader = req.headers["authorization"] || "";
    const token = (authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : (req.headers["x-api-key"] || query.key || "")
    ).toString().trim();
    appKeyRecord = store.verifyAppKey(token);
    if (!appKeyRecord) {
      return json(res, 401, {
        error: {
          message: "Clé API unifiée requise (Authorization: Bearer fva_live_…). Créez-en une dans l'onglet « 🔐 Clé unifiée » du tableau de bord, puis transmettez-la depuis votre application.",
        },
      });
    }
  }

  try {
    /* ---- API applicative ---- */
    if (pathname === "/api/health") return json(res, 200, { ok: true, uptime: process.uptime(), dataDir: store.DATA_DIR });

    if (pathname === "/api/auto-key" && method === "GET") {
      /* Rend la clé unifiée : jeton local obligatoire, Host = le routeur lui-même (anti DNS rebinding),
         aucun en-tête Origin (une page web en envoie un). */
      const provided = req.headers["x-sarra-local-token"];
      if (!isLocalHostHeader(req.headers.host, PORT) || req.headers.origin || !verifyLocalToken(provided, LOCAL_TOKEN)) {
        return json(res, 401, { ok: false, error: "Jeton local requis pour /api/auto-key." });
      }
      const { record, key } = store.ensureDefaultAppKey();
      const catalog = store.getCatalog();
      const ks = store.keysStatus();
      const activeProviders = (catalog.providers || []).filter((p) => ks[p.id]?.configured);
      const models = activeProviders.flatMap((p) => (p.models || []).map((m) => (typeof m === "string" ? m : m.id || m.name)).filter(Boolean));
      return json(res, 200, {
        ok: true,
        key,
        record,
        baseUrl: `http://127.0.0.1:${PORT}`,
        providers: activeProviders.map((p) => ({ id: p.id, name: p.name })),
        models: [...new Set(models)],
      });
    }

    if (pathname === "/api/overview" && method === "GET") {
      return json(res, 200, overview(store.getCatalog()));
    }

    if (pathname === "/api/providers" && method === "GET") {
      const catalog = store.getCatalog();
      const usage = store.getUsage();
      const keysStatus = store.keysStatus();
      let list = catalog.providers.slice();

      const q = (query.q || "").toLowerCase().trim();
      if (q) {
        list = list.filter((p) =>
          [p.name, p.tagline, p.models.join(" "), p.sttModels.join(" ")]
            .join(" ").toLowerCase().includes(q)
        );
      }
      if (query.offer && query.offer !== "all") list = list.filter((p) => p.offer.type === query.offer);
      if (query.category && query.category !== "all") list = list.filter((p) => p.category === query.category);
      if (query.card === "no") list = list.filter((p) => !p.cardRequired);
      if (query.commercial === "yes") list = list.filter((p) => p.commercialUse === "yes");
      if (query.routable === "1") list = list.filter((p) => p.api.routable);

      const sort = query.sort || "score";
      list.sort((a, b) => {
        if (sort === "minutes") return (b.offer.estMinutesPerMonth || 0) - (a.offer.estMinutesPerMonth || 0);
        if (sort === "name") return a.name.localeCompare(b.name);
        return b.score - a.score;
      });

      return json(res, 200, {
        count: list.length,
        providers: list.map((p) => listView(p, usage[p.id], keysStatus[p.id])),
      });
    }

    const provMatch = pathname.match(/^\/api\/providers\/([\w-]+)$/);
    if (provMatch && method === "GET") {
      const catalog = store.getCatalog();
      const p = catalog.providers.find((x) => x.id === provMatch[1]);
      if (!p) return json(res, 404, { error: "Fournisseur introuvable" });
      const usage = store.getUsage();
      const keysStatus = store.keysStatus();
      return json(res, 200, {
        ...listView(p, usage[p.id], keysStatus[p.id]),
        full: p,
      });
    }

    /* ---- Clés API ---- */
    if (pathname === "/api/keys" && method === "GET") {
      return json(res, 200, store.keysStatus());
    }
    if (pathname === "/api/keys" && method === "POST") {
      const body = await readBody(req);
      if (!body.id || !body.key) return json(res, 400, { error: "Champs « id » et « key » requis." });
      store.setKey(body.id, String(body.key).trim());
      return json(res, 201, { ok: true, ...store.keysStatus()[body.id] });
    }
    const keyMatch = pathname.match(/^\/api\/keys\/([\w-]+)$/);
    if (keyMatch && method === "DELETE") {
      store.deleteKey(keyMatch[1]);
      return json(res, 200, { ok: true });
    }

    /* ---- Clés API unifiées (pour vos applications) ---- */
    if (pathname === "/api/appkeys" && method === "GET") {
      return json(res, 200, { keys: store.listAppKeys() });
    }
    if (pathname === "/api/appkeys" && method === "POST") {
      const body = await readBody(req);
      const created = store.createAppKey({ name: body.name, providers: body.providers });
      return json(res, 201, created); // « key » (complète) n'est renvoyée qu'ici
    }
    const revealMatch = pathname.match(/^\/api\/appkeys\/([\w-]+)\/reveal$/);
    if (revealMatch && method === "GET") {
      const full = store.revealAppKey(revealMatch[1]);
      if (!full) return json(res, 404, { error: "Clé unifiée introuvable" });
      return json(res, 200, { id: revealMatch[1], key: full });
    }
    const attachedMatch = pathname.match(/^\/api\/appkeys\/([\w-]+)\/attached$/);
    if (attachedMatch && method === "GET") {
      const rec = store.findAppKey(attachedMatch[1]);
      if (!rec) return json(res, 404, { error: "Clé unifiée introuvable" });
      return json(res, 200, attachedProvidersView(rec));
    }
    const appKeyDel = pathname.match(/^\/api\/appkeys\/([\w-]+)$/);
    if (appKeyDel && method === "DELETE") {
      return json(res, 200, { ok: store.deleteAppKey(appKeyDel[1]) });
    }

    /* ---- Usage ---- */
    if (pathname === "/api/usage" && method === "GET") {
      const catalog = store.getCatalog();
      const usage = store.getUsage();
      const rows = catalog.providers.map((p) => {
        const quota = quotaState(p);
        const row = usage[p.id] || { characters: 0, requests: 0 };
        return {
          id: p.id,
          name: p.name,
          offerType: p.offer.type,
          quantity: p.offer.quantity,
          freeCharacters: quota.freeCharacters,
          usedCharacters: row.characters,
          requests: row.requests,
          usedMinutes: Math.round((row.characters / CHARS_PER_MINUTE) * 10) / 10,
          remainingCharacters: quota.freeCharacters < 0 ? -1 : Math.max(0, quota.freeCharacters - row.characters),
          pct: quota.freeCharacters > 0 ? Math.min(100, Math.round((row.characters / quota.freeCharacters) * 100)) : (quota.freeCharacters < 0 ? 0 : 100),
        };
      });
      return json(res, 200, { month: store.monthKey(), rows });
    }
    if (pathname === "/api/usage/reset" && method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      store.resetUsage(body.id || null);
      return json(res, 200, { ok: true });
    }

    /* ---- Endpoint unifié OpenAI-compatible (clé unifiée requise) ---- */
    if (pathname === "/v1/models" && method === "GET") {
      const catalog = store.getCatalog();
      const allowed = allowedIdsFor(appKeyRecord);
      const data = [];
      for (const p of catalog.providers) {
        if (allowed && !allowed.includes(p.id)) continue;
        for (const m of p.models) {
          data.push({ id: `${p.id}/${m}`, object: "model", owned_by: p.id, provider: p.name, free_tier: p.offer.quantity });
        }
      }
      return json(res, 200, { object: "list", data });
    }

    if (pathname === "/v1/providers" && method === "GET") {
      /* Liste toutes les IA vocales configurées et attachées à la clé unifiée */
      return json(res, 200, attachedProvidersView(appKeyRecord));
    }

    if (pathname === "/v1/audio/speech" && method === "POST") {
      const body = await readBody(req);
      return routeSpeech(res, body, query, allowedIdsFor(appKeyRecord));
    }

    if (pathname === "/v1/audio/transcriptions" && method === "POST") {
      const body = await readBody(req);
      const audioBase64 = String(body?.audioBase64 || "").trim();
      const mimeType = String(body?.mimeType || "audio/webm").split(";")[0].trim() || "audio/webm";
      if (!audioBase64) return json(res, 400, { error: { message: "Champ « audioBase64 » requis." } });
      const aiStudioKey = store.revealKey("google-ai-studio");
      if (!aiStudioKey) {
        return json(res, 402, { error: { message: "Clé Google AI Studio requise dans Free-Voice-API pour la transcription micro." } });
      }
      try {
        /* Modèles STT réellement disponibles sur AI Studio (les anciens 2.0/2.5-flash
           renvoient désormais 404). Le premier est dédié à la transcription : il ne
           « hallucine » pas de texte sur du silence. Les suivants servent de secours. */
        const sttModels = ["gemini-3.5-transcribe", "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.1-flash-lite-preview"];
        const sttPrompt = "Transcris exactement les paroles prononcées dans cet audio, dans leur langue d'origine (en français si la personne parle français). Renvoie uniquement le texte parlé, sans guillemets ni commentaire. Si aucun texte n'est prononcé, renvoie une chaîne vide.";
        const deadline = Date.now() + 18000; // le client Electron coupe à 22 s
        let text = "", usedModel = null, lastError = "", finishReason = null, blockReason = null;

        for (const m of sttModels) {
          if (Date.now() > deadline) { lastError = lastError || "Délai de transcription dépassé."; break; }
          for (let attempt = 0; attempt < 2; attempt++) {
            const remaining = deadline - Date.now();
            if (remaining < 1200) { lastError = lastError || "Délai de transcription dépassé."; break; }
            let gRes, gData = {};
            try {
              gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
                method: "POST",
                headers: { "x-goog-api-key": aiStudioKey, "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{
                    role: "user",
                    parts: [
                      { text: sttPrompt },
                      { inlineData: { mimeType, data: audioBase64 } },
                    ],
                  }],
                  generationConfig: { temperature: 0.0 },
                }),
                signal: AbortSignal.timeout(Math.max(1500, Math.min(9000, remaining))),
              });
              gData = await gRes.json().catch(() => ({}));
            } catch (err) {
              lastError = `${m}: ${err && err.message ? err.message : String(err)}`;
              break; // réseau / délai : on passe au modèle suivant
            }

            if (gRes.ok) {
              const cand = gData?.candidates?.[0] || {};
              text = (cand?.content?.parts || []).map((pt) => pt.text || "").join("").trim();
              usedModel = m;
              finishReason = cand.finishReason || null;
              blockReason = gData?.promptFeedback?.blockReason || null;
              break; // réponse valide (même vide) : on s'arrête, pas de risque d'hallucination
            }

            const msg = gData?.error?.message || `HTTP ${gRes.status}`;
            lastError = `${m}: ${msg}`;
            const retryable = gRes.status === 503 || gRes.status === 429 || gRes.status === 500;
            if (retryable && attempt === 0) {
              await new Promise((r) => setTimeout(r, 350));
              continue; // nouvelle tentative sur le même modèle
            }
            break; // 404/400 (modèle retiré) ou erreur persistante : modèle suivant
          }
          if (usedModel) break;
        }

        if (!usedModel) {
          return json(res, 502, { error: { message: `Transcription indisponible — ${lastError || "aucun modèle STT n'a répondu"}` } });
        }
        return json(res, 200, {
          ok: true,
          text,
          debug: {
            model: usedModel,
            audioBytes: Buffer.from(audioBase64, "base64").length,
            finishReason,
            blockReason,
          },
        });
      } catch (e) {
        return json(res, 502, { error: { message: e && e.message ? e.message : String(e) } });
      }
    }

    if (pathname === "/v1/chat/completions" && method === "POST") {
      const body = await readBody(req);
      const msgs = Array.isArray(body?.messages) ? body.messages : [];
      const lastUser = [...msgs].reverse().find((m) => m && m.role === "user" && m.content);
      const userText = String(lastUser?.content || "").trim();

      // Si Google AI Studio est configuré dans le routeur, on délègue le raisonnement à Gemini
      const aiStudioKey = store.revealKey("google-ai-studio");
      if (aiStudioKey && userText) {
        try {
          const reqModel = String(body?.model || "").replace(/^google-ai-studio\//i, "");
          const explicit = /^gemini-/i.test(reqModel) && !/tts/i.test(reqModel) && !/preview/i.test(reqModel) ? reqModel : null;
          /* Priorité à la latence : flash-lite répond en < 1 s, flash et 3.8-flash
             ne servent que de secours. Un modèle qui vient de renvoyer 503/429 est
             mis de côté 30–60 s pour ne pas gaspiller le budget de temps. */
          const ordered = [...new Set([explicit, lastGoodChatModel, ...CHAT_FALLBACK_MODELS].filter(Boolean))];
          const chatModels = ordered.filter(modelReady);
          // Si tous les modèles sont en quarantaine, on tente seulement le plus rapide.
          const usableModels = chatModels.length ? chatModels : ordered.slice(0, 1);

          const sysMsg = msgs.find((m) => m && m.role === "system" && m.content);
          const contents = msgs
            .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content)
            .slice(-12) // 6 échanges suffisent : moins de tokens = réponse plus rapide
            .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content) }] }));
          const maxTokens = Math.max(64, Math.min(1024, Number(body?.max_tokens) || 300));
          const chatBody = JSON.stringify({
            ...(sysMsg ? { systemInstruction: { parts: [{ text: String(sysMsg.content) }] } } : {}),
            contents: contents.length ? contents : [{ role: "user", parts: [{ text: userText }] }],
            generationConfig: {
              temperature: typeof body?.temperature === "number" ? body.temperature : 0.85,
              maxOutputTokens: maxTokens,
            },
          });
          const deadline = Date.now() + 15000; // le client Electron coupe à 20 s
          for (const chatModel of usableModels) {
            const remaining = deadline - Date.now();
            if (remaining < 1200) break;
            const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chatModel)}:generateContent`, {
              method: "POST",
              headers: { "x-goog-api-key": aiStudioKey, "Content-Type": "application/json" },
              body: chatBody,
              signal: AbortSignal.timeout(Math.max(1200, Math.min(6000, remaining))),
            }).catch(() => null);
            if (!gRes) continue; // délai réseau : modèle suivant
            if (gRes.ok) {
              const gData = await gRes.json().catch(() => ({}));
              const textReply = (gData?.candidates?.[0]?.content?.parts || []).map((pt) => pt.text || "").join("").trim();
              if (textReply) {
                lastGoodChatModel = chatModel;
                modelCooldownUntil.delete(chatModel);
                return json(res, 200, {
                  id: `chatcmpl-${Date.now()}`,
                  object: "chat.completion",
                  created: Math.floor(Date.now() / 1000),
                  model: `google-ai-studio/${chatModel}`,
                  choices: [{ index: 0, message: { role: "assistant", content: textReply }, finish_reason: "stop" }],
                });
              }
              continue; // réponse vide : modèle suivant
            }
            if (gRes.status === 503 || gRes.status === 429 || gRes.status === 500) {
              coolDownModel(chatModel, gRes.status === 429 ? 30000 : 60000);
            }
            // pas de nouvelle tentative : on passe vite au modèle suivant
          }
        } catch { /* fallback local ci-dessous */ }
      }

      let reply = "Bonjour ! Je suis connectée via ta clé API unifiée. Comment puis-je t'aider ?";
      if (userText) {
        const low = userText.toLowerCase();
        if (/^(salut|bonjour|bonsoir|coucou|hello|hey)\b/.test(low)) {
          reply = "Salut ! Je t'entends parfaitement via la clé API unifiée. Que veux-tu faire ?";
        } else if (/comment\s+(ça\s+va|vas[- ]tu)/.test(low)) {
          reply = "Je vais très bien, merci ! Ma voix unifiée est prête et opérationnelle.";
        } else if (/heure/.test(low)) {
          const now = new Date();
          reply = `Il est actuellement ${now.getHours()} heure ${String(now.getMinutes()).padStart(2, "0")}.`;
        } else {
          reply = `J'ai bien reçu ton message : ${userText}. Je suis prête à t'aider.`;
        }
      }
      return json(res, 200, {
        id: `chatcmpl-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "local-fallback",
        choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
      }, { "X-Router-Mode": "local-fallback" });
    }

    /* ---- Synthèse interne du tableau de bord (sans clé) ---- */
    if (pathname === "/api/synthesize" && method === "POST") {
      const body = await readBody(req);
      return routeSpeech(res, body, query, null);
    }

    /* ---- Simulation de routage (dry-run) ---- */
    if (pathname === "/api/simulate" && method === "POST") {
      const body = await readBody(req);
      const text = String(body.input || "Bonjour !").slice(0, 500);
      const catalog = store.getCatalog();
      const usage = store.getUsage();
      const keysStatus = store.keysStatus();
      const chain = buildChain(catalog.providers, usage, keysStatus);
      return json(res, 200, {
        input: text,
        characters: text.length,
        mode: chain.length ? "live" : "demo",
        chain: chain.map((c, i) => ({
          rank: i + 1,
          provider: c.provider.id,
          name: c.provider.name,
          models: c.provider.models,
          remainingCharacters: c.remaining === Infinity ? "illimité" : c.remaining,
          estRemainingMinutes: c.remaining === Infinity ? "illimité" : Math.round((c.remaining / CHARS_PER_MINUTE) * 10) / 10,
        })),
        unavailable: catalog.providers
          .filter((p) => p.api.routable && !(keysStatus[p.id] || {}).configured)
          .map((p) => ({ provider: p.id, reason: "clé API absente" })),
      });
    }

    /* ---- Frontend ---- */
    return serveStatic(res, pathname);
  } catch (e) {
    return json(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  const auto = store.ensureDefaultAppKey();
  console.log(`✅ Free-IA-vocales-Apis démarré sur http://${HOST}:${PORT}`);
  console.log(`   Données   : ${store.DATA_DIR}`);
  console.log(`   Clé auto  : ${auto.record.masked} (${auto.record.name})`);
  console.log(`   Dashboard : http://localhost:${PORT}/`);
  console.log(`   Endpoint  : POST http://localhost:${PORT}/v1/audio/speech`);
});
