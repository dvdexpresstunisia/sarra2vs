# Cahier des charges — Sarra V2

**Projet :** Sarra-Final  
**Version du document :** 2.1 — cadrage fonctionnel et sécurité  
**Date :** 1 décembre 2026  
**Statut :** proposition à valider avant développement  
**Périmètre visé :** application Sarra de bureau, avatar VRM et assistance contrôlée de l’utilisateur

---

## 1. Résumé exécutif

Sarra V2 doit aider l’utilisateur à comprendre son écran et à réaliser quelques opérations de bureau **avec son accord et sous son contrôle**. L’application doit privilégier les outils déterministes et les interfaces d’accessibilité du système ; un modèle d’IA peut proposer une interprétation ou une action, mais ne constitue ni une autorité ni une preuve d’exécution.

La priorité est, dans cet ordre :

1. protéger l’utilisateur et ses données ;
2. garantir que toute action est autorisée, compréhensible et vérifiable ;
3. rendre l’assistance utile et prévisible ;
4. préserver l’avatar, la voix et le lipsync déjà présents ;
5. limiter coût, dépendance réseau et complexité opérationnelle.

**Décision de périmètre : aucune exécution de code généré par un LLM dans V2.** Aucun endpoint `/exec`, aucun terminal libre, aucune commande arbitraire. Une évolution future exigerait un cahier de sécurité distinct et une isolation au niveau système validée par des tests dédiés.

---

## 2. État de départ et prérequis de cadrage

Le cahier initial mentionne un dépôt `sarra2/`, des fichiers `lib/screen-vision.js`, `lib/type-text.js` et un `free-voice-api/`. Ces chemins et composants ne correspondent pas au dépôt actuellement ouvert (`sarra8`), qui contient notamment `main.js`, `preload.cjs`, `index.html`, `index.mjs` et `server.js`.

Avant tout chantier, le responsable technique doit confirmer le dépôt cible, la branche, le commit de référence et l’environnement de livraison. Le tableau ci-dessous est une **hypothèse de cible**, pas un état des lieux garanti.

| Domaine | État du dépôt actuellement inspecté | Décision V2 |
|---|---|---|
| Fenêtre Electron, preload, renderer | Présents (`main.js`, `preload.cjs`, `index.html`, `index.mjs`) | Préserver l’isolation et l’overlay ; inventorier les API avant extension |
| Avatar VRM et lipsync | Présents dans le renderer | Pas de refonte dans ce chantier |
| Backend local | `server.js`, loopback `127.0.0.1:3000` | Étendre seulement après spécification des contrats et contrôles d’accès |
| Vision / capture | Capture existante via IPC Electron et repli backend | Réutiliser et fiabiliser ; analyser uniquement à la demande |
| Actions système | Une action d’ouverture/recherche existe côté backend ; pas de contrôle général à supposer | Ajouter des outils étroits, pas une souris/clavier arbitraire |
| Clés fournisseur | Plusieurs valeurs peuvent être conservées en `localStorage` | Migrer vers un stockage de secrets adapté ; ne pas étendre ce modèle |
| Routeur `free-voice-api` | Non présent dans le dépôt inspecté | Dépendance externe à vérifier ; ne pas supposer qu’on peut lui ajouter des routes |
| Exécution de code | Pas de sandbox identifiée | Hors périmètre de V2 |

**Blocage technique connu sur cette base :** `node --check index.mjs` échoue dans `micTranscribeWav()` autour de la ligne 1247 (bloc de propriétés `method`/`headers` sans appel associé). La correction et la validation de la compilation sont un préalable distinct à la livraison, pas une fonctionnalité V2.

---

## 3. Objectifs, non-objectifs et principes

### 3.1 Objectifs

- Répondre à une demande explicite portant sur le contenu visible à l’écran.
- Permettre un petit ensemble d’actions de bureau compréhensibles et contrôlées.
- Donner à l’utilisateur une confirmation claire avant une action présentant un risque.
- Indiquer ce que Sarra a observé, ce qu’elle va faire, ce qu’elle a réellement pu vérifier et ce qui reste incertain.
- Fournir un panneau de statut qui n’expose que les informations nécessaires au diagnostic.

