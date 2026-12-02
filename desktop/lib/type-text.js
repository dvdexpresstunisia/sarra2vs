'use strict';

/**
 * Module autonome de saisie clavier dans le champ actif (Windows).
 * - Utilise le presse-papiers Electron + WScript.Shell SendKeys('^v')
 *   pour préserver 100% des accents français (é, è, à, ç, ô) et la ponctuation.
 * - Restaure le presse-papiers précédent après collage.
 * - Zéro dépendance native externe requise.
 */

const { clipboard } = require('electron');
const { spawn } = require('child_process');

function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
      { windowsHide: true }
    );
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve();
      reject(new Error(stderr.trim() || `PowerShell exit ${code}`));
    });
  });
}

/**
 * Colle `text` dans le champ de saisie actuellement focalisé (où se trouve le curseur).
 * @param {string} text
 * @param {{ pressEnter?: boolean }} [opts]
 */
async function typeIntoActiveField(text, opts = {}) {
  const value = String(text || '');
  if (!value.trim()) {
    return { ok: false, error: 'Texte vide.' };
  }
  if (value.length > 5000) {
    return { ok: false, error: 'Texte trop long (5000 caractères max).' };
  }
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Saisie clavier active supportée sur Windows uniquement.' };
  }

  let previousClipboard = '';
  try { previousClipboard = clipboard.readText() || ''; } catch { /* noop */ }

  try {
    clipboard.writeText(value);
    const pressEnter = opts.pressEnter === true;
    const script = pressEnter
      ? "$ws = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 60; $ws.SendKeys('^v'); Start-Sleep -Milliseconds 60; $ws.SendKeys('{ENTER}')"
      : "$ws = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 60; $ws.SendKeys('^v')";
    await runPowerShell(script);

    setTimeout(() => {
      try { clipboard.writeText(previousClipboard); } catch { /* noop */ }
    }, 250);

    return { ok: true, typedChars: value.length, pressEnter };
  } catch (error) {
    try { clipboard.writeText(previousClipboard); } catch { /* noop */ }
    return { ok: false, error: error?.message || 'Échec saisie clavier.' };
  }
}

module.exports = {
  typeIntoActiveField,
};
