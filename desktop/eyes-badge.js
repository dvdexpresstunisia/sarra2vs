'use strict';

/**
 * eyes-badge.js — la pastille visible pendant un partage d'écran (processus principal).
 *
 * Petite fenêtre toujours au premier plan, en haut de l'écran principal : « Sarra voit votre écran », le temps
 * restant et un bouton « Arrêter ». Le partage ne démarre que si la pastille s'affiche, et s'arrête dès qu'elle
 * disparaît (voir lib/eyes/share-controller.js).
 *
 * La fenêtre est opaque et s'affiche tout de suite : elle est visible même avant que sa page soit chargée.
 */

const path = require('path');
const { BrowserWindow, screen, ipcMain } = require('electron');

const WIDTH = 330;
const HEIGHT = 44;

function createEyesBadge({ onStopClick = () => {}, onClosed = () => {}, logger = console } = {}) {
  let win = null;

  const alive = () => Boolean(win) && !win.isDestroyed();

  ipcMain.on('eyes-badge:stop', (event) => {
    // Seule la pastille elle-même peut demander l'arrêt par ce canal.
    if (alive() && event.sender === win.webContents) onStopClick();
  });

  function show({ endsAt } = {}) {
    try {
      if (alive()) win.destroy();
      const { workArea } = screen.getPrimaryDisplay();
      const badge = new BrowserWindow({
        width: WIDTH,
        height: HEIGHT,
        x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
        y: workArea.y + 8,
        show: false,
        frame: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: true,
        backgroundColor: '#8b1a2b',
        title: 'Sarra voit votre écran',
        webPreferences: {
          preload: path.join(__dirname, 'eyes-badge-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
          devTools: false
        }
      });
      win = badge;
      badge.setAlwaysOnTop(true, 'screen-saver');
      badge.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      badge.webContents.on('will-navigate', (ev) => ev.preventDefault());
      badge.on('closed', () => {
        if (win === badge) win = null;
        onClosed();
      });
      badge.loadFile(path.join(__dirname, 'eyes-badge.html')).then(() => {
        if (alive() && win === badge) badge.webContents.send('eyes-badge:tick', { remainingMs: Math.max(0, (endsAt || 0) - Date.now()) });
      }).catch((err) => logger.error(`[eyes-badge] chargement impossible : ${err && err.message}`));
      badge.showInactive();
      return true;
    } catch (err) {
      logger.error(`[eyes-badge] affichage impossible : ${err && err.message}`);
      return false;
    }
  }

  function update({ remainingMs } = {}) {
    if (alive() && !win.webContents.isDestroyed()) win.webContents.send('eyes-badge:tick', { remainingMs });
  }

  function hide() {
    if (alive()) win.destroy();
    win = null;
  }

  function isVisible() {
    return alive() && win.isVisible();
  }

  return { show, update, hide, isVisible };
}

module.exports = { createEyesBadge };