### 3.2 Hors périmètre V2

- Exécution de Python, JavaScript, shell ou code généré par le modèle.
- Prise de contrôle autonome et prolongée du poste.
- Envoi de messages, validation de paiement, achat, suppression de données, installation de logiciels, modification de sécurité ou toute action irréversible.
- Surveillance continue de l’écran ou enregistrement permanent du microphone.
- Agents autonomes capables de se déléguer des tâches ou d’ajouter leurs propres permissions.
- Prise en charge garantie de toutes les applications Windows.

### 3.3 Principes non négociables

1. **Consentement explicite :** aucune capture, transmission d’image ou action de contrôle ne doit surprendre l’utilisateur.
2. **Permissions minimales :** une fonction ne reçoit que les capacités nécessaires à sa tâche.
3. **Refus sûr :** si l’écran, la cible ou l’intention sont ambigus, Sarra n’agit pas et pose une question.
4. **Pas de confiance implicite dans le modèle :** le code valide les paramètres et l’autorisation indépendamment de la réponse IA.
5. **Traçabilité sans surveillance :** journal technique minimal, sans conserver par défaut images, secrets ou contenu intégral des conversations.
6. **Arrêt immédiat :** l’utilisateur peut interrompre la séquence à tout moment.

---

## 4. Utilisateurs et environnement cible

- Utilisateur principal : personne travaillant sur son propre poste et demandant une aide ponctuelle à Sarra.
- Plateforme initiale : application Electron sur Windows 11, sous une session utilisateur standard.
- Les opérations nécessitant des droits administrateur sont refusées ; Sarra ne demande pas d’élévation UAC pour contourner cette règle.
- Les services IA distants sont optionnels et soumis à la configuration du fournisseur, à sa disponibilité, à son coût et à la politique de données applicable.
- Les modalités macOS/Linux, plusieurs comptes Windows et postes gérés par une organisation restent à cadrer séparément.

---

## 5. Spécifications fonctionnelles

### F-01 — Capture et analyse d’écran (« Yeux »)

**But :** répondre à une demande explicite du type « Qu’est-ce qui est affiché ? ».

- Aucune capture en continu.
- La capture est déclenchée par une action volontaire de l’utilisateur ou une commande explicite reconnue dans l’interface.
- Avant tout premier envoi à un service distant, l’interface indique le fournisseur destinataire et demande le consentement. Un réglage mémorisé est possible, désactivé par défaut.
- L’image est traitée en mémoire, réduite à une taille plafonnée et supprimée dès que l’analyse est terminée. Le cache d’image est désactivé par défaut.
- Le résultat est une description destinée à l’utilisateur. Une détection d’éléments d’interface peut être fournie en complément, sans déclencher d’action à elle seule.
- Si la capture échoue, est vide, trop ancienne ou correspond à un écran non pris en charge, Sarra l’annonce et n’invente pas le contenu.

**Données minimales pour une cible d’interface :** rôle, libellé observable, rectangle, unité et repère des coordonnées, résolution/échelle de l’écran, horodatage de la capture et méthode de détection (accessibilité ou vision). L’API ne doit pas retourner seulement `[x,y,w,h]` sans décrire le repère.

**Règle :** une cible visuelle seule n’est jamais considérée comme une autorisation de cliquer.

### F-02 — Actions de bureau (« Mains »)

**But :** réaliser un ensemble restreint d’opérations à la demande.

**Actions candidates de V2, chacune à confirmer durant le prototype :**

- ouvrir une application explicitement autorisée par nom figurant dans une liste locale ;
- saisir du texte dans le champ actuellement ciblé, uniquement après aperçu du texte et confirmation ;
- cliquer un élément identifié par l’interface d’accessibilité lorsqu’il s’agit d’une action réversible et que l’utilisateur l’a confirmée ;
- ouvrir une URL HTTP(S) après affichage du domaine et confirmation.

