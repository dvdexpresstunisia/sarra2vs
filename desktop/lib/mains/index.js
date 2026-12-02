'use strict';

/**
 * Assemblage des « mains API » (cahier V2.2, §6 et §10 « 1 : mains (API) »).
 * Ce qui touche Electron (dossiers, fenêtre PDF) est injecté par main.js.
 */

const path = require('path');
const { createAppAllowlist } = require('./allowlist');
const { createAppController } = require('./apps');
const { createSourceLedger } = require('./source-ledger');
const { createGroundedClient } = require('./grounded');
const { createWebSearch } = require('./web-search');
const { createReportStore } = require('./reports');
const { createPdfRenderer } = require('./pdf');
const { createReportTask } = require('./report-task');

function createMains({ userDataDir, documentsDir, getState, journal, BrowserWindow, fetchImpl, spawnFn, execFileFn, platform, env, logger = console, now } = {}) {
  const allowlist = createAppAllowlist({ file: userDataDir ? path.join(userDataDir, 'mains', 'apps.json') : null, env, logger });
  allowlist.ensureDefault();
  const controller = createAppController({ spawnFn, execFileFn, platform });
  const ledger = createSourceLedger({ now });
  const client = createGroundedClient({ fetchImpl, getState });
  const store = createReportStore({ dir: path.join(documentsDir, 'Sarra'), now });
  const pdf = createPdfRenderer({ BrowserWindow });
  const reportTask = createReportTask({ client, ledger, store, pdf, journal, now });
  const search = createWebSearch({ client, ledger });

  const apps = {
    list: () => allowlist.list(),
    resolve: (name) => allowlist.resolve(name),
    open: (entry) => controller.open(entry),
    focus: (entry) => controller.focus(entry)
  };
  const reports = { run: (job) => reportTask.run(job), isRunning: () => reportTask.isRunning(), dir: store.dir };
  return { apps, search, reports, allowlist, ledger, reportsDir: store.dir, appsFile: allowlist.file };
}

module.exports = { createMains };
