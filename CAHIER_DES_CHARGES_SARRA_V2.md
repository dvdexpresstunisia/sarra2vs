# 📄 CAHIER DES CHARGES : SARRA v2.0 (LOCOMOTIVE & WAGONS)

**Projet :** Sarra-Final (`sarra2/`)
**Version :** 2.0 (Perception, Action & Autonomie)
**Date :** 02/12/2026
**Architecte :** Karim

---

## 1. Diagnostic d'état réel (`sarra2/`)

| Module | Fichier existant | État réel | Ce qui reste à faire |
|---|---|---|---|
| **Yeux** | `lib/screen-vision.js` | ✅ **Déjà là** (ON/OFF + « Qu'est-ce que tu vois ? ») | Étendre l'analyse (VLM structuré, sortie JSON avec `bbox`) |
| **Mains — clavier** | `lib/type-text.js` | ✅ **Déjà là** (« Écris/Tape » au curseur, accents FR) | Rien |
| **Mains — clics/apps** | ❌ absent | À créer | `lib/computer-use.js` (clic, ouvrir, remplir, rapport) |
| **Routeur unifié** | `free-voice-api/` (`/v1`, 16 voix, clé `fva_live_…`) | ✅ **Déjà là** | Base parfaite pour les sous-Sarras |
| **Coder / Sandbox** | ❌ absent | À créer | `/v1/exec` dans le routeur |
| **Sous-Sarras** | ❌ absent | À créer | `agents.json` + routage dans `/v1/chat` |
| **Cockpit / Dashboard** | ❌ absent | À créer | Onglet panneau + `/v1/state` |

---

## 2. Architecture Cible

```text
┌───────────────────────────────────────────────────────────────────┐
│  sarra2/desktop/  (Electron — LOCOMOTIVE)                         │
│  ├─ main.js + preload.cjs  (⚠️ étendre IPC = à valider explicitement)│
│  ├─ lib/unified-api.js     → /v1/chat & /v1/audio/speech          │
│  ├─ lib/screen-vision.js   → YEUX (existant, à enrichir)          │
│  ├─ lib/type-text.js       → MAINS-clavier (existant)             │
│  ├─ lib/computer-use.js    → MAINS-clic/apps (NOUVEAU)            │
│  └─ settings-panel.html    → + onglet COCKPIT (NOUVEAU)           │
└───────────────────────────────────────────────────────────────────┘
                            ↓ HTTP loopback 127.0.0.1:3000
┌───────────────────────────────────────────────────────────────────┐
│  sarra2/free-voice-api/  (Routeur unifié — CERVEAU)               │
│  ├─ /v1/providers  (existant)                                     │
│  ├─ /v1/chat       (existant) → + ROUTAGE MULTI-AGENTS (NOUVEAU) │
│  ├─ /v1/audio/speech (existant) → audio intouchable               │
│  ├─ /v1/vision     (NOUVEAU) → capture + analyse VLM             │
│  ├─ /v1/exec       (NOUVEAU) → sandbox code                      │
│  └─ /v1/state      (NOUVEAU) → données cockpit (lecture seule)    │
└───────────────────────────────────────────────────────────────────┘

3. Spécifications par Module (Les Wagons)
MODULE 1 : LES YEUX (Vision structurée)
Objectif : Sarra capture l'écran à la demande et renvoie une carte des éléments cliquables.
Fichiers impactés : lib/screen-vision.js, free-voice-api/ (nouvel endpoint).
Endpoint /v1/vision : Reçoit le PNG, renvoie un JSON structuré :
json
  {
    "elements": [
      {"role": "button", "label": "Valider", "bbox": [x,y,w,h]},
      {"role": "input", "label": "Nom", "bbox": [x,y,w,h]}
    ],
    "summary": "Formulaire d'inscription ouvert"
  }
Règle : Vision à la demande uniquement (jamais en continu).
MODULE 2 : LES MAINS (Computer Use)
Objectif : Sarra ouvre des applications, clique, tape du texte et remplit des formulaires.
Fichiers impactés : lib/computer-use.js, preload.cjs, main.js.
Stack : robotjs (MIT) pour clic/tap/souris + bridge Python pywinauto pour lire l'UI Windows.
API exposée via IPC (window.sarraAPI) :
js
  openApp(name)        // ouvre une application
  click(x, y)          // clic (reçu des Yeux via bbox)
  fill(selector, txt)  // remplit un champ
  screenshot()         // re-vérifie l'action
Boucle Yeux↔Mains : Chaque click() déclenche un screenshot() de confirmation.
⚠️ Point de validation obligatoire : Nécessite d'ajouter des handlers IPC dans preload.cjs et main.js. (Respect de la règle d'or : validation explicite requise).
MODULE 3 : LE CODER (Sandbox d'exécution)
Objectif : Sarra génère des scripts (Python/JS) pour automatiser des tâches complexes et les exécute sans risque.
Fichiers impactés : free-voice-api/ (nouvel endpoint).
Endpoint /v1/exec :
Langages : Python + JS.
Isolation : Exécution via child_process dans un dossier temporaire sarra2/.sandbox/.
Garde-fou : Timeout dur (15s), whitelist de modules autorisés, pas d'accès réseau par défaut.
Flux : Prompt « Coder » → /v1/chat renvoie le code → /v1/exec l'exécute → résultat injecté dans la réponse vocale.
MODULE 4 : LES SOUS-SARRAS (Multi-Agents)
Objectif : La Sarra Boss délègue à des personnalités spécialisées sans multiplier les LLM.
Fichiers impactés : sarra2/agents.json, free-voice-api/ (modification /v1/chat).
Fichier agents.json :
json
  [
    {"id":"boss",      "name":"Sarra",        "tools":["vision","exec","agent"]},
    {"id":"researcher","name":"Sarra Recherche","tools":["vision"]},
    {"id":"writer",    "name":"Sarra Rédacteur","tools":["type-text"]},
    {"id":"operator",  "name":"Sarra Opératrice","tools":["computer-use"]}
  ]
Logique : Un seul cerveau (le routeur /v1/chat), plusieurs system prompts + tools par agent. La Boss route l'intention, l'agent agit, la Boss reformule. C'est toujours le même avatar VRM qui parle.
MODULE 5 : LE COCKPIT (Dashboard)
Objectif : Wagon n°1, en lecture seule. Affiche l'état de la locomotive.
Fichiers impactés : settings-panel.html (nouvel onglet), free-voice-api/ (nouvel endpoint).
Endpoint /v1/state : Renvoie quota voix restant, niveau actif, liste des agents/wagons on/off, journal d'audit, RAM/CPU.
UI : Onglet dans settings-panel.html (glassmorphism, cohérent avec les 6 onglets existants).
Fonction : Bouton "Exporter le journal" (JSON/CSV).
4. Règles d'Or (Application à sarra2/)
Règle existante
Impact sur le chantier v2.0
Audio/lipsync/renderer intouchables
✅ /v1/audio/speech et le VRM ne bougent pas. Vision/Mains/Code passent à côté.
Ne pas modifier main.js/preload.cjs sans validation
⚠️ Seule exception = les Mains (IPC clics). Validation explicite requise.
CSP / contextIsolation
✅ Tout passe par window.sarraAPI (IPC) et le routeur loopback 127.0.0.1:3000.
Clé unifiée fva_live_…
✅ C'est le point d'entrée unique de tous les nouveaux endpoints (/v1/vision, /v1/exec, /v1/state).
avatarMemory ≤ 10 échanges
✅ Le routage multi-agents réutilise cette mémoire, pas de duplication.
Nouvelle option persistée en localStorage
✅ État des wagons/agents = clés sarra_agents, sarra_vision, sarra_computer_use.
5. Plan d'Exécution (Sessions courtes)
Session A — Yeux structurés : Ajouter /v1/vision + sortie JSON bbox.
Session B — Mains : computer-use.js + patch IPC preload.cjs/main.js.
Session C — Boucle Yeux↔Mains : Clic + screenshot de confirmation.
Session D — Sous-Sarras : agents.json + routage dans /v1/chat.
Session E — Coder : /v1/exec sandbox.
Session F — Cockpit : /v1/state + onglet panneau.
6. Validation de Référence

bash
cd sarra2
sarra2\start.bat   (lance free-voice-api + overlay)

Contrôles attendus :
GET http://127.0.0.1:3000/v1/providers → liste des voix OK.
« Qu'est-ce que tu vois sur mon écran ? » → JSON structuré avec bbox.
« Ouvre le Bloc-notes » → openApp + screenshot de confirmation.
« Tape Bonjour » → texte au curseur, accents FR OK (type-text.js).
Console : 0 erreur JS, avatar VRM chargé, scene.background === null, renderer alpha:true, lipsync intact.