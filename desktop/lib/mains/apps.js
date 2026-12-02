'use strict';

/**
 * apps.js — lancer une application de la liste blanche et la mettre au premier plan (cahier V2.2, §6).
 *
 *  open   : child_process.spawn sur le chemin FIXE de l'entrée, sans argument, sans shell, détaché.
 *  focus  : PowerShell avec un script CONSTANT (-EncodedCommand). Le nom du processus et le titre de fenêtre viennent
 *           de la liste blanche et passent par des variables d'environnement, jamais par le texte du script.
 *           Le script vérifie lui-même que la fenêtre est bien au premier plan : le résultat est donc vérifié.
 *
 * Rien ici ne reçoit de texte du modèle : les fonctions prennent une ENTRÉE de la liste blanche déjà résolue.
 */

const fs = require('fs');
const childProcess = require('child_process');

const SPAWN_WAIT_MS = 2000;
const FOCUS_TIMEOUT_MS = 10000;

const FOCUS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$proc = $env:SARRA_FOCUS_PROCESS',
  '$title = $env:SARRA_FOCUS_TITLE',
  "if (-not $proc -or $proc -notmatch '^[A-Za-z0-9._ -]{1,64}$') { Write-Output 'INVALID'; exit 0 }",
  "Add-Type -Namespace SarraWin -Name Native -MemberDefinition @'",
  '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
  '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);',
  '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  "'@",
  '$pattern = $null',
  "if ($title) { $pattern = '*' + [System.Management.Automation.WildcardPattern]::Escape($title) + '*' }",
  '$target = Get-Process | Where-Object {',
  '  $_.MainWindowHandle -ne [IntPtr]::Zero -and ($_.ProcessName -eq $proc -or ($pattern -and $_.MainWindowTitle -like $pattern))',
  '} | Select-Object -First 1',
  "if (-not $target) { Write-Output 'NOT_RUNNING'; exit 0 }",
  '$h = $target.MainWindowHandle',
  'if ([SarraWin.Native]::IsIconic($h)) { [void][SarraWin.Native]::ShowWindowAsync($h, 9); Start-Sleep -Milliseconds 150 }',
  '$ws = New-Object -ComObject WScript.Shell',
  '[void]$ws.AppActivate([int]$target.Id)',
  'Start-Sleep -Milliseconds 250',
  "if ([SarraWin.Native]::GetForegroundWindow() -eq $h) { Write-Output 'FOCUSED' } else { Write-Output 'NOT_FOREGROUND' }"
].join('\n');

function createAppController({
  spawnFn = childProcess.spawn,
  execFileFn = childProcess.execFile,
  statFn = (p) => fs.promises.stat(p),
  platform = process.platform,
  spawnWaitMs = SPAWN_WAIT_MS,
  focusTimeoutMs = FOCUS_TIMEOUT_MS,
  baseEnv = process.env
} = {}) {
  /** @param {{id:string,label:string,path:string}} entry entrée de la liste blanche */
  async function open(entry) {
    if (!entry || typeof entry.path !== 'string') return { ok: false, error: 'Application inconnue.' };
    if (platform !== 'win32') return { ok: false, error: 'Le lancement d\'applications est prévu pour Windows.' };
    try {
      const stat = await statFn(entry.path);
      if (!stat.isFile()) return { ok: false, error: `« ${entry.label} » : le chemin configuré n'est pas un fichier.` };
    } catch (_) {
      return { ok: false, error: `« ${entry.label} » est introuvable au chemin configuré dans la liste.` };
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      let child;
      try {
        child = spawnFn(entry.path, [], { detached: true, stdio: 'ignore', shell: false, windowsHide: false });
      } catch (error) {
        resolve({ ok: false, error: `Lancement impossible : ${error && error.message ? error.message : 'erreur'}` });
        return;
      }
      const timer = setTimeout(() => done({ ok: true, label: entry.label }), spawnWaitMs);
      child.once('error', (error) => done({ ok: false, error: `Lancement impossible : ${error && error.message ? error.message : 'erreur'}` }));
      child.once('spawn', () => {
        try { child.unref(); } catch (_) { /* déjà détaché */ }
        done({ ok: true, label: entry.label });
      });
    });
  }

  async function focus(entry) {
    if (!entry || typeof entry.process !== 'string') return { ok: false, error: 'Application inconnue.' };
    if (platform !== 'win32') return { ok: false, error: 'La mise au premier plan est prévue pour Windows.' };
    const encoded = Buffer.from(FOCUS_SCRIPT, 'utf16le').toString('base64');
    const env = { ...baseEnv, SARRA_FOCUS_PROCESS: entry.process, SARRA_FOCUS_TITLE: entry.windowTitle || '' };
    const output = await new Promise((resolve) => {
      try {
        execFileFn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
          { env, windowsHide: true, timeout: focusTimeoutMs, maxBuffer: 64 * 1024 },
          (error, stdout) => resolve({ error, stdout: String(stdout || '').trim() })
        );
      } catch (error) {
        resolve({ error, stdout: '' });
      }
    });
    if (output.error && !output.stdout) return { ok: false, error: 'La mise au premier plan a échoué (PowerShell indisponible ou trop lent).' };
    switch (output.stdout.split(/\r?\n/).pop()) {
      case 'FOCUSED': return { ok: true, label: entry.label, focused: true };
      case 'NOT_RUNNING': return { ok: false, error: `« ${entry.label} » n'est pas lancée (ou n'a pas de fenêtre). Utilise open_app d'abord.` };
      case 'NOT_FOREGROUND': return { ok: false, error: `Windows n'a pas mis « ${entry.label} » au premier plan. Dis à l'utilisateur de cliquer sur sa fenêtre.` };
      default: return { ok: false, error: 'Résultat inattendu de la mise au premier plan.' };
    }
  }

  return { open, focus };
}

module.exports = { createAppController, FOCUS_SCRIPT };
