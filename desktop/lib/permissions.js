'use strict';

/**
 * permissions.js — permissions Chromium accordées aux pages de l'application.
 *
 * Seul le microphone (permission « media », audio uniquement) est accordé, et seulement aux pages de
 * l'origine du serveur local. La caméra, la géolocalisation, les notifications, etc. sont refusées.
 */

function sameOrigin(url, baseUrl) {
  try {
    return new URL(url).origin === new URL(baseUrl).origin;
  } catch (_) {
    return false;
  }
}

function audioOnly(details) {
  const types = (details && (details.mediaTypes || (details.mediaType ? [details.mediaType] : []))) || [];
  return !types.includes('video');
}

function createPermissionPolicy({ getBaseUrl }) {
  const base = () => String(getBaseUrl() || '');

  /** Pour session.setPermissionRequestHandler((wc, permission, callback, details)). */
  function request(wc, permission, callback, details) {
    const url = (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()) || '';
    callback(permission === 'media' && audioOnly(details) && sameOrigin(url, base()));
  }

  /** Pour session.setPermissionCheckHandler((wc, permission, requestingOrigin, details)). */
  function check(wc, permission, requestingOrigin, details) {
    const origin = requestingOrigin || (wc && wc.getURL && wc.getURL()) || '';
    return permission === 'media' && audioOnly(details) && sameOrigin(origin, base());
  }

  return { request, check, sameOrigin };
}

module.exports = { createPermissionPolicy, sameOrigin };
