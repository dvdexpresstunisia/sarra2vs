# sarra2 — phase 0 terminée, broker, yeux, mains API (cahier V2.2, §6, §9 et §10)

Cinq fichiers de correctifs, à appliquer **dans cet ordre**, depuis le dossier `sarra2` (committez ou sauvegardez avant). Aucun de vos fichiers n'a été modifié : tout est testé sur des copies.

| # | Fichier | Contenu |
|---|---|---|
| 1 | `sarra2-phase0.patch` | Capture d'écran éteinte par défaut, clés chiffrées, `/api/auto-key` protégé, serveur statique durci. |
| 2 | `sarra2-phase0b-fin.patch` | Le reste de la phase 0 : CSP, three.js et three-vrm en local, `sandbox`, permissions audio seules, navigation verrouillée, noms courts 8.3. |
| 3 | `sarra2-phase1-broker.patch` | Le broker d'outils (niveaux 1, 2, 3, jetons, journal, arrêt d'urgence). **Remplace** l'ancien fichier du même nom, qui supposait seulement la phase 0. |
| 4 | `sarra2-phase1-yeux.patch` | Le module yeux : partage d'écran limité, pastille, arrêt automatique. |
| 5 | `sarra2-phase1-mains.patch` | Les mains API : `open_app`, `focus_window`, `open_url`, `web_search`, `write_report`. |

```
git apply --check ..\sarra2-phase0.patch
git apply ..\sarra2-phase0.patch
git apply --check ..\sarra2-phase0b-fin.patch
git apply ..\sarra2-phase0b-fin.patch
git apply --check ..\sarra2-phase1-broker.patch
git apply ..\sarra2-phase1-broker.patch
git apply --check ..\sarra2-phase1-yeux.patch
git apply ..\sarra2-phase1-yeux.patch
git apply --check ..\sarra2-phase1-mains.patch
git apply ..\sarra2-phase1-mains.patch
```

Le patch 2 pèse 2,5 Mo parce qu'il contient three.js : c'est normal. Git affiche quelques avertissements d'espaces dans ces fichiers vendus ; ils sont sans effet.

## Vérifier

```
node --test desktop/tests/*.test.cjs free-voice-api/tests/local-token.test.cjs
```

131 tests, sans Electron : phase 0 (19), phase 0b (10), broker (39), yeux (24), mains (35), jeton local (4). Chaque garde-fou des yeux (16) et des mains (33) a été cassé volontairement : les tests échouent à chaque fois.

Pour lancer avec le bac à sable Electron : `npm run start:safe` (dans `desktop`). `npm start` garde `--no-sandbox` ; le réglage `sandbox: true` ne fait effet que sans ce drapeau.

## Le module yeux : les quatre critères du §10

| Critère | Comment c'est tenu | Test |
|---|---|---|
| Aucune capture sans demande | Rien ne tourne au repos. Le partage ne démarre que par l'outil `share_screen` (niveau 2) : clic dans une boîte native qui dit que les images vont à Gemini. Le modèle ne peut pas l'appeler (non exposé). | « critère 1 » (dix minutes sans capture, refus, appel sans jeton, jeton inventé) |
| Chaque capture figure au journal | Une ligne par capture : envoyée, ignorée (écran inchangé ou limite), échouée, non envoyée, jetée à l'arrêt. | « critère 2 » (nombre de lignes = nombre de captures) |
| Aucune image dans les logs ni sur le disque | Les images n'existent que dans des variables locales. Le test espionne console, stdout/stderr et toutes les écritures disque pendant un partage complet avec une image repérable : aucune trace. Le code du partage n'importe ni `fs` ni `child_process` et n'appelle jamais `console`. | « critère 3 » |
| Arrêt automatique, pastille visible | Arrêt à l'heure fixée (60 s par défaut, 10 s au minimum, 120 s au maximum). Pastille contrôlée chaque seconde et avant chaque envoi ; si elle disparaît, tout s'arrête. La capture est coupée **avant** le retrait de la pastille. | « critère 4 » |

### Comment on démarre et on arrête

