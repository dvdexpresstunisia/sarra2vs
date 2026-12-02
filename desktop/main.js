'use strict';

/**
 * Sarra8 — processus principal Electron
 * ===========================================================================
 * Cette version n'ajoute rien à l'app web : elle l'héberge.
 *
 *   serveur statique local  ->  http://127.0.0.1:<port>/Sarra — avatar ….html
 *   fenêtre avatar          ->  desktop/shell.html?mode=avatar  (iframe ?shell=avatar)
 *   fenêtre réglages        ->  desktop/shell.html?mode=settings (panneau unique)
 *   desktop/state.json      ->  identité, clé Gemini, coreDirectives, chatHistory
 *   hôte vocal Python/Qt    ->  127.0.0.1:8649 (JSON par ligne, voir lib/tts-bridge.js)
 *
 * Fonctionnalités demandées :
 *   1. Fenêtre avatar transparente, sans cadre, alwaysOnTop, click-through
 *      dynamique (`setIgnoreMouseEvents` + IPC `set-ignore-mouse-events`).
 *   2. Bouton micro (dans l'app, en bas au centre), avatar déplaçable /
 *      redimensionnable, survol -> interaction.
 *   3. Réglages cachés au démarrage, toggle global Ctrl+Shift+K.
 *   4. Persistance state.json + section « Core Directives » + mémoire injectée
 *      dans les appels Gemini (10 derniers échanges).
 *   5. Gemini par défaut, onboarding forcé si `onboardingCompleted === false`.
 * ===========================================================================
 */

const {
  app,
  BrowserWindow,
  ipcMain,
  globalShortcut,
  screen,
  session,
  Menu,
  shell,
  dialog,
  safeStorage,
  Notification
} = require('electron');

const fs = require('fs');
const http = require('http');
const path = require('path');

const { StateStore, hasRequiredOnboardingFields, clampNumber } = require('./lib/state-store');
const gemini = require('./lib/gemini');
const screenVision = require('./lib/screen-vision');
const typeText = require('./lib/type-text');
const unifiedApi = require('./lib/unified-api');
const { resolveStaticPath } = require('./lib/static-guard');
const { cspHeader } = require('./lib/csp');
const { createPermissionPolicy, sameOrigin } = require('./lib/permissions');
const { createBrokerRuntime } = require('./lib/broker');
const { createEyes, createShareNotifier, matchIntent: matchEyesIntent, INTENTS: EYES_INTENTS } = require('./lib/eyes');
const { createEyesBadge } = require('./eyes-badge');
const { createMains } = require('./lib/mains');
const { createAnnouncer, taskDoneMessage, taskDoneNotice } = require('./lib/mains/announcer');
const { TtsHostBridge, DEFAULT_HOST, DEFAULT_PORT } = require('./lib/tts-bridge');
const { LiveManager } = require('./live');
const { composeLiveInstruction } = require('./lib/live-instruction');

/* -------------------------------------------------------------------------- */
/* Constantes                                                                 */
/* -------------------------------------------------------------------------- */

const APP_FILE = 'Sarra — avatar VRM & lipsync avancé.html';
const DEFAULT_VRM_CANDIDATES = ['sarra7.vrm', 'sarra7c.vrm'];
const ROOT = path.join(__dirname, '..');           // racine du dépôt (app web + avatar-core)
const DESKTOP = __dirname;

const AVATAR_MIN_W = 160;
const AVATAR_MAX_W = 900;
const AVATAR_ASPECT_BODY = 1.8;   // h  = w * 1.8 (cadrage avec buste)
const AVATAR_ASPECT_HEAD = 1.1;   // h  = w * 1.1 (cadrage tête, défaut de l'app)
const SETTINGS_MIN = { width: 760, height: 520 };

const SHORTCUT_TOGGLE_SETTINGS = 'CommandOrControl+Shift+K';
const SHORTCUT_INTERACTIVE_LOCK = 'CommandOrControl+Shift+L';
const SHORTCUT_QUIT = 'CommandOrControl+Shift+Q';
const SHORTCUT_STOP = 'CommandOrControl+Shift+X';   // arrêt d'urgence du broker
const SHORTCUT_EYES = 'CommandOrControl+Shift+E';   // démarre (avec confirmation) ou arrête le partage d'écran

const isDev = !app.isPackaged;

/* -------------------------------------------------------------------------- */
/* État du processus                                                          */
/* -------------------------------------------------------------------------- */

let server = null;
let baseUrl = null;

let splashWindow = null;
let avatarWindow = null;
let avatarReadyToShow = false;
let avatarStartupState = 'loading';
let settingsWindow = null;

let tts = null;
let ttsStatus = { status: 'idle', available: false, voices: [], lastError: null };

/** Sessions Gemini Live : id -> { owner, input, output[] } (transcriptions). */
let liveManager = null;
const liveSessions = new Map();
let activeLiveSessionId = null;   // session vocale qui reçoit les images du partage d'écran

let isQuitting = false;
let hitTestTimer = null;

const clickThrough = {
  ignoring: null,        // null = pas encore appliqué
  interactiveLocked: false,
  graceUntil: 0
};

let dragContext = null;

const store = new StateStore({
  dir: DESKTOP,
  fallbackDir: (() => {
    try {
      return app.getPath('userData');
    } catch (_) {
      return null;
    }
  })(),
  logger: console,
  // Clés API chiffrées dans state.json (DPAPI sous Windows, liées à la session de l'utilisateur).
  secretCodec: {
    isAvailable: () => {
      try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; }
    },
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64'))
  }
});

/* -------------------------------------------------------------------------- */
/* Broker d'outils (cahier V2.2, §3 et §4)                                    */
/* -------------------------------------------------------------------------- */

/* Confirmation de niveau 2 : boîte native du processus principal, jamais le modèle ni un « oui » prononcé. */
async function requestApproval({ title, confirmLabel, note, preview, source, signal }) {
  const origins = {
    live: 'Sarra le demande à voix haute.',
    voice: 'Vous avez demandé à Sarra de regarder votre écran.',
    chat: 'Commande « écris … » du chat.',
    menu: "Demande depuis le menu de l'avatar.",
    shortcut: 'Raccourci Ctrl+Maj+E.'
  };
  const origin = origins[source] || "Demande venue d'une fenêtre de l'application.";
  const detail = [origin, preview, note, 'Cette autorisation ne vaut que pour cette action, une seule fois.']
    .filter(Boolean)
    .join('\n\n');
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Sarra',
    message: title,
    detail,
    buttons: ['Annuler', confirmLabel],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal
  });
  return response === 1;
}

function journalFilePath() {
  try {
    return path.join(app.getPath('userData'), 'journal', 'sarra-journal.log');
  } catch (_) {
    return null;
  }
}

function notifyAction({ tool, summary, source }) {
  if (source === 'ui') return; // clic de l'utilisateur lui-même : pas de notification, le journal suffit
  const body = `${tool}${summary ? ` — ${summary}` : ''}`;
  broadcast('broker:event', { kind: 'action', tool, summary, ts: Date.now() });
  try {
    if (Notification.isSupported()) new Notification({ title: 'Sarra', body, silent: true }).show();
  } catch (_) { /* notification facultative */ }
}

/* Yeux : le broker et le partage d'écran se référencent l'un l'autre ; `eyes` est créé juste après le journal. */
let eyes = null;
const eyesRef = {
  isSharing: () => Boolean(eyes && eyes.isSharing()),
  startShare: (opts) => (eyes ? eyes.startShare(opts) : { ok: false, error: 'Module yeux indisponible.' }),
  stopShare: (reason) => (eyes ? eyes.stopShare(reason) : { ok: true, wasSharing: false })
};

/* Mains (API) : liste blanche d'applications, recherche web, rapports dans Documents\Sarra.
   Le journal n'existe qu'après le broker : la tâche de rapport l'atteint par ce relais. */
const mains = createMains({
  userDataDir: app.getPath('userData'),
  documentsDir: app.getPath('documents'),
  getState: () => store.state,
  journal: { record: (entry) => journal.record(entry) },
  BrowserWindow,
  logger: console
});

