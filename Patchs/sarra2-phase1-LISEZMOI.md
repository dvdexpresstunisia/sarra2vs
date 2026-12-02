# sarra2 — phase 1 : le broker d'outils (cahier V2.2, §3, §4 et §10 étape 1)

Fichier de correctifs : `sarra2-phase1-broker.patch`. À appliquer **après** `sarra2-phase0.patch`. Le cahier V2.2 demande de vérifier les quatre critères de la phase 0 sur votre PC avant d'ouvrir cette étape.

## Appliquer et vérifier

Depuis le dossier `sarra2` :

```
git apply --check ..\sarra2-phase1-broker.patch
git apply ..\sarra2-phase1-broker.patch
node --test desktop/tests/broker.test.cjs desktop/tests/phase0.test.cjs
node --test free-voice-api/tests/local-token.test.cjs
```

62 tests au total, sans Electron. Chaque protection a été cassée volontairement pour vérifier que les tests échouent.

## Ce que fait le broker

Tout passe par un point unique, `desktop/lib/broker/`. Le niveau de risque est fixé dans le code de l'outil, jamais par le modèle.

| Niveau | Comportement |
|---|---|
| 1 | Exécuté tout de suite, notification visible (sauf clic de l'utilisateur lui-même), une ligne de journal. |
| 2 | Boîte de dialogue native du processus principal, avec l'aperçu exact de l'action. Un clic crée un jeton à usage unique lié à l'action. Le jeton expire en 60 s. |
| 3 | Refusé et journalisé, même si le modèle le demande. |

Les arguments sont validés par un schéma strict : un argument inconnu (par exemple `pressEnter`) fait refuser l'appel. Une séquence de niveau 2 compte 3 actions au maximum ; elle repart à zéro à chaque nouveau message ou tour de parole, ou après une minute d'inactivité.

## Les trois critères du §10, étape « broker »

| Critère | Où c'est vérifié |
|---|---|
| Un appel de niveau 2 sans jeton est refusé et journalisé | Tests « critère 1 » : sans jeton, jeton inventé, jeton glissé par le modèle dans `request()`. |
| Un jeton ne sert qu'une fois et pour une seule action | Tests « critère 2 » : rejeu, autre action, jeton expiré. Un jeton présenté pour une autre action est brûlé. |
| Le raccourci d'arrêt coupe les tâches en cours et tout partage d'écran | Tests « critère 3 » : tâches de fond annulées, confirmation fermée, jetons révoqués, coupures enregistrées (la capture d'écran est éteinte). |

## Branchements dans l'application

- `type_text` (niveau 2) et `see_screen` (niveau 2) passent par le broker, depuis le Live, le chat et l'interface. Plus aucun appel direct à la saisie clavier.
- `open_url` (niveau 1) remplace les trois appels directs à `shell.openExternal`. Seules les adresses http(s) sont acceptées, sans identifiant. Les adresses locales ou privées (127.x, 192.168.x, 169.254.x, localhost…) sont refusées quand la demande vient du modèle ; le bouton des réglages qui ouvre le tableau de bord de Free Voice API (127.0.0.1:3000) garde ce droit. Cet outil n'est pas encore proposé au modèle.
- Arrêt d'urgence : **Ctrl+Maj+X**, ou « Arrêt d'urgence » en tête du menu de l'avatar. Il annule les tâches, ferme la confirmation en cours, révoque les jetons, éteint la capture d'écran et coupe la voix.
- Journal : `journal\sarra-journal.log` dans le dossier de données de l'application (userData), une ligne par action : heure, niveau, outil, résultat, détail, origine. Ni texte saisi, ni image, ni clé (les clés, jetons et blocs base64 sont masqués). Rotation à 1 Mo.
- Nouveaux canaux pour l'interface : `invokeTool`, `stopAllTools`, `getToolsStatus`, `getActionJournal`, et l'événement `broker:event`. Aucun bouton ne les utilise encore.

## Décisions que j'ai prises (faciles à changer)

- `see_screen` est en niveau 2 pour l'instant : le modèle pouvait regarder l'écran sans rien demander. Chaque regard demande un clic. Le module « yeux » (prochaine étape) le remplacera par une capture armée par l'utilisateur, en niveau 1.
- `screen:capture` ne renvoie plus d'image à l'interface (aucun appelant dans le dépôt). `screen:analyze` passe par `see_screen`.
- `lib/typing-guard.js` (garde provisoire de la phase 0) n'est plus utilisé. Vous pouvez le supprimer avec son bloc de tests.

## Ce qui n'est PAS fait

- Les yeux (étape suivante) et les outils `web_search`, `write_report`, `open_app`, `focus_window` (étape « mains API »).
- Un vrai bouton d'arrêt toujours visible : il y a le raccourci et l'entrée de menu. Le bouton flottant demande de toucher à l'interface de l'avatar.
- La capture envoyée avec un message du chat (`includeScreen: true`) reste hors broker : l'utilisateur la demande explicitement, elle est journalisée, mais sans clic de confirmation.
- CSP, three.js local, `sandbox: true` : toujours dans la liste de la phase 0.

## À vérifier sur votre PC (non testé sous Electron)

- La boîte de confirmation se ferme bien quand vous appuyez sur Ctrl+Maj+X pendant qu'elle est ouverte (option `signal`, documentée par Electron ; elle ne fonctionne pas sans fenêtre parente sur macOS, ce qui ne vous concerne pas).
- Ctrl+Maj+X n'est pas déjà pris par une autre application (un avertissement apparaît dans la console sinon).
- Les notifications Windows des actions de niveau 1.
- Le cas Live de bout en bout : demander à Sarra d'écrire un texte, refuser, puis accepter ; vérifier que la fenêtre cible reprend le focus avant le collage.