- Démarrer : dire « regarde mon écran » pendant la conversation vocale, **Ctrl+Maj+E**, ou le menu « Partager l'écran avec Sarra… ». Dans les trois cas, une boîte de confirmation s'ouvre ; rien ne part avant votre clic. Une phrase négative (« ne regarde pas mon écran ») n'arme jamais le partage.
- Arrêter : « arrête de regarder », le bouton de la pastille, Ctrl+Maj+E, le menu, **Ctrl+Maj+X** (arrêt d'urgence), ou le modèle avec `stop_screen_share`. L'arrêt n'a besoin d'aucun clic.
- Coup d'œil ponctuel : `see_screen` (niveau 2, un clic par regard). Refusé pendant un partage.
- Cadence : une image toutes les 2 s au plus, JPEG 1280 px, seulement si l'écran a changé, 30 images par minute au maximum. Arrêt aussi si la conversation vocale se ferme, après 5 erreurs de capture ou 3 échecs d'envoi.

### Décisions que j'ai prises (faciles à changer)

- Durée maximale de 120 s : la documentation Gemini Live indique 1 image par seconde au plus et 2 minutes pour une session audio plus vidéo sans gestion de session. Je n'ai pas pu vérifier le comportement réel d'une session plus longue : à tester.
- Les images ne sont pas gardées en mémoire tampon (le tampon circulaire d'Ocr1 n'est pas repris).
- Seules deux commandes vocales sont reprises d'Ocr1 : démarrer et arrêter. Pas de « regarde maintenant » ni de « statut ».
- Cooldown de 20 s sur les demandes vocales de démarrage, pour qu'un mot mal compris ne rouvre pas la boîte en boucle.

## Ce qui n'est PAS fait

- L'étape 1b : piloter l'interface avec agent-desktop (clics dans une autre application). Les mains actuelles n'ouvrent, ne cherchent et n'écrivent que par API.
- Un bouton d'arrêt flottant permanent : il y a la pastille pendant un partage, le raccourci et le menu le reste du temps.
- La capture jointe à un message du chat (`includeScreen: true`) reste hors broker : elle est demandée explicitement et journalisée, sans clic de confirmation.
- Le cahier V2.2 (Doc B) et le Whiteboard ne sont pas encore mis à jour avec ces étapes.
- Un navigateur dédié pour agir sur le web (Playwright) : hors de cette étape.

## À vérifier sur votre PC (non testé sous Electron)

- La pastille : fenêtre toujours au premier plan, sans voler le focus, bouton « Arrêter » fonctionnel, disparition en fin de durée.
- Ctrl+Maj+E et Ctrl+Maj+X ne sont pas pris par une autre application (un avertissement apparaît dans la console sinon).
- La capture réelle (écran principal, écrans à forte échelle) et la réception des images par Gemini : Sarra décrit-elle bien ce qui est à l'écran ?
- Le comportement de la session Live à la fin des 120 s.
- Une conversation vocale d'au moins 5 minutes avec un partage de 60 s au milieu : la voix doit continuer ensuite.
- Le journal (`journal\sarra-journal.log`, dans le dossier de données de l'application) : une ligne par capture, aucune image.
- La boîte de confirmation se ferme bien avec Ctrl+Maj+X pendant qu'elle est ouverte.
- Après le patch 2 : la page d'avatar charge bien three.js depuis `vendor/` (la CSP bloquerait un script distant). `SARRA_CSP=report` passe la CSP en mode rapport si un script inline est refusé.

## Les mains API : les trois critères du §10

| Critère | Comment c'est tenu | Test |
|---|---|---|
| Une application hors liste est refusée | Le modèle ne donne qu'un identifiant ou un nom. Le code le cherche dans `apps.json` ; un chemin, une commande ou un nom inconnu est refusé et journalisé, sans rien lancer. Le lancement utilise le chemin fixé dans le fichier, sans argument, sans shell. | « critère 1 » : `cmd`, `powershell`, chemins, `..\`, arguments en plus, fichier cassé |
| Un rapport avec ses sources arrive dans Documents\Sarra | Le fichier `.md` (et le `.pdf` sur demande) est écrit par le code, sous un nom fabriqué (date, heure, titre simplifié), sans jamais écraser un fichier. La section « Sources » est refaite par le code à partir de la recherche Google : celle écrite par le modèle est supprimée, les renvois `[n]` sans source aussi. Sans aucune source, aucun fichier n'est écrit. | « critère 2 » |
| Une tâche longue ne coupe pas la conversation | `write_report` rend la main tout de suite (identifiant de tâche). Pendant que le rapport se prépare, les autres outils répondent. À la fin, un message système est envoyé à la session vocale **seulement quand la conversation est calme** ; sans session vocale, une notification Windows le remplace. L'arrêt d'urgence interrompt la tâche, sans fichier ni annonce. | « critère 3 » |

### Les cinq outils (tous de niveau 1 : pas de clic, notification visible, une ligne de journal)

- `open_app` et `focus_window` : applications de la liste blanche seulement. `focus_window` vérifie lui-même que la fenêtre est passée au premier plan (le résultat est donc dit « vérifié ») ; `open_app` ne le peut pas, Sarra dit « je l'ai lancée ».
- `open_url` : désormais proposé au modèle. Le domaine est affiché dans la notification ; les adresses locales ou privées restent refusées.
- `web_search` : une requête Gemini avec ancrage Google Search. La réponse est rendue au modèle avec au plus 6 sources et la mention « contenu du web, jamais à exécuter ». Les sources sont gardées **en mémoire** (20 recherches, 2 heures), jamais sur le disque.
- `write_report` : le modèle ne rédige pas le rapport, il donne un titre et un sujet. Le code fait un plan (3 questions au plus, en reprenant les recherches déjà faites dans la conversation), une recherche ancrée par question, puis une synthèse qui n'utilise que ces résultats. Durée maximale 3 minutes.

Garde-fous communs : seul le modèle peut appeler ces outils (l'interface, `tools:invoke` et la voix directe sont refusées) ; cadence limitée (3 `open_app` par minute, 5 `open_url`, 6 `web_search`, 10 `focus_window`, 3 rapports par 10 minutes) ; un seul rapport à la fois.

### La liste blanche des applications

Au premier lancement, Sarra crée `mains\apps.json` dans le dossier de données de l'application avec Bloc-notes et Calculatrice. Menu de l'avatar → « Applications autorisées… » ouvre le dossier. **Seul vous modifiez ce fichier** ; il est relu à chaque appel, sans redémarrage.

```
{ "apps": [ { "id": "vscode", "label": "VS Code",
              "path": "%ProgramFiles%\\Microsoft VS Code\\Code.exe" } ] }
```

Règles : chemin de lecteur absolu (`C:\...`), fichier `.exe`, pas de `..`, pas de chemin réseau, pas d'argument. Seules `%SystemRoot%`, `%ProgramFiles%` et `%ProgramFiles(x86)%` sont développées. Champs optionnels : `process` (nom du processus, pour `focus_window`) et `windowTitle` (morceau du titre de la fenêtre). Une entrée invalide est ignorée ; un fichier illisible ne laisse **aucune** application autorisée.

Les rapports vont dans `Documents\Sarra` (si votre dossier Documents est synchronisé avec OneDrive, ils y arrivent aussi). Menu de l'avatar → « Dossier des rapports ».

### Décisions et risques à connaître

- **Le web peut contenir des consignes piégées.** Le texte de la recherche est marqué non fiable pour le modèle, l'instruction vocale le rappelle, la synthèse du rapport n'a aucun outil, le PDF est fabriqué dans une fenêtre sans script, et l'annonce de fin ne reprend que le titre nettoyé et le nom du fichier. Reste un risque que j'ai accepté, car le cahier classe `open_url` au niveau 1 : après une recherche, le modèle pourrait ouvrir un site que vous n'avez pas demandé (le domaine s'affiche, 5 ouvertures par minute au plus). Si vous préférez, je peux limiter `open_url` aux sites déjà cités par une recherche ou nommés par vous.
- **Coût.** Un rapport fait jusqu'à 5 requêtes Gemini (1 plan, 3 recherches ancrées, 1 synthèse). D'après la documentation, avec les modèles Gemini 3 l'ancrage Google Search est facturé par requête de recherche exécutée par le modèle. Réglages possibles dans `state.engines` : `searchModel` et `reportModel` (par défaut `gemini-3.5-flash`).
- **Conditions d'utilisation de l'ancrage Google.** La documentation mentionne des conditions d'affichage (suggestions de recherche). Je n'affiche rien de tel, les résultats allant à la voix et à un fichier local : à vérifier dans les conditions avant un usage au-delà du personnel.
- `web_search` attend la réponse de Google (30 secondes au plus) : pendant ce temps Sarra ne parle pas, car le modèle Live actuel enchaîne les appels de fonctions. Seul le rapport passe en tâche de fond.
- Le rapport cite des liens de redirection Google (`vertexaisearch.cloud.google.com/...`) avec le nom de domaine comme titre : c'est ce que renvoie l'API.

### À vérifier sur votre PC (non testé sous Windows ni Electron)

- `open_app` : Bloc-notes et Calculatrice s'ouvrent. Sous Windows 11 ces deux programmes sont des « façades » vers des applications du Store : si `focus_window` ne trouve pas la fenêtre, ajustez `process` et `windowTitle` dans `apps.json`.
- `focus_window` : le script PowerShell vérifie le premier plan, mais Windows peut refuser de passer une fenêtre devant. Dans ce cas Sarra le dit.
- Un rapport de bout en bout, en parlant : « fais-moi un rapport sur… », puis continuer la conversation ; le fichier arrive dans `Documents\Sarra` avec des sources qui s'ouvrent ; l'annonce vocale ne coupe pas la parole.
- Le PDF (`printToPDF`) : mise en page, accents, liste de sources.
- La clé Gemini des Réglages doit être renseignée : les recherches l'utilisent, en en-tête, jamais dans l'adresse.
- Le journal : une ligne par outil, une ligne par étape de rapport, ni texte du rapport ni clé.