/* Annonce orale de la fin d'une tâche de fond : seulement quand la conversation est calme. */
const announcer = createAnnouncer({
  send: (text) => Boolean(liveManager && activeLiveSessionId && liveSessions.has(activeLiveSessionId) && liveManager.sendText(activeLiveSessionId, text)),
  onDrop: (_text, task) => {
    try {
      if (Notification.isSupported()) new Notification({ title: 'Sarra', body: taskDoneNotice(task), silent: false }).show();
    } catch (_) { /* notification facultative */ }
  }
});

const { broker, journal } = createBrokerRuntime({
  journalFile: journalFilePath(),
  requestApproval,
  onNotify: notifyAction,
  onTaskDone: (task) => {
    broadcast('broker:event', { kind: 'task-done', ...task, result: undefined, ts: Date.now() });
    announcer.enqueue(taskDoneMessage(task), task);
  },
  typeText,
  screenVision,
  gemini,
  shell,
  getState: () => store.state,
  eyes: eyesRef,
  mains,
  logger: console
});

const eyesBadge = createEyesBadge({
  onStopClick: () => eyesRef.stopShare('bouton de la pastille'),
  onClosed: () => eyesRef.stopShare('pastille fermée'),
  logger: console
});

const shareNotifier = createShareNotifier({
  send: (text) => Boolean(liveManager && activeLiveSessionId && liveSessions.has(activeLiveSessionId) && liveManager.sendText(activeLiveSessionId, text))
});

eyes = createEyes({
  captureFrame: (opts) => screenVision.captureFrameForShare(opts),
  sendFrame: (data, mimeType) => Boolean(liveManager && activeLiveSessionId && liveManager.sendVideo(activeLiveSessionId, data, mimeType)),
  hasSession: () => Boolean(liveManager && activeLiveSessionId && liveSessions.has(activeLiveSessionId)),
  journal,
  badge: eyesBadge,
  onState: (state) => { broadcast('eyes:state', state); shareNotifier(state); }
});

/* Commandes vocales : « regarde mon écran » n'ARME que la demande de confirmation ; « arrête de regarder » coupe tout de suite. */
let lastEyesPromptAt = 0;
function handleEyesIntent(match) {
  if (!match) return;
  if (match.intent === EYES_INTENTS.WATCH_STOP) {
    if (eyesRef.isSharing()) eyesRef.stopShare('commande vocale');
    return;
  }
  if (match.intent === EYES_INTENTS.WATCH_START) {
    const t = Date.now();
    if (eyesRef.isSharing() || t - lastEyesPromptAt < 20000) return;
    lastEyesPromptAt = t;
    void broker.request({ tool: 'share_screen', args: {} }, { source: 'voice' });
  }
}

function toggleEyes(origin) {
  if (eyesRef.isSharing()) {
    eyesRef.stopShare(origin === 'shortcut' ? 'raccourci' : 'menu');
    return;
  }
  void broker.request({ tool: 'share_screen', args: {} }, { source: origin });
}

/* L'arrêt d'urgence coupe aussi la capture d'écran (vision éteinte, dernière image oubliée). */
broker.onStop(() => eyesRef.stopShare("arrêt d'urgence"));
broker.onStop(() => announcer.clear());
broker.onStop(() => {
  const res = screenVision.setEnabled(false);
  broadcast('screen:status', res);
});

/** Arrêt d'urgence : tâches, confirmation en cours, jetons, partage d'écran, voix. */
function emergencyStop(origin) {
  const res = broker.stopAll(`arrêt demandé (${origin})`);
  try { if (tts) tts.stop(); } catch (_) { /* la voix peut déjà être arrêtée */ }
  broadcast('broker:event', { kind: 'stopped', origin, ...res, ts: Date.now() });
  return res;
}

/** Forme historique des réponses d'interface (`ok`, `declined`, `error`, `typedChars`). */
const uiResult = (res) => ({
  ok: Boolean(res && res.ok),
  declined: Boolean(res && res.status === 'declined'),
  stopped: Boolean(res && res.status === 'stopped'),
  error: res && res.error,
  ...(res && res.result && typeof res.result === 'object' && res.result.typedChars != null ? { typedChars: res.result.typedChars } : {})
});

/* -------------------------------------------------------------------------- */
/* Utilitaires                                                                */
/* -------------------------------------------------------------------------- */

const alive = (win) => Boolean(win) && !win.isDestroyed();

function sendTo(win, channel, payload) {
  if (!alive(win)) return false;
  const wc = win.webContents;
  if (!wc || wc.isDestroyed()) return false;
  if (wc.isLoadingMainFrame()) wc.once('did-finish-load', () => !wc.isDestroyed() && wc.send(channel, payload));
  else wc.send(channel, payload);
  return true;
}

function broadcast(channel, payload) {
  sendTo(avatarWindow, channel, payload);
  sendTo(settingsWindow, channel, payload);
}

const logError = (scope, err) =>
  console.error(`[${scope}] ${err && err.message ? err.message : err}${isDev && err && err.stack ? `\n${err.stack}` : ''}`);

/* -------------------------------------------------------------------------- */
/* Serveur statique local (nécessaire aux modules ES et à fetch(sarra7.vrm))   */
/* -------------------------------------------------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.vrm': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2'
};

// Secrets, journaux et .git ne sont jamais servis : voir lib/static-guard.js (normalisation AVANT le test).

function startServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      try {
        const requestUrl = new URL(req.url, 'http://127.0.0.1');
        const resolved = resolveStaticPath(ROOT, requestUrl.pathname);
        if (!resolved.ok) {
          res.writeHead(resolved.status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(resolved.status === 400 ? 'Bad request' : 'Forbidden');
          return;
        }
        const filePath = resolved.filePath;

        fs.stat(filePath, (err, stat) => {
          if (err || !stat.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
            return;
          }
          const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
          const csp = cspHeader();
          res.writeHead(200, {
            'Content-Type': type,
            'Content-Length': stat.size,
            'Cache-Control': 'no-store',
            ...(csp ? { [csp.name]: csp.value } : {})
          });
          if (req.method === 'HEAD') return res.end();
          fs.createReadStream(filePath).pipe(res);
        });
      } catch (err) {
        res.writeHead(500).end('Internal error');
      }
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      console.log(`[server] ${baseUrl}`);
      resolve(baseUrl);
    });
  });
}

const appUrl = () => `${baseUrl}/${encodeURI(APP_FILE)}`;
const shellUrl = (mode) =>
  `${baseUrl}/desktop/shell.html?mode=${mode}&app=${encodeURIComponent(appUrl())}`;

function closeSplashWindow() {
  const win = splashWindow;
  splashWindow = null;
  if (alive(win)) win.close();
}

function createSplashWindow() {
  if (alive(splashWindow)) return splashWindow;

  const win = new BrowserWindow({
    width: 360,
    height: 160,
    center: true,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#10131a',
    title: 'Sarra8',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  splashWindow = win;
  win.setAlwaysOnTop(true, 'screen-saver');
  win.once('ready-to-show', () => {
    if (!alive(win)) return;
    win.show();
    win.setAlwaysOnTop(true, 'screen-saver');
  });
  win.on('closed', () => {
    if (splashWindow === win) splashWindow = null;
  });
  win.loadFile(path.join(DESKTOP, 'splash.html')).catch((err) => {
    logError('splash', err);
    closeSplashWindow();
  });
  return win;
}

function showAvatarAfterStartup() {
  if (!avatarReadyToShow || avatarStartupState === 'loading' || !alive(avatarWindow)) return;
  avatarWindow.setOpacity(clampNumber(store.state.avatar.opacity, 0.2, 1, 1));
  avatarWindow.showInactive();
  avatarWindow.setAlwaysOnTop(true, 'screen-saver');
  closeSplashWindow();
}

/* -------------------------------------------------------------------------- */
/* 1. Fenêtre avatar                                                          */
/* -------------------------------------------------------------------------- */

