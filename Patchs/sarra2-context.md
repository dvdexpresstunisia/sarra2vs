# context.md — Référence du projet sarra2

> Réécrit le 02/12/2026 à partir du code réel de `D:\claude-avatar\sarra2` et des patchs livrés dans `D:\claude-avatar\`.
> L'ancien contenu décrivait un autre projet (« Sarra-Final » : Express, Vite, faster-whisper, Piper). Il est conservé dans `context-sarra-final.md` si tu veux le garder.
> Chaque section dit ce qui est **dans ton dossier aujourd'hui** et ce qui **arrive avec les patchs** (marqué « patch »).

---

## 1. Ce qu'est sarra2

Une application Electron (`desktop/`) qui affiche **Sarra**, un avatar VRM 1.0 animé (lipsync, émotions) dans une fenêtre transparente toujours au premier plan. Elle parle avec la voix de Gemini Live, voit l'écran à la demande et, avec les patchs, agit sur le PC par des outils encadrés. À côté tourne **free-voice-api**, un routeur local qui met 17 fournisseurs d'IA vocale derrière un seul endpoint `/v1`.

```
┌──────────────────────────── desktop/ (Electron 40) ────────────────────────────┐
│ main.js          processus principal : fenêtres, IPC, raccourcis, serveur local   │
│ preload.js       pont IPC exposé à la page                                        │
│ shell.html       fenêtre de l'avatar        settings-panel.html   réglages        │
│ live.js          session Gemini Live (audio direct, appels d'outils)              │
│ lib/             gemini, state-store, unified-api, screen-vision, type-text,      │
│                  typing-guard, static-guard, tts-bridge, live-instruction         │
│ tts/tts_host.py  hôte vocal Python (voix locale)                                  │
│ patch : lib/csp.js, lib/broker/, lib/eyes/, lib/mains/                            │
└───────────────────────────────────────────────────────────────────────────────────┘
        │ sert la page « Sarra — avatar VRM & lipsync avancé.html » sur 127.0.0.1 (port libre)
        │ + audio/ (lipsync, headaudio) + avatar-core/ (rig, expressions, calibration) + sarra7.vrm
        ▼
┌─ free-voice-api/ (Node, 127.0.0.1:3000) ─────────────────────────────────────────┐
│ /v1/audio/speech · /v1/audio/transcriptions · /v1/chat/completions · /v1/models  │
│ /v1/providers · /api/* (clés chiffrées, usage, health, auto-key, simulate)       │
│ 17 fournisseurs dans data/providers.json (google-ai-studio, elevenlabs, cartesia,│
│ fish-audio, deepgram, azure, polly, hume, kokoro, piper, f5-tts…)                │
└───────────────────────────────────────────────────────────────────────────────────┘
```

Lancement : `start.bat` (ou `launch-sarra.vbs`) démarre `free-voice-api` en silence puis `desktop/launch.vbs`. L'option `start.bat web` vise un atelier web (`Sarra8_clone\demo`) qui n'existe pas dans ce dossier.

## 2. Ce qui marche aujourd'hui (dans le dossier)

| Domaine | Détail | Fichiers |
|---|---|---|
| Avatar | VRM 1.0 `sarra7.vrm`, lipsync par visèmes (headaudio), émotions, clignements, calibration auto/manuelle | `avatar-core/`, `audio/`, `settings-lipsync.js`, `settings-calibration.js` |
| Fenêtre | Transparente, sans bordure, toujours au premier plan, déplacement/redimensionnement, clics traversants (`set-ignore-mouse-events`), verrou interactif | `main.js`, `shell.html` |
| Voix | Gemini Live (`gemini-3.1-flash-live-preview`, repli `gemini-2.5-flash-native-audio-preview-09-2025`, voix Kore) ; TTS via `/v1/audio/speech` ; hôte Python local | `live.js`, `lib/unified-api.js`, `lib/tts-bridge.js` |
| Cerveau texte | Gemini, modèle par défaut `gemini-3.5-flash` | `lib/gemini.js` |
| Vue écran | Capture à la demande + analyse (« Qu'est-ce que tu vois ? »), interrupteur ON/OFF | `lib/screen-vision.js` |
| Saisie | « Écris… / Tape… » colle le texte au curseur, garde-fou anti-saisie | `lib/type-text.js`, `lib/typing-guard.js` |
| Réglages | `Ctrl+Maj+K` ouvre/ferme ; état dans `state.json` ; clés chiffrées (`enc:v1:`) ; historique | `settings-panel.html`, `lib/state-store.js` |
| Sécurité (phase 0) | Serveur statique qui refuse `state.json` et les chemins piégés (`static-guard`), jeton local pour `/api/auto-key`, aucune clé en clair, 10 messages sans capture d'écran partie | `lib/static-guard.js`, `free-voice-api/lib/local-token.js` |
| Routeur | Clé unifiée `fva_live_…`, failover, suivi d'usage, interface web sur `:3000` | `free-voice-api/` |

Raccourcis globaux : `Ctrl+Maj+K` réglages · `Ctrl+Maj+L` verrou interactif · `Ctrl+Maj+Q` quitter. Patch : `Ctrl+Maj+X` coupe tout (tâches, partage d'écran), `Ctrl+Maj+E` démarre le partage d'écran.

## 3. Ce qu'apportent les patchs (à appliquer dans l'ordre)

| Patch | Contenu | Tests |
|---|---|---|
| `sarra2-outils-dev` | `scripts/` : `npm test`, application des patchs avec retour arrière, hook anti-clés, audit du journal, veille des dépendances, contrôle du paquet, CI GitHub | 63 |
| `sarra2-phase0` | Garde-fous : clés chiffrées, `static-guard`, jeton local, `typing-guard`, `unified-api` durci | inclus dans les 131 |
| `sarra2-phase0b-fin` | CSP (`lib/csp.js`), three.js et three-vrm embarqués (plus de CDN), page de l'avatar durcie | idem |
| `sarra2-phase1-broker` | `lib/broker/` : tous les outils passent par un broker (N1 immédiat, N2 jeton à usage unique après clic, N3 refusé), journal, arrêt d'urgence | idem |
| `sarra2-phase1-yeux` | `lib/eyes/` : partage d'écran limité (10–120 s, 1 image/2 s, pastille visible), `see_screen`, `stop_screen_share` | idem |
| `sarra2-phase1-mains` | `lib/mains/` : `open_app`, `focus_window`, `open_url`, `web_search` (Gemini + Google Search), `write_report` (.md/.pdf dans `Documents\Sarra`) | idem |
| `sarra2-paquet` | Exclut tests, `.env*` et journaux du paquet Electron | — |

Chaîne vérifiée de bout en bout sur une copie de ton dossier : 131 tests du projet + 63 tests des outils, tous verts. Rien de tout cela n'est encore sur ton vrai dossier, sauf la phase 0.

### Règles du broker (après patchs)
- Un outil n'est exécuté que s'il est déclaré (`tools.js`) avec un schéma, un niveau, une limite de débit et une source autorisée (`live`, `ui`).
- Niveau 2 : fenêtre native de confirmation, jeton lié au hash (outil + arguments), valable 60 s, usage unique.
- Journal : `userData\journal\sarra-journal.log`, secrets masqués, jamais d'image ni de texte intégral.
- Applications ouvrables : liste blanche `userData\mains\apps.json` (Bloc-notes et Calculatrice par défaut). Rapports : un à la fois, 3 minutes maximum, sources obligatoires.
- Le modèle ne peut pas démarrer le partage d'écran : seul l'utilisateur (voix, `Ctrl+Maj+E`, menu) le fait.

## 4. Pièges connus de ce dossier

1. `desktop\lib\broker` est un **fichier vide** (0 octet) : il bloque le patch du broker. `appliquer --supprimer-vides` le retire.
2. `Patchs\` contient d'**anciennes versions** des patchs. Les bonnes sont dans `D:\claude-avatar\`. Le script d'application refuse deux versions différentes du même nom.
3. Les fichiers sont en fins de ligne Windows (CRLF) : les patchs passent avec `--ignore-whitespace`, le script le fait seul.
4. `package.json` (racine) cite `demo/`, `scripts/bench-avatar.mjs` et `Sarra8_clone` qui n'existent pas ; `desktop:smoke` lance `--smoke`, mode non implémenté dans `main.js`.
5. `sarra2` n'est pas un dépôt git tant que `init` n'a pas été lancé. Sauvegarde actuelle : `sarra2.rar` à la main.
6. Autre fichier à ne pas confondre : `CAHIER_DES_CHARGES_SARRA_V2.md` (ancienne v2.0 « locomotive & wagons »). Le cahier à jour est le Claude Doc V2.2.
7. Un outil externe (Cline) a produit un `context.md` décrivant un autre projet : ne pas lui faire confiance pour l'état du code.

## 5. Règles d'or

1. Ne pas modifier le lipsync (`audio/`, `avatar-core/natural-lipsync.js`, `facial-composer.js`) sans test d'écoute.
2. Fond transparent, fenêtre toujours au premier plan, pas de `nodeIntegration`.
3. **Aucune clé en clair** : ni dans `state.json`, ni dans le code, ni dans un journal. Le hook git refuse les clés et `state.json`.
4. Toute action sur le PC passe par le broker : jamais d'appel direct à `spawn`, au clavier ou à une capture depuis le modèle.
5. Les modifications de `main.js`, `preload.js` et de la CSP passent par un patch relu et testé, appliqué avec `apply-patches.mjs`.
6. Une nouvelle option de réglage a une valeur par défaut prudente (désactivé, niveau 2).
7. Un patch qui rend `npm test` rouge est annulé automatiquement ; on ne force pas.

## 6. Commandes

```
npm test                                          syntaxe + secrets + paquet + tous les tests
node scripts\apply-patches.mjs init               une fois
node scripts\apply-patches.mjs status
node scripts\apply-patches.mjs appliquer --a-blanc [--supprimer-vides]
node scripts\apply-patches.mjs appliquer [--supprimer-vides]
node scripts\apply-patches.mjs retour [--avant NOM]
node scripts\audit-journal.mjs [--depuis 24h] [--ecrire]
node scripts\deps-watch.mjs
node scripts\check-package.mjs
```

## 7. Vérifications à faire sur le PC (non testables ici)

Démarrage d'Electron avec les patchs · pastille du partage d'écran · `Ctrl+Maj+E` et `Ctrl+Maj+X` · `focus_window` sur Bloc-notes et Calculatrice · mise en page du PDF de `write_report` · comportement du Live au-delà de 120 s avec vidéo · affichage des sources de Google Search (conditions d'utilisation).