Les noms d’applications ne sont pas des commandes shell. Les URL sont validées et les destinations locales, privées ou non autorisées sont refusées, sauf exception explicitement conçue et testée.

**Actions interdites en V2 :** envoyer un message/courriel, soumettre un formulaire engageant, effectuer une transaction, effacer ou écraser des données, modifier les paramètres de sécurité, gérer des identifiants, installer/lancer un binaire arbitraire, saisir un secret, contourner un contrôle d’accès.

**Règles d’interaction :**

- Afficher une phrase décrivant l’action exacte avant l’exécution ; demander une confirmation explicite pour chaque action.
- Ne jamais interpréter un silence comme un accord.
- Limiter une séquence à **3 actions consécutives au maximum** en V2 ; confirmer chaque action séparément.
- Vérifier que la fenêtre/cible n’a pas changé depuis l’observation. Si elle a changé, annuler et demander une nouvelle observation/confirmation.
- Après l’action, annoncer le résultat seulement si une vérification indépendante est disponible. Sinon dire clairement « action envoyée, résultat non vérifié ».
- Bouton/raccourci d’arrêt visible et disponible pendant toute action ; l’arrêt interrompt la séquence et ne lance pas d’étape supplémentaire.

**Ordre technique préféré :** interface d’accessibilité Windows/UI Automation, puis mécanisme ciblé et limité. Le clic par coordonnées est un dernier recours ; il exige affichage de la cible, confirmation et vérification de l’écran après l’action.

### F-03 — Profils d’assistance (« Sous-Sarras »)

En V2, « sous-Sarras » désigne des **profils d’instructions et de capacités**, pas des agents autonomes. Un profil peut choisir un ton, un domaine et un ensemble de fonctions parmi une liste prédéfinie.

- Pas de délégation récursive, de création de profil par le modèle, ni d’élévation de permissions.
- Les permissions proviennent de l’application et du consentement utilisateur, jamais d’un prompt ou d’un fichier `agents.json` modifié par le modèle.
- Les outils autorisés sont déclarés dans le code sous forme de schémas stricts avec validation des arguments.
- Une requête complexe reste limitée à un appel d’outil à la fois ; le résultat est présenté avant de poursuivre.

### F-04 — Cockpit de statut

Le cockpit est informatif et ne commande pas l’ordinateur.

Champs affichables : état des services, fournisseur/modèle sélectionné, microphone actif/coupé, vision activée/désactivée, profil actif, dernière erreur technique et version de l’application. CPU/RAM uniquement si le coût de mesure est négligeable et si la métrique est utile.

- Ne pas afficher les clés API, captures, contenu complet des conversations ou variables d’environnement.
- Ne pas affirmer un « quota restant » si le fournisseur ne fournit pas une mesure documentée et suffisamment à jour.
- Exporter un journal expurgé, avec aperçu et consentement ; protéger l’export CSV contre les cellules interprétées comme formules.
- Boutons de suppression des données locales et de réinitialisation des réglages clairement séparés.

### F-05 — Voix, avatar et mémoire

- Préserver le comportement, la qualité et les réglages existants de l’avatar, de la voix et du lipsync.
- Le microphone doit présenter son état sans ambiguïté et pouvoir être coupé immédiatement. Toute écoute au démarrage doit être explicitement activée par l’utilisateur et annoncée ; la valeur par défaut recommandée est **micro coupé**.
- Ne pas dupliquer la mémoire entre profils. La limite actuelle de 10 entrées maximum est conservée, avec contrôles pour consulter/effacer et désactiver.
- La réponse parlée doit annoncer brièvement une action en cours, une demande de confirmation ou une impossibilité ; elle ne doit pas présenter une action comme réussie sans retour vérifié.

---

## 6. Architecture cible et contrats

L’architecture doit rester indépendante d’un fournisseur IA particulier :

