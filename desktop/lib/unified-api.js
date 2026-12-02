'use strict';

/**
 * Client unifié compatible `/v1` pour `free-voice-api` (et tout routeur OpenAI-compatible).
 * - Auth : `Authorization: Bearer fva_live_...`
 * - Test clé : `GET /v1/providers` (ou `/v1/models`)
 * - Voix (TTS) : `POST /v1/audio/speech` -> audio binaire (mp3/wav) + failover automatique
 * - Raisonnement (Chat) : `POST /v1/chat/completions` (format OpenAI standard)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_UNIFIED_URL = 'http://127.0.0.1:3000';

function normalizeBaseUrl(url) {
  const raw = String(url || DEFAULT_UNIFIED_URL).trim();
  return (raw || DEFAULT_UNIFIED_URL).replace(/\/+$/, '');
}

/** Dossier de données du routeur : même règle que free-voice-api/lib/store.js. */
function routerDataDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.FVA_DATA_DIR) return env.FVA_DATA_DIR;
  if (platform === 'win32' && env.APPDATA) return path.join(env.APPDATA, 'Sarra-Free-Voice-API');
  return path.join(home, '.sarra-free-voice-api');
}

/** Jeton local créé par le routeur (protège /api/auto-key). Chaîne vide s'il n'existe pas encore. */
function readRouterLocalToken(dir = routerDataDir()) {
  try {
    const value = fs.readFileSync(path.join(dir, '.local-token'), 'utf8').trim();
    return /^[a-f0-9]{64}$/.test(value) ? value : '';
  } catch (_) {
    return '';
  }
}

/** Le jeton local ne part jamais vers un serveur distant. */
function isLoopbackUrl(url) {
  try {
    const host = new URL(normalizeBaseUrl(url)).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch (_) {
    return false;
  }
}

async function testUnifiedKey({ apiKey, baseUrl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) return { ok: false, message: 'Clé API unifiée absente.' };
  const base = normalizeBaseUrl(baseUrl);

  const res = await fetch(`${base}/v1/providers`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      message: data?.error?.message || data?.message || `HTTP ${res.status} sur ${base}/v1/providers`,
    };
  }
  const rawProviders = Array.isArray(data?.attached)
    ? data.attached
    : (Array.isArray(data?.providers) ? data.providers : (Array.isArray(data?.data) ? data.data : []));
  const configuredProviders = rawProviders.filter((p) => p && (p.configured === undefined || p.configured === true));
  const list = configuredProviders.length ? configuredProviders : rawProviders;
  let models = [];
  try {
    const mRes = await fetch(`${base}/v1/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(6000),
    });
    if (mRes.ok) {
      const mData = await mRes.json().catch(() => ({}));
      const rawModels = Array.isArray(mData?.data) ? mData.data : (Array.isArray(mData?.models) ? mData.models : []);
      models = rawModels.map((m) => (typeof m === 'string' ? m : (m?.id || m?.name || ''))).filter(Boolean);
    }
  } catch { /* optionnel */ }
  return {
    ok: true,
    providers: list,
    models,
    message: `Clé unifiée valide (${list.length} fournisseur(s), ${models.length} modèle(s) sur ${base}).`,
  };
}

async function synthesizeSpeech({ apiKey, baseUrl, text, voice, model } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) return { ok: false, error: 'Clé API unifiée absente.' };
  const input = String(text || '').trim();
  if (!input) return { ok: false, error: 'Texte vide.' };
  const base = normalizeBaseUrl(baseUrl);

  const res = await fetch(`${base}/v1/audio/speech?demo=0`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      input,
      ...(voice && !/neural/i.test(String(voice)) ? { voice } : {}),
      ...(model ? { model } : {}),
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      statusCode: res.status,
      providerUsed: res.headers.get('x-provider-used') || '',
      routerMode: res.headers.get('x-router-mode') || '',
      rawError: errText.slice(0, 600),
      error: `Unified TTS HTTP ${res.status}: ${errText.slice(0, 240)}`,
    };
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) return { ok: false, statusCode: res.status, error: 'Audio vide reçu du routeur unifié.' };

  return {
    ok: true,
    statusCode: res.status,
    bytes: buf.length,
    audioBase64: buf.toString('base64'),
    mimeType: res.headers.get('content-type') || 'audio/mpeg',
    providerUsed: res.headers.get('x-provider-used') || 'unified',
    modelUsed: res.headers.get('x-model-used') || '',
    routerMode: res.headers.get('x-router-mode') || 'live',
  };
}

async function generateChat({ apiKey, baseUrl, model, prompt, directive, history, temperature = 0.85 } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Clé API unifiée absente.');
  const base = normalizeBaseUrl(baseUrl);

  const messages = [];
  if (directive) messages.push({ role: 'system', content: String(directive) });
  if (Array.isArray(history)) {
    /* On ne transmet que les derniers échanges : au-delà, la latence augmente
       sans gain de pertinence pour une conversation vocale. */
    const recent = history.filter((m) => m && m.text).slice(-12);
    for (const m of recent) {
      messages.push({ role: m.role === 'model' ? 'assistant' : 'user', content: String(m.text) });
    }
  }
  messages.push({ role: 'user', content: String(prompt || '') });

  const t0 = Date.now();
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: model || 'auto',
      temperature,
      max_tokens: 300,
      messages,
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`Unified Chat HTTP ${res.status}: ${errText.slice(0, 180)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const text = String(data?.choices?.[0]?.message?.content || '').trim();
  if (!text) throw new Error('Réponse vide du routeur unifié.');

  return {
    text,
    provider: 'unified',
    model: data?.model || model || 'unified',
    latencyMs: Date.now() - t0,
  };
}

module.exports = {
  DEFAULT_UNIFIED_URL,
  normalizeBaseUrl,
  routerDataDir,
  readRouterLocalToken,
  isLoopbackUrl,
  testUnifiedKey,
  synthesizeSpeech,
  generateChat,
};