function avatarInitialBounds() {
  const a = store.state.avatar || {};
  const width = Math.round(clampNumber(a.width, AVATAR_MIN_W, AVATAR_MAX_W, 320));
  const height = Math.round(clampNumber(a.height, AVATAR_MIN_W, 1200, Math.round(width * AVATAR_ASPECT_HEAD)));
  const { workArea } = screen.getPrimaryDisplay();

  let x = Number.isFinite(Number(a.x)) ? Math.round(Number(a.x)) : workArea.x + workArea.width - width - 40;
  let y = Number.isFinite(Number(a.y)) ? Math.round(Number(a.y)) : workArea.y + workArea.height - height - 40;

  const display = screen.getDisplayNearestPoint({ x, y }) || screen.getPrimaryDisplay();
  const wa = display.workArea;
  if (x + width < wa.x + 80) x = wa.x + 8;
  if (x > wa.x + wa.width - 80) x = wa.x + wa.width - width - 8;
  if (y + height < wa.y + 80) y = wa.y + 8;
  if (y > wa.y + wa.height - 80) y = wa.y + wa.height - height - 8;

  return { x, y, width, height };
}

function createAvatarWindow() {
  avatarReadyToShow = false;
  avatarStartupState = 'loading';
  const bounds = avatarInitialBounds();

  avatarWindow = new BrowserWindow({
    ...bounds,
    // --- exigences de la tâche 1 ---
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    // --- confort overlay ---
    hasShadow: false,
    resizable: false,      // redimensionnement manuel (molette / bords)
    movable: false,        // déplacement manuel (drag IPC de l'app)
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    title: 'Sarra',
    webPreferences: {
      preload: path.join(DESKTOP, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,               // effectif dès qu'Electron est lancé sans --no-sandbox (`npm run start:safe`)
      backgroundThrottling: false,
      webgl: true,
      spellcheck: false
    }
  });

  avatarWindow.setAlwaysOnTop(true, 'screen-saver');
  avatarWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // Click-through par défaut ; `forward` permet de garder les mousemove sous Windows.
  avatarWindow.setIgnoreMouseEvents(true, { forward: true });
  clickThrough.ignoring = true;

  avatarWindow.loadURL(shellUrl('avatar'));

  avatarWindow.once('ready-to-show', () => {
    if (!alive(avatarWindow)) return;
    avatarReadyToShow = true;
    showAvatarAfterStartup();
  });

  // Le README impose de réappliquer le premier plan à l'affichage / au focus.
  avatarWindow.on('show', () => alive(avatarWindow) && avatarWindow.setAlwaysOnTop(true, 'screen-saver'));
  avatarWindow.on('focus', () => alive(avatarWindow) && avatarWindow.setAlwaysOnTop(true, 'screen-saver'));

  avatarWindow.webContents.setWindowOpenHandler(({ url }) => {
    void broker.request({ tool: 'open_url', args: { url } }, { source: 'ui' });
    return { action: 'deny' };
  });

  stopLiveForWindow(avatarWindow);

  avatarWindow.on('closed', () => {
    avatarWindow = null;
    if (!isQuitting) app.quit();
  });

  return avatarWindow;
}

/* -------------------------------------------------------------------------- */
/* Click-through                                                              */
/* -------------------------------------------------------------------------- */

function applyIgnoreMouseEvents(ignore, opts = {}) {
  if (!alive(avatarWindow)) return clickThrough.ignoring;
  const value = Boolean(ignore);
  if (!opts.force && clickThrough.interactiveLocked && value) return clickThrough.ignoring;
  if (clickThrough.ignoring === value) return clickThrough.ignoring;

  avatarWindow.setIgnoreMouseEvents(value, { forward: true });
  clickThrough.ignoring = value;
  sendTo(avatarWindow, 'click-through:changed', value);
  return clickThrough.ignoring;
}

/**
 * Surveillance du curseur.
 *
 * L'app vit dans une iframe : ses pointer events ne remontent pas au document
 * du shell, et `forward:true` n'existe que sous Windows. Le test matériel
 * (position du curseur vs. bounds) est donc la seule méthode fiable partout ;
 * le shell peut de toute façon forcer l'état via `set-ignore-mouse-events`.
 */
function startHitTestWatcher() {
  if (hitTestTimer) clearInterval(hitTestTimer);
  hitTestTimer = setInterval(() => {
    if (!alive(avatarWindow) || dragContext || clickThrough.interactiveLocked) return;
    if (clickThrough.graceUntil > Date.now()) return;
    try {
      const p = screen.getCursorScreenPoint();
      const b = avatarWindow.getBounds();
      const inside = p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
      applyIgnoreMouseEvents(!inside);
    } catch (_) {
      /* écran en reconfiguration */
    }
  }, 70);
  if (hitTestTimer.unref) hitTestTimer.unref();
}

function stopHitTestWatcher() {
  if (hitTestTimer) clearInterval(hitTestTimer);
  hitTestTimer = null;
}

function recenterAvatar() {
  if (!alive(avatarWindow)) return null;
  const { workArea } = screen.getPrimaryDisplay();
  const [width, height] = avatarWindow.getSize();
  const x = workArea.x + workArea.width - width - 40;
  const y = workArea.y + workArea.height - height - 40;
  avatarWindow.setPosition(x, y);
  store.patch({ avatar: { x, y } });
  return { x, y };
}

/* -------------------------------------------------------------------------- */
/* 3. Fenêtre réglages                                                        */
/* -------------------------------------------------------------------------- */

function createSettingsWindow() {
  if (alive(settingsWindow)) return settingsWindow;

  const s = store.state.settings || {};
  settingsWindow = new BrowserWindow({
    width: Math.max(SETTINGS_MIN.width, Number(s.width) || 980),
    height: Math.max(SETTINGS_MIN.height, Number(s.height) || 760),
    x: Number.isFinite(Number(s.x)) ? Number(s.x) : undefined,
    y: Number.isFinite(Number(s.y)) ? Number(s.y) : undefined,
    minWidth: SETTINGS_MIN.width,
    minHeight: SETTINGS_MIN.height,
    show: false,                  // <-- cachée au démarrage (tâche 3)
    frame: false,
    transparent: false,
    backgroundColor: '#10131a',
    alwaysOnTop: true,            // l'overlay reste au-dessus des fenêtres ordinaires
    skipTaskbar: false,
    title: 'Sarra — Réglages',
    webPreferences: {
      preload: path.join(DESKTOP, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  settingsWindow.setAlwaysOnTop(true, 'floating');
  settingsWindow.loadURL(shellUrl('settings'));

  // Menu contextuel clic droit (Couper / Copier / Coller / Tout sélectionner) dans tous les champs de saisie
  settingsWindow.webContents.on('context-menu', (event, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const menu = Menu.buildFromTemplate([
      { label: 'Couper', role: 'cut', enabled: params.editFlags.canCut },
      { label: 'Copier', role: 'copy', enabled: params.editFlags.canCopy },
      { label: 'Coller', role: 'paste', enabled: params.editFlags.canPaste },
      { type: 'separator' },
      { label: 'Tout sélectionner', role: 'selectAll', enabled: params.editFlags.canSelectAll }
    ]);
    menu.popup({ window: settingsWindow });
  });

  // Fermer = cacher : Sarra continue de vivre dans la fenêtre avatar.
  settingsWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    settingsWindow.hide();
  });

  stopLiveForWindow(settingsWindow);

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });

  const persist = () => {
    if (!alive(settingsWindow)) return;
    const [x, y] = settingsWindow.getPosition();
    const [width, height] = settingsWindow.getSize();
    store.patch({ settings: { x, y, width, height } });
  };
  settingsWindow.on('moved', persist);
  settingsWindow.on('resized', persist);

  return settingsWindow;
}

function toggleSettingsWindow(force) {
  const win = createSettingsWindow();
  const show = typeof force === 'boolean' ? force : !win.isVisible();
  if (show) {
    win.show();
    win.focus();
    win.setAlwaysOnTop(true, 'floating');
  } else {
    win.hide();
  }
  return show;
}

/* -------------------------------------------------------------------------- */
/* Modèle VRM par défaut (sarra7.vrm à la racine du dépôt)                    */
/* -------------------------------------------------------------------------- */

/**
 * L'app ne charge aucun modèle d'elle-même : elle attend un fichier choisi par
 * l'utilisateur (`<input type=file>`) ou poussé par `DESKTOP.onVrmLoad`.
 * La coque assure donc le chargement du modèle par défaut, sans modifier le
 * moteur VRM ni le lipsync.
 */
function findDefaultVrm() {
  for (const candidate of DEFAULT_VRM_CANDIDATES) {
    const file = path.join(ROOT, candidate);
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 1024) return file;
    } catch (_) {
      /* ignore */
    }
  }
  return null;
}

