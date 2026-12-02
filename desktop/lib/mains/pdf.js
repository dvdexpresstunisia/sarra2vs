'use strict';

/**
 * pdf.js — PDF d'un rapport avec printToPDF d'Electron (cahier V2.2, §6).
 *
 * Fenêtre cachée, sans script (javascript:false), sans accès Node, sans préchargement, bac à sable activé,
 * navigation et ouverture de fenêtres refusées, page sans ressource distante (voir markdown.js). Détruite dans tous les cas.
 */

const { markdownToHtmlPage } = require('./markdown');

function createPdfRenderer({ BrowserWindow, timeoutMs = 30000 } = {}) {
  /** @returns {Promise<{ok:true,buffer:Buffer}|{ok:false,error:string}>} */
  async function render({ markdown, title = '' }) {
    if (typeof BrowserWindow !== 'function') return { ok: false, error: 'PDF indisponible.' };
    const html = markdownToHtmlPage(markdown, title);
    let win = null;
    try {
      win = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          webSecurity: true,
          devTools: false
        }
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      const work = (async () => {
        await win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`);
        return win.webContents.printToPDF({ pageSize: 'A4', printBackground: false, margins: { marginType: 'default' } });
      })();
      let timer;
      const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('délai dépassé')), timeoutMs); });
      let buffer;
      try { buffer = await Promise.race([work, limit]); } finally { clearTimeout(timer); work.catch(() => {}); }
      return { ok: true, buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer) };
    } catch (error) {
      return { ok: false, error: `PDF impossible : ${error && error.message ? error.message : 'erreur'}` };
    } finally {
      try { if (win && !win.isDestroyed()) win.destroy(); } catch (_) { /* déjà détruite */ }
    }
  }
  return { render };
}

module.exports = { createPdfRenderer };
