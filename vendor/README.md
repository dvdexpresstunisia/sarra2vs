# Bibliothèques locales

La page principale charge `three` et `@pixiv/three-vrm` depuis ce dossier, plus depuis un CDN : une page de
l'application ne dépend plus d'un site tiers, et la politique de sécurité (CSP) peut interdire les scripts distants.

Les fichiers sont extraits tels quels des paquets npm `three@0.169.0` et `@pixiv/three-vrm@3.3.3` (licence MIT, voir
les fichiers `LICENSE`). `MANIFEST.json` donne l'empreinte SHA-256 de chaque fichier et l'intégrité du paquet npm
d'origine ; `desktop/tests/phase0b.test.cjs` vérifie les deux.

Mettre à jour une version : télécharger le paquet (`npm pack three@X`), remplacer les fichiers, recalculer
`MANIFEST.json`, puis changer la carte d'import dans « Sarra — avatar VRM & lipsync avancé.html ».