let defaultVrmReported = false;

/**
 * L'application se charge elle-même de `sarra7.vrm` (voir le bloc
 * « modèle par défaut » dans l'app web) et rend compte via `DESKTOP.vrmLoaded`.
 * La coque se contente donc de signaler l'absence du fichier pour que l'écran
 * de démarrage propose l'import d'un VRM au lieu d'attendre indéfiniment.
 */
function checkDefaultVrm() {
  if (defaultVrmReported) return;
  const file = findDefaultVrm();
  if (file) return; // l'app le charge et rapportera le résultat

  sendTo(avatarWindow, 'vrm:missing', {
    message:
      "Aucun modèle par défaut : placez sarra7.vrm à la racine du dépôt, ou importez un fichier VRM depuis les Réglages."
  });
  defaultVrmReported = true;
}

/* -------------------------------------------------------------------------- */
/* Gemini Live (conversation directe, desktop/live.js)                        */
/* -------------------------------------------------------------------------- */

function initLive() {
  liveManager = new LiveManager({ log: (message) => console.log(`[live] ${message}`) });
}

/** Arrête les sessions Live d'une fenêtre (fermeture / rechargement). */
function stopLiveForWindow(win) {
  if (!alive(win)) return;
  const ownerId = win.webContents.id;
  win.webContents.once('destroyed', () => {
    if (!liveManager) return;
    try {
      liveManager.stopOwner(ownerId);
    } catch (_) {
      /* ignore */
    }
    for (const [sessionId, session] of liveSessions) {
      if (session.owner === ownerId) liveSessions.delete(sessionId);
    }
  });
}

/**
 * Enregistre un tour complet dans la mémoire persistante (state.json), pour que
 * la conversation directe reste dans l'historique des 10 derniers échanges.
 */
function commitLiveTurn(sessionId, session = null, force = false) {
  const target = session || liveSessions.get(sessionId);
  if (!target) return;
  const input = String(target.input || '').trim();
  const output = String((target.output || []).join(' ')).trim();
  if (!input && !output) return;
  if (!force && (!input || !output)) return;

  store.addExchange(input, output);
  target.input = '';
  target.output = [];
  broadcast('chat:exchange', { prompt: input, reply: output, ts: Date.now(), source: 'live' });
}

function liveEmitTo(win, event) {
  sendTo(win, 'live:event', event);
}

/* -------------------------------------------------------------------------- */
/* Hôte vocal Python/Qt                                                       */
/* -------------------------------------------------------------------------- */

function startTts() {
  stopTts();
  const ttsCfg = store.state.tts || {};

  tts = new TtsHostBridge({
    host: ttsCfg.host || DEFAULT_HOST,
    port: Number(ttsCfg.port) || DEFAULT_PORT,
    pythonPath: ttsCfg.pythonPath,
    scriptPath: ttsCfg.hostScript ? path.resolve(ROOT, ttsCfg.hostScript) : path.join(DESKTOP, 'tts', 'tts_host.py'),
    logPath: path.join(app.getPath('userData'), 'tts-host.log'),
    voices: Array.isArray(ttsCfg.voices) ? ttsCfg.voices : [],
    spawnEnabled: ttsCfg.spawn !== false,
    logger: console
  });

  tts.on('status', (status) => {
    ttsStatus = status;
    if (status.voices && status.voices.length) store.patch({ tts: { voices: status.voices } });
    broadcast('tts:status', status);
  });
  tts.on('voices', (voices) => {
    store.patch({ tts: { voices } });
    broadcast('tts:voices', voices);
  });
  tts.on('tts-event', (event) => broadcast('tts:event', event));
  tts.on('log', (line) => console.log(`[tts] ${line}`));

  tts.start();
}

function stopTts() {
  if (!tts) return;
  try {
    tts.removeAllListeners();
    tts.dispose();
  } catch (_) {
    /* ignore */
  }
  tts = null;
}

/* -------------------------------------------------------------------------- */
/* 4. Persistance / 5. Onboarding                                             */
/* -------------------------------------------------------------------------- */

function missingOnboardingFields(state) {
  const missing = [];
  if (!String(state.avatarName || '').trim()) missing.push('avatarName');
  if (!String(state.userName || '').trim()) missing.push('userName');
  if (!String(state.geminiApiKey || '').trim()) missing.push('geminiApiKey');
  return missing;
}

function onboardingPayload() {
  return {
    missing: missingOnboardingFields(store.state),
    statePath: store.filePath,
    onboardingCompleted: store.state.onboardingCompleted === true
  };
}

function runOnboardingIfNeeded() {
  if (store.state.onboardingCompleted) return false;

  const win = createSettingsWindow();
  win.show();
  win.focus();

  const payload = onboardingPayload();
  // L'événement part vers le shell (trame principale) qui le relaie à l'iframe
  // du panneau natif ; le panneau vérifie de toute façon `onboarding:status`.
  const push = () => sendTo(win, 'trigger-onboarding', payload);

  if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', push);
  else push();

  console.log('[onboarding] onboardingCompleted=false → réglages ouverts + trigger-onboarding');
  return true;
}

const PATCHABLE_SCALARS = ['avatarName', 'userName', 'geminiApiKey', 'unifiedApiKey', 'unifiedApiUrl', 'coreDirectives', 'onboardingCompleted'];
const SECRET_SCALARS = new Set(['geminiApiKey', 'unifiedApiKey']);
const MASKED_SECRET_RE = /^[*•…\s]+$/;

/** Une clé masquée (« *** », « •••• »…) ne doit jamais être renvoyée au stockage. */
function isMaskedSecret(value) {
  const s = String(value == null ? '' : value).trim();
  return Boolean(s) && MASKED_SECRET_RE.test(s);
}

/** Vraie clé utilisable (ni vide, ni placeholder masqué). */
function isUsableKey(value) {
  const s = String(value == null ? '' : value).trim();
  return Boolean(s) && !MASKED_SECRET_RE.test(s);
}

const PATCHABLE_OBJECTS = {
  engines: ['reasoning', 'voice', 'model', 'voiceName', 'temperature', 'maxOutputTokens', 'contextExchanges'],
  avatar: ['x', 'y', 'width', 'height', 'opacity', 'micEnabled', 'clickThroughDefault', 'body'],
  tts: ['enabled', 'host', 'port', 'pythonPath', 'hostScript', 'spawn', 'voiceName', 'voices'],
  settings: ['x', 'y', 'width', 'height']
};

