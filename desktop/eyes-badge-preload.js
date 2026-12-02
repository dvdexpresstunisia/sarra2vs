'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('eyesBadge', {
  stop: () => ipcRenderer.send('eyes-badge:stop'),
  onTick: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('eyes-badge:tick', (_event, payload) => callback({ remainingMs: Number(payload && payload.remainingMs) || 0 }));
  }
});
