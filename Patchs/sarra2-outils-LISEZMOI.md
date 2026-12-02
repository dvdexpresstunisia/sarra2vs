# Outils de développement de Sarra

Tout est en Node (aucune dépendance). Seul `git` doit être installé.

## Une seule commande de contrôle

    npm test            (ou : node scripts/test.mjs)

Trois étapes : syntaxe de tous les fichiers JS, recherche de clés/fichiers interdits, puis tous les tests.
`--rapide` saute les tests des outils eux-mêmes (`scripts/tests`), `--seulement=syntaxe,secrets,tests` choisit les étapes.
Un script de navigateur qui n'est pas du JS pur ? Ajoute son chemin dans `scripts/syntax-ignore.txt`.

## Appliquer les patchs sans risque

Première fois seulement, depuis le dossier `sarra2` :

    git apply ..\sarra2-outils-dev.patch
    node scripts\apply-patches.mjs init

`init` crée le dépôt git, sauvegarde ton dossier tel quel et reconnaît les patchs déjà appliqués.
Ensuite (`scripts\patchs.cmd` est un raccourci de `node scripts\apply-patches.mjs`) :

    patchs status                     où en est-on
    patchs appliquer --a-blanc        essai complet dans une copie jetable, ton dossier n'est pas touché
    patchs appliquer                  applique les patchs manquants, dans l'ordre
    patchs retour                     annule le dernier patch (ou : retour --avant NOM)

Pour chaque patch : sauvegarde git de ton état, vérification, application, tests. Si une étape échoue,
le dossier revient exactement comme avant. Tes fichiers ignorés (`state.json`, `.env*`) ne sont jamais touchés.

Les `.patch` sont cherchés dans `Patchs\` puis dans le dossier parent. Deux versions différentes du même nom : refus.
Un patch dont le fichier a changé depuis son application est signalé (`retour --avant NOM`, puis `appliquer`).
Un fichier **vide** qui bloque la création d'un dossier (ex. `desktop\lib\broker`) : `appliquer --supprimer-vides`.
Fins de ligne Windows (CRLF) tolérées. Ordre personnalisé : fichier `ORDRE.txt` à côté des patchs.

## Garde-fou anti-clés (hook git)

`init` branche `scripts/hooks/pre-commit`. Il refuse un commit qui contient une clé (`AIza…`, `sk-…`, jetons…),
un fichier interdit (`state.json`, `.env*`, `keys.json`, `*.log`, `*.pem`…), un fichier de plus de 50 Mo
(`SARRA_MAX_FILE_MB`) ou un JS qui ne compile pas. Faux positif sur une clé : ajoute `secret-scan:ignore`
en commentaire sur la ligne. `SARRA_PRECOMMIT_TESTS=1` lance aussi les tests au commit.

## Surveillance (à lancer de temps en temps, ou à planifier)

| Commande | Rôle |
|---|---|
| `node scripts\audit-journal.mjs [--depuis 24h] [--ecrire]` | Lit le journal des actions de Sarra : action N2 sans confirmation, N3 exécuté, secret dans le journal, rafales, erreurs en masse, refus répétés du modèle. Code de sortie 0 / 1 (avertissement) / 2 (grave) / 3 (journal introuvable). Le journal est cherché dans `%APPDATA%\sarra-desktop\journal\` ; sinon `--journal CHEMIN`. |
| `node scripts\deps-watch.mjs [--ecrire]` | `npm outdated` + `npm audit` pour `desktop` et `free-voice-api` (réseau nécessaire, `npm install` fait avant). |
| `node scripts\check-package.mjs [--liste fichiers.txt]` | Vérifie que le paquet Electron n'embarque ni tests, ni `state.json`, ni `.env`, ni journaux, et que les `extraResources` existent. `--liste` contrôle aussi le contenu réel : `npx @electron/asar list app.asar > fichiers.txt`. |

`npm test` affiche le résultat du contrôle du paquet en simple avertissement. Le patch `sarra2-paquet.patch`
ajoute les exclusions manquantes dans `desktop\package.json` (`!tests/**`, `!.env*`, `!**/*.log`) ; `appliquer` le prend en dernier.

Planifier l'audit chaque nuit (Windows, une fois) :

    schtasks /Create /SC DAILY /ST 03:30 /TN "Sarra audit" /TR "node D:\claude-avatar\sarra2\scripts\audit-journal.mjs --ecrire"

Le rapport est écrit à côté du journal (`audit-AAAA-MM-JJ.txt`). Même principe pour `deps-watch.mjs --ecrire` chaque semaine (`/SC WEEKLY`).

`.github/workflows/ci.yml` lance `npm test` et le contrôle du paquet sous Windows et Linux à chaque envoi sur GitHub ;
il ne sert à rien tant que le projet n'y est pas. Le test de démarrage d'Electron n'existe pas encore (le mode `--smoke` du script
`desktop:smoke` n'est pas implémenté dans `main.js`).
