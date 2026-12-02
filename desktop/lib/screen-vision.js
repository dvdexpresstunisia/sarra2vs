'use strict';

/**
 * Module autonome de capture et vision d'écran pour Sarra2 (Electron).
 * - Zéro dépendance native requise : utilise `desktopCapturer` intégré à Electron.
 * - Activé/désactivé à chaud (ON/OFF) sans impact sur l'audio, le lipsync ou les émotions.
 * - Tolérant aux pannes : en cas d'échec, renvoie `{ ok: false }` sans jamais bloquer la conversation.
 */

const { desktopCapturer, screen } = require('electron');
const { GRID_WIDTH, GRID_HEIGHT, computeGrayGridFromRGBA } = require('./eyes/frame-diff');

// Désactivée par défaut : aucune capture automatique. La vision se déclenche à la demande
// (outil `see_screen`, IPC `screen:analyze`) ou par `includeScreen: true` sur un message.
let enabled = false;
let lastCapture = null;
const CACHE_TTL_MS = 3000;

function isEnabled() {
  return enabled;
}

function setEnabled(flag) {
  enabled = Boolean(flag);
  if (!enabled) lastCapture = null;
  return { ok: true, enabled };
}

function getStatus() {
  return {
    ok: true,
    enabled,
    hasLastCapture: Boolean(lastCapture),
    lastCaptureAgeMs: lastCapture ? Math.max(0, Date.now() - lastCapture.ts) : null,
  };
}

/**
 * Capture l'écran principal en JPEG base64 (redimensionné pour une latence minimale).
 */
async function capturePrimaryScreen(opts = {}) {
  const maxWidth = Math.max(320, Math.min(1920, Number(opts.maxWidth) || 1280));
  const quality = Math.max(40, Math.min(95, Number(opts.quality) || 75));
  const force = opts.force === true;

  if (!force && lastCapture && (Date.now() - lastCapture.ts) < CACHE_TTL_MS) {
    return { ...lastCapture, cached: true };
  }

  try {
    const primary = screen.getPrimaryDisplay();
    const { width = 1920, height = 1080 } = primary?.size || {};
    const ratio = height / Math.max(1, width);
    const thumbW = Math.min(width, maxWidth);
    const thumbH = Math.max(180, Math.round(thumbW * ratio));

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: thumbW, height: thumbH },
      fetchWindowIcons: false,
    });

    if (!sources || !sources.length) {
      return { ok: false, error: 'Aucun écran détecté par desktopCapturer.' };
    }

    const primaryId = primary?.id ? String(primary.id) : null;
    const picked = (primaryId && sources.find((s) => String(s.display_id) === primaryId)) || sources[0];
    const jpegBuf = picked.thumbnail.toJPEG(quality);
    if (!jpegBuf || jpegBuf.length < 100) {
      return { ok: false, error: 'Capture écran vide.' };
    }

    const result = {
      ok: true,
      image: jpegBuf.toString('base64'),
      mimeType: 'image/jpeg',
      width: thumbW,
      height: thumbH,
      bytes: jpegBuf.length,
      ts: Date.now(),
      cached: false,
    };
    lastCapture = result;
    return result;
  } catch (error) {
    return { ok: false, error: error?.message || 'Erreur capture écran' };
  }
}

/**
 * Image du partage d'écran : JPEG base64 + petite grille 32×32 pour détecter les changements.
 * Ne touche ni au cache de `capturePrimaryScreen` ni au disque ; l'image n'existe que dans la valeur rendue.
 */
async function captureFrameForShare({ maxWidth = 1280, quality = 70 } = {}) {
  try {
    const primary = screen.getPrimaryDisplay();
    const { width = 1920, height = 1080 } = primary?.size || {};
    const thumbW = Math.max(320, Math.min(1920, Math.round(maxWidth)));
    const thumbH = Math.max(180, Math.round(thumbW * (height / Math.max(1, width))));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: thumbW, height: thumbH },
      fetchWindowIcons: false,
    });
    if (!sources || !sources.length) return { ok: false, error: 'Aucun écran détecté.' };
    const primaryId = primary?.id ? String(primary.id) : null;
    const picked = (primaryId && sources.find((s) => String(s.display_id) === primaryId)) || sources[0];
    const jpeg = picked.thumbnail.toJPEG(Math.max(40, Math.min(95, Math.round(quality))));
    if (!jpeg || jpeg.length < 100) return { ok: false, error: 'Capture écran vide.' };
    const bitmap = picked.thumbnail.resize({ width: GRID_WIDTH, height: GRID_HEIGHT, quality: 'good' }).toBitmap();
    return {
      ok: true,
      jpegBase64: jpeg.toString('base64'),
      grid: computeGrayGridFromRGBA(bitmap, GRID_WIDTH, GRID_HEIGHT),
      width: thumbW,
      height: thumbH,
      bytes: jpeg.length,
    };
  } catch (error) {
    return { ok: false, error: error?.message || 'Erreur capture écran' };
  }
}

/**
 * Capture l'écran principal et demande une analyse concise via Gemini Vision.
 */
async function analyzeCurrentScreen({ state, prompt, gemini, maxWidth, quality } = {}) {
  const cap = await capturePrimaryScreen({ maxWidth, quality, force: true });
  if (!cap.ok) return cap;

  const result = await gemini.generateVisionReply({
    state,
    image: cap.image,
    mimeType: cap.mimeType,
    prompt: prompt || "Décris brièvement ce qui est affiché à l'écran et réponds à l'utilisateur en français, en 2 phrases maximum.",
  });

  return {
    ok: true,
    text: result.text,
    width: cap.width,
    height: cap.height,
    bytes: cap.bytes,
  };
}

module.exports = {
  isEnabled,
  setEnabled,
  getStatus,
  capturePrimaryScreen,
  captureFrameForShare,
  analyzeCurrentScreen,
};