```text
Renderer (UI / avatar)
  ├─ affiche les intentions, confirmations et résultats
  ├─ aucune capacité Node arbitraire
  └─ aucune clé fournisseur en clair
       │ IPC typé et limité
Processus principal Electron / service local de confiance
  ├─ capture consentie, permissions, actions autorisées
  ├─ stockage des secrets via mécanisme système adapté
  ├─ validation stricte des requêtes et journal minimal
  └─ adaptateurs IA optionnels, sélectionnés explicitement
```

- Les appels IA qui utilisent une clé privée doivent être effectués hors du renderer ou via un mécanisme assurant que le secret n’est pas exposé au JavaScript de la page.
- Les handlers IPC sont nommés par capacité, valident tous les champs et n’exposent pas `exec`, le shell, `eval`, des chemins arbitraires ou un clic générique sans politique.
- Le backend local reste lié à `127.0.0.1`. CORS n’est pas considéré comme une authentification : prévoir un secret de session imprévisible, une validation d’origine/jeton et des défenses contre les requêtes intersites vers localhost.
- Limiter taille des images et textes, durée des requêtes, fréquence, concurrence et taille des réponses. Réponses d’erreur structurées, sans pile d’exécution ni secret.
- Le connecteur `free-voice-api` n’est retenu que si ses capacités, son contrat et sa politique de données sont documentés et confirmés. Ne pas lui attribuer des routes non vérifiées.

### Contrat d’action (conceptuel)

Toute demande d’action doit au minimum contenir :

```json
{
  "actionId": "identifiant-unique",
  "type": "open_app | type_text | click_accessible | open_url",
  "arguments": {},
  "userConfirmed": true,
  "observationId": "identifiant-de-capture-ou-null"
}
```

Le serveur/l’application doit valider le type, les arguments, la cible et la fraîcheur de l’observation. `userConfirmed: true` ne suffit pas à lui seul : l’application doit vérifier que la confirmation correspond à l’action exacte et à la requête active.

---

## 7. Sécurité, confidentialité et gestion des risques

| Risque | Mesure obligatoire V2 |
|---|---|
| Injection de prompt dans une page ou une image | Le contenu observé est une donnée non fiable ; il ne peut modifier les politiques ni accorder des permissions |
| Mauvaise cible visuelle / coordonnées périmées | Préférer UI Automation ; lier la cible à une observation ; ré-observer si fenêtre ou écran change |
| Action irréversible | Interdite en V2 ; liste d’actions à risque revue avant chaque ajout |
| Clé API exposée | Ne pas stocker de secret fournisseur dans `localStorage`, URL, renderer, logs ou exports |
| Appel réseau local non autorisé | Loopback, jeton de session imprévisible, validation origin/requête, absence de routes génériques |
| Captures contenant des données privées | Capture à la demande, consentement de transmission, traitement transitoire, pas de journal d’image par défaut |
| Boucle d’actions ou répétition | Limite de 3 actions, anti-doublon, délais d’expiration, arrêt d’urgence |
| Échec ou réponse ambiguë | Échouer de façon sûre, annoncer l’incertitude, ne pas réessayer automatiquement une action non idempotente |
| Journal exporté dangereux ou sensible | Expurgation, aperçu, consentement, encodage CSV sûr, suppression possible |

La modélisation des menaces doit couvrir au minimum : page web malveillante visible, texte prompt-injection dans une capture, réponse IA mal formée, service local appelé depuis un site tiers, changement de fenêtre entre confirmation et exécution, et panne/timeout du service.

---

## 8. Critères d’acceptation

Une fonctionnalité n’est livrée que si ses critères sont démontrés sur la plateforme cible.

### Vision

- Aucune capture n’est prise avant commande explicite.
- L’indicateur UI précise si l’image reste locale ou est envoyée, et à quel service.
- Capture indisponible, réponse invalide et timeout n’entraînent ni action ni fausse description de réussite.
- Les résultats d’analyse sont présentés comme une interprétation, pas comme une vérité certaine.

### Actions

- Chaque action est précédée d’un aperçu lisible et d’une confirmation explicite.
- Une confirmation d’une action ne peut autoriser une autre action, une autre cible ou une requête suivante.
- Une cible devenue obsolète annule l’action.
- L’arrêt utilisateur empêche toutes les étapes suivantes.
- Aucun chemin de code ne permet d’exécuter une commande shell ou un script fourni par le modèle.
- Les actions sensibles de la liste interdite sont refusées, y compris si le modèle les demande.

