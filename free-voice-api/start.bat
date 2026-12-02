@echo off
chcp 65001 >nul 2>nul
title Free-IA-vocales-Apis
setlocal

cd /d "%~dp0"
set "PORT=3000"

echo.
echo  ================================================
echo   Free-IA-vocales-Apis - Routeur d'API vocales
echo   Les free tiers d'IA vocale derriere un seul /v1
echo  ================================================
echo.

:: --- Verification de Node.js ---
where node >nul 2>nul
if errorlevel 1 (
    echo  [ERREUR] Node.js n'est pas installe ou absent du PATH.
    echo  Telechargez-le sur https://nodejs.org puis relancez ce script.
    echo.
    pause
    exit /b 1
)

:: --- Verification de la version Node (>= 18) ---
for /f "tokens=1 delims=." %%v in ('node -v') do set "NODE_MAJOR=%%v"
set "NODE_MAJOR=%NODE_MAJOR:v=%"
if %NODE_MAJOR% LSS 18 (
    echo  [ERREUR] Node.js 18 ou superieur requis ^(version actuelle : %NODE_MAJOR%^).
    echo  Mettez a jour Node.js sur https://nodejs.org
    echo.
    pause
    exit /b 1
)

echo  [OK] Node.js detecte
echo  [OK] Demarrage du serveur sur le port %PORT% ...
echo.

:: --- Ouverture du navigateur apres 2 secondes ---
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:%PORT%/"

:: --- Lancement du serveur (Ctrl+C pour arreter) ---
node server.js
if errorlevel 1 (
    echo.
    echo  [ERREUR] Le serveur s'est arrete de facon inattendue.
    echo  Verifiez que le port %PORT% n'est pas deja utilise.
    pause
)

endlocal