function sanitizePatch(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;

  for (const key of PATCHABLE_SCALARS) {
    if (SECRET_SCALARS.has(key) && isMaskedSecret(raw[key])) continue; // placeholder masqué : on conserve la vraie clé
    if (raw[key] === true || raw[key] === false) out[key] = raw[key];
    else if (raw[key] != null) out[key] = String(raw[key]).slice(0, 30000);
  }
  for (const [key, fields] of Object.entries(PATCHABLE_OBJECTS)) {
    if (!raw[key] || typeof raw[key] !== 'object') continue;
    const obj = {};
    for (const field of fields) {
      if (raw[key][field] !== undefined && raw[key][field] !== null) obj[field] = raw[key][field];
    }
    if (Object.keys(obj).length) out[key] = obj;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* IPC                                                                        */
/* -------------------------------------------------------------------------- */

function registerIpc() {
  /* ---------------- Click-through (canal de la tâche 1) ---------------- */
  ipcMain.on('set-ignore-mouse-events', (event, ignore) => {
    if (!alive(avatarWindow) || event.sender !== avatarWindow.webContents) return;
    const value = ignore !== false; // toute valeur ≠ false => on ignore la souris
    applyIgnoreMouseEvents(value, { force: true });
    if (!value) clickThrough.graceUntil = Date.now() + 400;
  });

  ipcMain.on('avatar:interactive-lock', (event, locked) => {
    clickThrough.interactiveLocked = locked === true;
    applyIgnoreMouseEvents(!clickThrough.interactiveLocked, { force: true });
    broadcast('click-through:locked', clickThrough.interactiveLocked);
  });

  /* ---------------- Déplacement / taille de l'avatar ---------------- */
  ipcMain.on('avatar:drag-start', (event, point = {}) => {
    if (!alive(avatarWindow)) return;
    const [x, y] = avatarWindow.getPosition();
    dragContext = { winX: x, winY: y, startX: Number(point.x) || 0, startY: Number(point.y) || 0 };
  });

  ipcMain.on('avatar:drag-move', (event, point = {}) => {
    if (!alive(avatarWindow) || !dragContext) return;
    const dx = (Number(point.x) || 0) - dragContext.startX;
    const dy = (Number(point.y) || 0) - dragContext.startY;
    avatarWindow.setPosition(Math.round(dragContext.winX + dx), Math.round(dragContext.winY + dy));
  });

  ipcMain.on('avatar:drag-end', () => {
    if (!alive(avatarWindow)) return;
    dragContext = null;
    const [x, y] = avatarWindow.getPosition();
    store.patch({ avatar: { x, y } });
  });

  ipcMain.handle('avatar:resize', (event, payload = {}) => {
    if (!alive(avatarWindow)) return null;
    const [w, h] = avatarWindow.getSize();
    const aspect = Number(payload.aspect) > 0 ? Number(payload.aspect) : h / w || AVATAR_ASPECT_HEAD;

    let width;
    if (Number(payload.w) > 0) width = Number(payload.w);
    else width = w * (Number(payload.deltaY) > 0 ? 0.94 : 1.06);

    width = Math.round(clampNumber(width, AVATAR_MIN_W, AVATAR_MAX_W, w));
    const height = Math.round(width * aspect);

    const hasX = Number.isFinite(Number(payload.x));
    const hasY = Number.isFinite(Number(payload.y));
    if (hasX || hasY) {
      const [cx, cy] = avatarWindow.getPosition();
      avatarWindow.setBounds({
        x: hasX ? Math.round(Number(payload.x)) : cx,
        y: hasY ? Math.round(Number(payload.y)) : cy,
        width,
        height
      }, false);
    } else {
      avatarWindow.setSize(width, height, false);
    }

    const [x, y] = avatarWindow.getPosition();
    store.patch({ avatar: { width, height, x, y } });
    return { width, height, x, y };
  });

  ipcMain.handle('avatar:reposition', () => recenterAvatar());

  ipcMain.handle('avatar:set-opacity', (event, value) => {
    const opacity = clampNumber(value, 0.2, 1, 1);
    if (alive(avatarWindow)) avatarWindow.setOpacity(opacity);
    store.patch({ avatar: { opacity } });
    return opacity;
  });

  /* ---------------- Réglages : déplacement / taille ---------------- */
  ipcMain.on('settings:drag-start', (event, point = {}) => {
    if (!alive(settingsWindow)) return;
    const [x, y] = settingsWindow.getPosition();
    dragContext = { winX: x, winY: y, startX: Number(point.x) || 0, startY: Number(point.y) || 0 };
  });

  ipcMain.on('settings:drag-move', (event, point = {}) => {
    if (!alive(settingsWindow) || !dragContext) return;
    const dx = (Number(point.x) || 0) - dragContext.startX;
    const dy = (Number(point.y) || 0) - dragContext.startY;
    settingsWindow.setPosition(Math.round(dragContext.winX + dx), Math.round(dragContext.winY + dy));
  });

  ipcMain.on('settings:drag-end', () => {
    if (!alive(settingsWindow) || !dragContext) {
      dragContext = null;
      return;
    }
    dragContext = null;
    const [x, y] = settingsWindow.getPosition();
    const [width, height] = settingsWindow.getSize();
    store.patch({ settings: { x, y, width, height } });
  });

  ipcMain.handle('settings:resize', (event, size = {}) => {
    if (!alive(settingsWindow)) return null;
    const [w, h] = settingsWindow.getSize();
    const width = Math.round(Math.max(SETTINGS_MIN.width, Number(size.w) || w));
    const height = Math.round(Math.max(SETTINGS_MIN.height, Number(size.h) || h));
    settingsWindow.setSize(width, height, false);
    store.patch({ settings: { width, height } });
    return { width, height };
  });

  ipcMain.handle('settings:toggle', (event, visible) => toggleSettingsWindow(visible));
  ipcMain.handle('settings:close', () => {
    if (alive(settingsWindow)) settingsWindow.hide();
    return false;
  });

  /* ---------------- Menu contextuel de l'avatar ---------------- */
  ipcMain.on('app:menu', (event) => {
    const menu = Menu.buildFromTemplate([
      { label: 'Arrêt d’urgence', accelerator: SHORTCUT_STOP, click: () => emergencyStop('menu') },
      {
        label: eyesRef.isSharing() ? 'Arrêter le partage d’écran' : 'Partager l’écran avec Sarra…',
        accelerator: SHORTCUT_EYES,
        click: () => toggleEyes('menu')
      },
      { type: 'separator' },
      {
        label: 'Dossier des rapports',
        click: () => {
          try { fs.mkdirSync(mains.reportsDir, { recursive: true }); } catch (_) { /* le dossier peut déjà exister */ }
          void shell.openPath(mains.reportsDir);
        }
      },
      { label: 'Applications autorisées…', click: () => shell.showItemInFolder(mains.appsFile) },
      { type: 'separator' },
      { label: 'Réglages…', accelerator: SHORTCUT_TOGGLE_SETTINGS, click: () => toggleSettingsWindow(true) },
      { label: 'Recentrer l’avatar', click: () => recenterAvatar() },
      { type: 'separator' },
      { label: 'Recharger l’avatar', click: () => alive(avatarWindow) && avatarWindow.reload() },
      { label: 'Masquer l’avatar', click: () => alive(avatarWindow) && avatarWindow.hide() },
      { type: 'separator' },
      { label: 'Quitter Sarra', accelerator: SHORTCUT_QUIT, click: () => quitApp() }
    ]);
    menu.popup({ window: BrowserWindow.fromWebContents(event.sender) || undefined });
  });

  ipcMain.handle('avatar:recenter', () => recenterAvatar());

  /* ---------------- TTS ---------------- */
  // `sendSync` : l'app lit `DESKTOP.voices` de façon synchrone au chargement.
  ipcMain.on('tts:voices-sync', (event) => {
    event.returnValue = (tts && tts.voices.length ? tts.voices : store.state.tts.voices || []).slice();
  });

  ipcMain.on('tts:speak', (event, payload = {}) => {
    if (!tts || !tts.available) {
      // Mode silencieux : on répond quand même `end` pour ne pas bloquer le lipsync.
      setTimeout(() => broadcast('tts:event', { id: payload.id, type: 'end', charIndex: 0 }), 120);
      return;
    }
    tts.speak(payload);
  });

  ipcMain.on('tts:stop', () => tts && tts.stop());

  ipcMain.handle('tts:restart', () => {
    startTts();
    return tts ? tts.getStatus() : ttsStatus;
  });
  ipcMain.handle('tts:status', () => (tts ? tts.getStatus() : ttsStatus));

  // Voix en ligne (Gemini/Edge/ElevenLabs) : non implémenté ici, l'app retombe
  // Synthèse vocale unifiée (`free-voice-api` : POST /v1/audio/speech) si clé unifiée configurée
  ipcMain.handle('shell:open-external', async (event, targetUrl) => {
    const res = await broker.request({ tool: 'open_url', args: { url: String(targetUrl || '').trim() } }, { source: 'ui' });
    return res.ok ? { ok: true } : { ok: false, error: res.error || 'URL invalide' };
  });

  const modelTestLogPath = path.join(ROOT, 'model-test.log');
  try {
    if (!fs.existsSync(modelTestLogPath)) {
      fs.writeFileSync(modelTestLogPath, `[${new Date().toISOString()}] Journal des tests de modèles Sarra initialisé.\n\n`, 'utf8');
    }
  } catch { /* noop */ }

  ipcMain.handle('log:append-model-test', (event, line) => {
    try {
      fs.appendFileSync(modelTestLogPath, `${String(line || '').trim()}\n\n`, 'utf8');
      return { ok: true, path: modelTestLogPath };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('stt:transcribe', async (event, payload = {}) => {
    const unifiedKey = String(payload.apiKey || store.state.unifiedApiKey || '').trim();
    if (!unifiedKey) return { ok: false, error: 'Clé API unifiée absente.' };
    const base = unifiedApi.normalizeBaseUrl(payload.baseUrl || store.state.unifiedApiUrl);
    try {
      const res = await fetch(`${base}/v1/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${unifiedKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: payload.audioBase64 || '',
          mimeType: payload.mimeType || 'audio/webm',
          language: payload.language || 'fr',
        }),
        signal: AbortSignal.timeout(22000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data?.error?.message || `HTTP ${res.status}` };
      return { ok: true, text: String(data?.text || '').trim() };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tts:audio', async (event, payload = {}) => {
    const unifiedKey = String(payload.apiKey || store.state.unifiedApiKey || '').trim();
    if (unifiedKey) {
      const chosenModel = payload.model || (store.state.engines && store.state.engines.model) || '';
      const chosenVoice = payload.voice || (store.state.engines && store.state.engines.voiceName) || '';
      const res = await unifiedApi.synthesizeSpeech({
        apiKey: unifiedKey,
        baseUrl: payload.baseUrl || store.state.unifiedApiUrl,
        text: payload.text || payload.input || '',
        voice: chosenVoice || undefined,
        model: chosenModel && chosenModel !== 'auto' ? chosenModel : undefined
      });
      if (res.ok) return res;
      console.warn('[unified-tts] ⚠️', res.error);
      return { ok: false, error: res.error || 'Échec synthèse vocale unifiée.' };
    }
    return {
      ok: false,
      error: "Voix en ligne indisponible : renseignez votre Clé API Unifiée (free-voice-api) dans les réglages, ou utilisez la voix Windows locale."
    };
  });

  /* ---------------- Broker d'outils ---------------- */
  // Un jeton envoyé depuis l'interface est ignoré : seule la confirmation native en crée un.
  ipcMain.handle('tools:invoke', async (event, payload = {}) => {
    const res = await broker.request({ tool: payload && payload.tool, args: payload && payload.args }, { source: 'ipc' });
    return broker.forModel(res);
  });
  ipcMain.handle('tools:stop', () => emergencyStop('interface'));
  ipcMain.handle('eyes:start', async (event, payload = {}) => {
    const seconds = Number(payload && payload.seconds);
    const res = await broker.request({ tool: 'share_screen', args: Number.isFinite(seconds) ? { seconds } : {} }, { source: 'ipc' });
    return uiResult(res);
  });
  ipcMain.handle('eyes:stop', () => eyesRef.stopShare('interface'));
  ipcMain.handle('eyes:status', () => (eyes ? eyes.status() : { state: 'blind', sharing: false }));
  ipcMain.handle('tools:status', () => broker.status());
  ipcMain.handle('tools:journal', (event, count) => journal.tail(Math.min(200, Math.max(1, Number(count) || 50))));

  /* ---------------- Module Type Text (saisie dans le champ actif) ---------------- */
  ipcMain.handle('keyboard:type', async (event, payload = {}) => {
    // Seul `text` est lu : `pressEnter` n'existe plus. Niveau 2 : confirmation native avant toute saisie.
    const res = await broker.request({ tool: 'type_text', args: { text: payload && payload.text } }, { source: 'ipc' });
    return uiResult(res);
  });

  /* ---------------- Vision Proxy & Screen Vision Module (ON/OFF) ---------------- */
  ipcMain.handle('screen:status', () => screenVision.getStatus());
  ipcMain.handle('screen:set-enabled', (event, flag) => {
    const res = screenVision.setEnabled(Boolean(flag));
    broadcast('screen:status', res);
    return res;
  });
  // Plus de capture brute vers l'interface : l'image ne quitte pas le processus principal (étape « yeux » à venir).
  ipcMain.handle('screen:capture', async () => ({
    ok: false,
    error: "Capture directe désactivée : utilisez l'outil see_screen (confirmation requise)."
  }));
  ipcMain.handle('screen:analyze', async (event, payload = {}) => {
    const question = String((payload && payload.prompt) || '').slice(0, 300);
    const res = await broker.request({ tool: 'see_screen', args: question ? { question } : {} }, { source: 'ipc' });
    return res.ok ? { ok: true, text: res.result && res.result.text } : uiResult(res);
  });

  ipcMain.handle('vision:analyze', async (event, payload = {}) => {
    try {
      const state = store.state;
      const result = await gemini.generateVisionReply({
        state,
        image: payload.image,
        mimeType: payload.mimeType || 'image/jpeg',
        prompt: payload.prompt
      });
      return { ok: true, text: result.text };
    } catch (error) {
      console.error("Vision proxy error:", error);
      return { ok: false, error: error.message || 'Vision analysis failed' };
    }
  });

  /* ---------------- IA : Clé Unifiée / Gemini / Groq (+ screen-vision & type-text) ---------------- */
  ipcMain.handle('ai:generate', async (event, payload = {}) => {
    broker.newSequence();
    try {
      const promptText = String(payload.prompt || '').trim();
      // Commande directe d'écriture dans le champ actif ("écris ...", "tape ...")
      const typeMatch = promptText.match(/^(?:sarra[,:\s]+)?(?:écris|ecris|tape|dicte)\s+(.+)$/i);
      if (typeMatch && typeMatch[1]) {
        const toType = typeMatch[1].replace(/\s+dans le champ.*$/i, '').trim();
        if (toType) {
          const typed = uiResult(await broker.request({ tool: 'type_text', args: { text: toType } }, { source: 'chat' }));
          const replyText = typed.ok
            ? "Texte envoyé au champ actif, je ne peux pas vérifier le résultat."
            : typed.declined
              ? "D'accord, je n'écris rien."
              : `Impossible d'écrire : ${typed.error}`;
          store.addExchange(promptText, replyText);
          broadcast('chat:exchange', { prompt: promptText, reply: replyText, ts: Date.now() });
          return { ok: true, text: replyText, provider: 'type-text', model: 'local' };
        }
      }

      let result = null;
      const hasUnifiedKey = Boolean(String(store.state.unifiedApiKey || '').trim());
      const hasGeminiKey = isUsableKey(store.state.geminiApiKey);
      // Plus de capture automatique : l'écran n'est joint que si le message le demande explicitement.
      const wantsScreen = payload.includeScreen === true && (!hasUnifiedKey || hasGeminiKey);
      if (wantsScreen) {
        try {
          journal.record({ tool: 'capture_chat', level: 1, result: 'envoyé', detail: 'capture demandée par le message (includeScreen)', source: 'chat' });
          const cap = await screenVision.capturePrimaryScreen();
          if (cap.ok) {
            const visionRes = await gemini.generateVisionReply({
              state: store.state,
              image: cap.image,
              mimeType: cap.mimeType,
              prompt: payload.prompt
            });
            result = {
              text: visionRes.text,
              provider: 'gemini-vision',
              model: (store.state.engines && store.state.engines.visionModel) || 'gemini-3.5-flash',
              screenAttached: true
            };
          }
        } catch (visionErr) {
          logError('ai:generate:screen-vision', visionErr);
        }
      }

      if (!result) {
        const unifiedKey = String(store.state.unifiedApiKey || '').trim();
        const useUnified = payload.provider === 'unified'
          || (unifiedKey && store.state.engines && store.state.engines.reasoning === 'unified');
        if (useUnified && unifiedKey) {
          try {
            result = await unifiedApi.generateChat({
              apiKey: unifiedKey,
              baseUrl: store.state.unifiedApiUrl,
              model: payload.model || (store.state.engines && store.state.engines.model),
              prompt: payload.prompt,
              directive: payload.directive || store.state.coreDirectives,
              history: Array.isArray(payload.history)
                ? payload.history
                : store.recentMessages(Math.min(6, (store.state.engines && store.state.engines.contextExchanges) || 6)),
              temperature: (store.state.engines && store.state.engines.temperature) ?? 0.85
            });
          } catch (unifiedErr) {
            if (!isUsableKey(store.state.geminiApiKey)) throw unifiedErr;
            console.warn('[unified-chat] ⚠️ bascule Gemini:', unifiedErr.message);
          }
        }
      }

      if (!result) {
        result = await gemini.generateResponse({
          provider: payload.provider,
          apiKey: String(payload.key || '').trim() || undefined,
          model: payload.model,
          prompt: payload.prompt,
          directive: payload.directive,
          history: Array.isArray(payload.history) ? payload.history : null,
          state: store.state
        });
      }

      // Mémoire persistante : chaque échange rejoint state.json
      store.addExchange(payload.prompt, result.text);
      broadcast('chat:exchange', { prompt: payload.prompt, reply: result.text, ts: Date.now() });

      return {
        ok: true,
        text: result.text,
        provider: result.provider || payload.provider || 'gemini',
        model: result.model,
        latencyMs: result.latencyMs || null,
        memoryTurns: Math.min(10, Math.ceil(store.state.chatHistory.length / 2))
      };
    } catch (err) {
      logError('ai:generate', err);
      return { ok: false, error: err.message, status: err.status || null, code: err.code || null };
    }
  });

  ipcMain.handle('ai:test-key', async (event, payload = {}) => {
    const provider = payload.provider === 'unified'
      ? 'unified'
      : (payload.provider === 'groq' ? 'groq' : 'gemini');
    const key = String(payload.key || '').trim();
    if (!key) return { ok: false, message: 'Clé absente.' };
    try {
      if (provider === 'unified') {
        return await unifiedApi.testUnifiedKey({
          apiKey: key,
          baseUrl: payload.baseUrl || store.state.unifiedApiUrl
        });
      }
      if (provider === 'groq') {
        const res = await gemini.callGroq({ apiKey: key, state: { engines: { model: gemini.GROQ_DEFAULT_MODEL } }, userMessage: 'Ping' });
        return { ok: true, message: `Groq accessible (${res.model}).` };
      }
      const res = await gemini.testConnection({ apiKey: key });
      return { ok: true, message: `Gemini accessible (${res.model}) en ${res.latencyMs} ms.` };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

  /* ---------------- VRM : retour de chargement ---------------- */
  ipcMain.on('vrm:result', (event, result = {}) => {
    if (!result || typeof result !== 'object') return;
    defaultVrmReported = true;
    if (result.ok) console.log(`[vrm] ${result.name} chargé dans l'avatar`);
    else console.warn(`[vrm] échec (${result.name}) : ${result.error}`);
    // La fenêtre Réglages affiche le résultat de son propre import
    sendTo(settingsWindow, 'vrm:load-result', result);
    sendTo(avatarWindow, 'vrm:status', { ok: result.ok === true, name: result.name, error: result.error || null });
  });

  ipcMain.on('avatar:startup-status', (event, state) => {
    if (!alive(avatarWindow) || event.sender !== avatarWindow.webContents) return;
    if (state === 'complete' || state === 'error' || state === 'missing') {
      avatarStartupState = state;
      showAvatarAfterStartup();
    }
  });

  /* ---------------- Gemini Live (conversation directe) ---------------- */
  ipcMain.handle('live:start', async (event, payload = {}) => {
    if (!liveManager) return { ok: false, error: 'Gestionnaire Gemini Live indisponible.' };

    const key = String(payload.key || '').trim() || (isUsableKey(store.state.geminiApiKey) ? String(store.state.geminiApiKey).trim() : '');
    if (!key) {
      return { ok: false, error: "Clé API Gemini manquante : renseignez-la dans les Réglages (Ctrl+Shift+K)." };
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    const owner = event.sender.id;

    const instruction = composeLiveInstruction({
      apps: mains.apps.list(),
      appInstruction: payload.instruction,
      state: store.state,
      exchanges: (store.state.engines && store.state.engines.contextExchanges) || 10
    });

    // Les premiers événements (`ready`) peuvent arriver avant que `start()` ne
    // rende son sessionId : le tampon local les capture quand même.
    const turnBuffer = { owner, input: '', output: [] };

    const result = await liveManager.start({
      key,
      model: payload.model,
      voice: payload.voice || (store.state.engines && store.state.engines.voiceName) || undefined,
      instruction,
      owner,
      emit: (liveEvent) => {
        // Annonces de fin de tâche : elles attendent que la voix se taise.
        if (liveEvent.type === 'audio' || liveEvent.type === 'text' || liveEvent.type === 'input-text') announcer.noteActivity();
        if (liveEvent.type === 'turn-complete') announcer.noteTurnComplete();

        // 0) Outils du broker (`type_text`, `see_screen`, mains API) : le modèle n'a aucun autre canal vers les mains et les yeux.
        if (liveEvent.type === 'tool-call' && broker.isModelTool(liveEvent.name)) {
          console.log(`[broker] outil demandé par le modèle : ${liveEvent.name}`);
          void broker.request({ tool: liveEvent.name, args: liveEvent.args }, { source: 'live' }).then((res) => {
            liveManager.sendToolResponse(liveEvent.sessionId, liveEvent.toolCallId, liveEvent.name, broker.forModel(res));
          });
          return;
        }

        // 1) relais vers la fenêtre demandeuse
        liveEmitTo(win, liveEvent);

        // 2) mémoire persistante : on assemble le tour à partir des transcriptions
        const session = liveSessions.get(liveEvent.sessionId) || turnBuffer;
        if (liveEvent.type === 'input-text' && liveEvent.finished && liveEvent.text) {
          session.input = liveEvent.text;
          broker.newSequence();
          handleEyesIntent(matchEyesIntent(liveEvent.text));
        }
        if (liveEvent.type === 'text' && liveEvent.text) {
          session.output = session.output || [];
          session.output.push(liveEvent.text);
        }
        if (liveEvent.type === 'turn-complete') commitLiveTurn(liveEvent.sessionId, session);
        if (liveEvent.type === 'closed') {
          if (session.screenTimer) {
            clearInterval(session.screenTimer);
            session.screenTimer = null;
          }
          commitLiveTurn(liveEvent.sessionId, session, true);
          liveSessions.delete(liveEvent.sessionId);
          if (liveEvent.sessionId === activeLiveSessionId) {
            activeLiveSessionId = null;
            eyesRef.stopShare('session vocale fermée');
            announcer.dropAll();
          }
        }
      }
    });

    if (result && result.ok) {
      liveSessions.set(result.sessionId, turnBuffer);
      activeLiveSessionId = result.sessionId;
      console.log(`[live] session ${result.sessionId} (${result.model}/${result.voice})`);
    }
    return result;
  });

  ipcMain.on('live:stop', (event, payload = {}) => {
    if (!liveManager) return;
    eyesRef.stopShare('conversation vocale arrêtée');
    if (payload.sessionId) {
      commitLiveTurn(payload.sessionId, null, true);
      liveSessions.delete(payload.sessionId);
      liveManager.stop(payload.sessionId);
    } else {
      liveManager.stopOwner(event.sender.id);
      for (const [sessionId, session] of liveSessions) {
        if (session.owner === event.sender.id) {
          commitLiveTurn(sessionId, null, true);
          liveSessions.delete(sessionId);
        }
      }
    }
  });

  ipcMain.on('live:audio', (event, payload = {}) => {
    if (!liveManager || !payload.sessionId) return;
    liveManager.sendAudio(payload.sessionId, payload.data, payload.mimeType);
  });

  ipcMain.on('live:audio-end', (event, payload = {}) => {
    if (!liveManager || !payload.sessionId) return;
    liveManager.sendAudioEnd(payload.sessionId);
  });

  ipcMain.on('live:text', (event, payload = {}) => {
    if (!liveManager || !payload.sessionId) return;
    liveManager.sendText(payload.sessionId, payload.text);
  });

  ipcMain.on('live:tool-response', (event, payload = {}) => {
    if (!liveManager || !payload.sessionId) return;
    liveManager.sendToolResponse(payload.sessionId, payload.toolCallId, payload.name, payload.response);
  });

  ipcMain.handle('live:status', () => ({
    sessions: Array.from(liveSessions.keys()),
    available: Boolean(liveManager)
  }));

  /* ---------------- État / onboarding ---------------- */
  const fullStateFor = (event) => {
    const isSettings = alive(settingsWindow) && event.sender === settingsWindow.webContents;
    return isSettings ? store.state : store.redacted();
  };

  /* ---------------- Auto-sync Clé API Unifiée depuis free-voice-api (127.0.0.1:3000) ---------------- */
  async function syncUnifiedKeyFromRouter() {
    try {
      const base = unifiedApi.normalizeBaseUrl(store.state.unifiedApiUrl);
      // Le jeton local ne part que vers un routeur de cette machine, jamais vers une URL distante.
      if (!unifiedApi.isLoopbackUrl(base)) return;
      const localToken = unifiedApi.readRouterLocalToken();
      if (!localToken) return; // routeur pas encore démarré (ou ancienne version sans jeton)
      const res = await fetch(`${base}/api/auto-key`, {
        headers: { 'x-sarra-local-token': localToken },
        signal: AbortSignal.timeout(2500)
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (data && data.ok && data.key && data.key !== store.state.unifiedApiKey) {
        store.patch({
          unifiedApiKey: data.key,
          unifiedApiUrl: data.baseUrl || base,
          engines: { reasoning: 'unified', voice: 'unified' }
        });
        console.log(`[unified-api] 🔐 Clé API unifiée synchronisée automatiquement depuis ${base} (${(data.providers || []).length} IA actives)`);
        broadcast('state:updated', store.redacted());
      }
    } catch { /* free-voice-api pas encore démarré */ }
  }
  void syncUnifiedKeyFromRouter();
  setTimeout(() => { void syncUnifiedKeyFromRouter(); }, 3500);

  ipcMain.handle('state:get', (event) => fullStateFor(event));

  ipcMain.handle('state:save', (event, patch) => {
    store.patch(sanitizePatch(patch));
    broadcast('state:updated', store.redacted());
    return currentStateView(event);
  });

  ipcMain.handle('state:save-defaults', async (event, patch = {}) => {
    store.patch(sanitizePatch(patch), { persist: false });
    const complete = hasRequiredOnboardingFields(store.state);
    if (complete) store.patch({ onboardingCompleted: true }, { persist: false });
    await store.saveNow();

    const payload = {
      ok: true,
      statePath: store.filePath,
      savedAt: store.state.updatedAt,
      onboardingCompleted: store.state.onboardingCompleted,
      missing: missingOnboardingFields(store.state)
    };
    broadcast('state:saved', payload);
    broadcast('state:updated', store.redacted());
    broadcast('onboarding:completed', { ok: complete });
    return payload;
  });

  function currentStateView(event) {
    return fullStateFor(event);
  }

  ipcMain.handle('onboarding:status', () => onboardingPayload());

  ipcMain.handle('onboarding:complete', async () => {
    if (!hasRequiredOnboardingFields(store.state)) {
      return { ok: false, missing: missingOnboardingFields(store.state) };
    }
    store.patch({ onboardingCompleted: true }, { persist: false });
    await store.saveNow();
    broadcast('onboarding:completed', { ok: true });
    return { ok: true };
  });

  ipcMain.handle('history:get', (event, limit = 200) =>
    store.state.chatHistory.slice(-Math.round(clampNumber(limit, 1, 400, 200)))
  );

  ipcMain.handle('history:clear', async () => {
    store.clearHistory();
    await store.saveNow();
    broadcast('history:cleared', { ok: true });
    return { ok: true };
  });

  /* ---------------- Application ---------------- */
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    statePath: store.filePath,
    baseUrl,
    appUrl: appUrl(),
    tts: tts ? tts.getStatus() : ttsStatus,
    shortcuts: {
      toggleSettings: SHORTCUT_TOGGLE_SETTINGS,
      interactiveLock: SHORTCUT_INTERACTIVE_LOCK,
      quit: SHORTCUT_QUIT,
      stop: SHORTCUT_STOP,
      eyes: SHORTCUT_EYES
    }
  }));

  ipcMain.handle('app:open-external', async (event, url) => {
    const res = await broker.request({ tool: 'open_url', args: { url: typeof url === 'string' ? url : '' } }, { source: 'ui' });
    return res.ok === true;
  });

  ipcMain.handle('app:quit', () => {
    quitApp();
    return true;
  });

  ipcMain.handle('app:reload', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.reload();
    return true;
  });
}

/* -------------------------------------------------------------------------- */
/* Raccourcis globaux                                                         */
/* -------------------------------------------------------------------------- */

function registerShortcuts() {
  const register = (accelerator, handler, label) => {
    try {
      const ok = globalShortcut.register(accelerator, handler);
      if (!ok) console.warn(`[shortcut] ${label} (${accelerator}) déjà utilisé par une autre application`);
      return ok;
    } catch (err) {
      logError(`shortcut:${label}`, err);
      return false;
    }
  };

  // Tâche 3 : Ctrl+Shift+K affiche/masque les réglages (toggle)
  register(SHORTCUT_TOGGLE_SETTINGS, () => toggleSettingsWindow(), 'settings');
  register(SHORTCUT_INTERACTIVE_LOCK, () => {
    clickThrough.interactiveLocked = !clickThrough.interactiveLocked;
    applyIgnoreMouseEvents(!clickThrough.interactiveLocked, { force: true });
    broadcast('click-through:locked', clickThrough.interactiveLocked);
  }, 'interactive');
  register(SHORTCUT_QUIT, () => quitApp(), 'quit');
  register(SHORTCUT_STOP, () => emergencyStop('raccourci'), 'stop');
  register(SHORTCUT_EYES, () => toggleEyes('shortcut'), 'eyes');
}

function quitApp() {
  isQuitting = true;
  eyesRef.stopShare('fermeture de Sarra');
  app.quit();
}

/* -------------------------------------------------------------------------- */
/* Cycle de vie                                                               */
/* -------------------------------------------------------------------------- */

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    toggleSettingsWindow(true);
  });

  app.on('browser-window-created', (_ev, win) => {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
        event.preventDefault();
        // Version installée : DevTools coupées, sauf demande explicite (SARRA_DEVTOOLS=1).
        if (!isDev && process.env.SARRA_DEVTOOLS !== '1') return;
        if (win.webContents.isDevToolsOpened()) win.webContents.closeDevTools();
        else win.webContents.openDevTools({ mode: 'detach' });
      }
    });
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    createSplashWindow();

    // Micro (getUserMedia dans l'iframe) : audio seulement, pages de l'origine locale seulement.
    const permissions = createPermissionPolicy({ getBaseUrl: () => baseUrl });
    session.defaultSession.setPermissionRequestHandler(permissions.request);
    session.defaultSession.setPermissionCheckHandler(permissions.check);

    // Une fenêtre qui porte le pont `preload` ne doit jamais afficher une page distante.
    app.on('web-contents-created', (_event, contents) => {
      contents.on('will-attach-webview', (ev) => ev.preventDefault());
      contents.on('will-navigate', (ev, url) => {
        if (sameOrigin(url, baseUrl)) return;
        ev.preventDefault();
        if (/^https?:\/\//i.test(url)) void broker.request({ tool: 'open_url', args: { url } }, { source: 'ui' });
      });
    });

    store.load();

    try {
      await startServer();
    } catch (err) {
      logError('server', err);
      closeSplashWindow();
      dialog.showErrorBox('Sarra', `Impossible de démarrer le serveur local : ${err.message}`);
      app.quit();
      return;
    }

    registerIpc();
    initLive();

    createAvatarWindow();
    createSettingsWindow();  // créée mais `show: false`
    startHitTestWatcher();
    startTts();
    registerShortcuts();

    runOnboardingIfNeeded();

    app.on('activate', () => {
      if (!alive(avatarWindow)) createAvatarWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    closeSplashWindow();
    stopHitTestWatcher();
    stopTts();
    if (liveManager) {
      for (const sessionId of Array.from(liveSessions.keys())) commitLiveTurn(sessionId, null, true);
      try {
        liveManager.closeAll();
      } catch (_) {
        /* ignore */
      }
      liveManager = null;
    }
    if (server) {
      try {
        server.close();
      } catch (_) {
        /* ignore */
      }
      server = null;
    }
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') quitApp();
  });
}

module.exports = { sanitizePatch, missingOnboardingFields };