### Secrets et données

- Aucun secret n’apparaît dans le renderer, `localStorage`, le journal, les captures de diagnostic ou l’export.
- Les captures et résultats temporaires sont supprimés à la fin de l’opération selon la politique annoncée.
- Désactiver la mémoire empêche toute nouvelle persistance de conversation ; effacer la mémoire supprime les éléments existants.

### Qualité générale

- `node --check` réussit pour chaque fichier JavaScript modifié et `npm run build` réussit.
- Aucun changement au renderer/lipsync n’est inclus dans les commits de Vision/Mains sans justification et test dédié.
- Tests unitaires des schémas, permissions et refus ; tests d’intégration IPC/API ; tests manuels des workflows Windows et des cas d’échec.
- Aucun secret réel ni poids de modèle volumineux n’est ajouté à Git.

---

## 9. Plan de réalisation et portes de validation

### Phase 0 — Référence fiable

- Confirmer dépôt, branche, commit, système cible et propriétaire du routeur/API.
- Corriger le blocage syntaxique de `index.mjs` dans un changement séparé et établir un build de référence.
- Établir inventaire des fonctions, permissions Electron, stockage de clés et dépendances natives.
- Valider le modèle de menace et les catégories d’actions interdites.

**Sortie requise :** build reproductible, inventaire signé par le responsable technique, décisions d’architecture documentées.

### Phase 1 — Confidentialité et vision en lecture seule

- Clarifier l’opt-in micro/vision et l’indicateur d’envoi distant.
- Définir contrat de capture, taille maximale, timeout, erreurs et durée de conservation.
- Développer l’analyse descriptive sans clic ni outil d’action.

**Sortie requise :** tests démontrant l’absence de capture automatique et de persistance d’image par défaut.

### Phase 2 — Outils d’action minimaux

- Implémenter au plus deux opérations réversibles retenues après revue (ex. ouvrir une application allowlistée et saisir du texte après aperçu).
- Ajouter confirmation propre à chaque action, vérification de cible, arrêt et rapport honnête du résultat.
- Préférer UI Automation ; ajouter le clic visuel uniquement si un cas d’usage le justifie et si les limites sont testées.

**Sortie requise :** tests de refus, tests cible périmée et démonstration d’interruption fiable.

### Phase 3 — Cockpit et profils

- Ajouter les statuts non sensibles et l’export expurgé.
- Ajouter quelques profils statiques, sans délégation autonome ni permissions modifiables par modèle.

**Sortie requise :** revue vie privée, tests d’export et vérification qu’un profil ne peut pas élargir les capacités.

### Hors plan V2 — Exécution de code

Aucune session de développement de `/exec` n’est planifiée. Toute proposition ultérieure doit inclure une analyse séparée des menaces, un choix d’isolation vérifiable, des tests de sécurité indépendants et une validation explicite du propriétaire.

---

## 10. Décisions à obtenir avant implémentation

1. Quel dépôt/commit est la référence : le `sarra8` actuellement inspecté ou un autre dépôt `sarra2` ?
2. Quelles deux actions concrètes apportent le plus de valeur et sont acceptables avec confirmation ?
3. Les captures peuvent-elles être envoyées à un fournisseur distant ? Si oui, lequel, avec quel réglage de consentement ?
4. L’écoute micro au démarrage est-elle souhaitée ? La recommandation de ce cahier est « désactivée jusqu’à opt-in ».
5. Quelle version de Windows, architecture CPU et mode de distribution sont supportés ?
6. Qui maintient le routeur `free-voice-api`, et son contrat permet-il réellement les extensions envisagées ?
7. Quel est le comportement requis hors ligne et quel budget API maximal est acceptable ?

Aucune réponse à ces questions ne doit être inventée dans l’implémentation ; les décisions retenues sont consignées dans le dépôt avant le démarrage de la phase concernée.
