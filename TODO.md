# sarra2 — to-do list (02/12/2026)

## Fait

**Conformité (phases 0 et 0b)**
- [x] Clés chiffrées dans `state.json`, plus aucune clé en clair
- [x] `/api/auto-key` protégé par jeton local
- [x] Serveur statique durci (`state.json` et chemins piégés refusés)
- [x] CSP et three.js / three-vrm embarqués (plus de CDN)
- [x] Phase 0 appliquée sur ton dossier

**Étape 1 — écrite et testée en patchs (131 tests), appliquée le 02/12/2026 (194 tests verts avec ceux des outils)**
- [x] Broker : niveaux N1/N2/N3, jeton à usage unique, journal, arrêt d'urgence
- [x] Yeux : partage d'écran limité, `see_screen`, pastille, négation vocale
- [x] Mains (API) : `open_app`, `focus_window`, `open_url`, `web_search`, `write_report`

**Outillage**
- [x] `npm test` unique (syntaxe, secrets, paquet, tests)
- [x] Application des patchs avec sauvegarde git, essai à blanc, retour arrière
- [x] Hook anti-clés et fichiers interdits
- [x] Audit du journal, veille des dépendances, contrôle du paquet, CI GitHub
- [x] Tests des outils : 63, mutations vérifiées

**Documents**
- [x] Cahier V2.2 (Claude Doc) + Whiteboard + état au 2 décembre dans le §10 du cahier
- [x] `context.md` réécrit (ce lot)

## À faire par toi, dans l'ordre

- [x] Nettoyer `sarra2\Patchs\` (anciennes versions) ; garder les patchs dans `D:\claude-avatar\`
- [x] `git apply ..\sarra2-outils-dev.patch`
- [x] `node scripts\apply-patches.mjs init`
- [x] `node scripts\apply-patches.mjs appliquer --a-blanc --supprimer-vides`, puis sans `--a-blanc`
- [x] Remplacer `context.md` par `sarra2-context.md` (ancien gardé en `context-sarra-final.md`)
- [ ] Lancer l'appli et passer la checklist PC :
  - [ ] démarrage d'Electron, aucune erreur de CSP dans la console
  - [ ] partage d'écran : pastille visible, arrêt à la durée fixée, `Ctrl+Maj+E` / `Ctrl+Maj+X`
  - [ ] « ne regarde pas mon écran » ne déclenche rien
  - [ ] `open_app` sur Bloc-notes et Calculatrice, refus d'une application hors liste
  - [ ] `focus_window` sous Windows
  - [ ] `write_report` : fichier `.md` et `.pdf` dans `Documents\Sarra`, sources présentes
  - [ ] Live au-delà de 120 s avec vidéo
- [ ] Ajouter tes vraies applications à `userData\mains\apps.json`
- [ ] Planifier l'audit nocturne (commande `schtasks` dans `sarra2-outils-LISEZMOI.md`)

## Reste à développer

**Court terme (corrections)**
- [ ] Implémenter le mode `--smoke` d'Electron (démarrer, charger la page, quitter) pour la CI
- [ ] Nettoyer le `package.json` racine : `demo`, `bench:avatar`, `Sarra8_clone` n'existent pas
- [ ] Tester les outils (`scripts/`) sous Windows, hook compris
- [ ] Supprimer `model-test.log` et `start.log` du dossier (ils sont ignorés par git, mais traînent)
- [ ] Vérifier les conditions d'affichage des sources Google Search dans `web_search`

**Étape 1b**
- [ ] Mains : interface avec `agent-desktop` (UI Automation). Critères : essai réel sur deux applications de la liste blanche, instantané puis action N2 validée par un clic, séquence de plus de 3 actions refusée, application hors liste non pilotée

**Étape 2**
- [ ] Coder (étape A) : profils d'agent avec liste d'outils fermée
- [ ] Petits Sarra : profils créés par formulaire, budget par profil, test « un profil ne peut pas appeler un outil absent de sa liste »
- [ ] Cockpit : onglet dans le panneau, `/v1/state`

**Étape 3**
- [ ] Coder (étape B) : bac à sable sans réseau, accès limité au dossier du projet, limite de durée

**Qualité et documents**
- [ ] Mettre à jour le Whiteboard avec les phases terminées
- [ ] Mettre le projet sur GitHub (dépôt privé) pour activer la CI
- [ ] Revoir `'unsafe-inline'` dans la CSP (scripts en ligne de la page de l'avatar)
- [ ] Faire tourner la veille des dépendances une première fois (`npm install` d'abord) et traiter Electron 40 → suivant
