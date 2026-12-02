# sarra2 — correctifs de la phase 0 (cahier V2.2, §9 et §10)

Un seul fichier de correctifs : `sarra2-phase0.patch`. Aucun de vos fichiers n'a été modifié : le patch est à appliquer vous-même.

## Appliquer

Depuis le dossier `sarra2` (sauvegardez ou committez avant) :

```
git apply --check ..\sarra2-phase0.patch
git apply ..\sarra2-phase0.patch
```

Sans git : `patch -p1 < ..\sarra2-phase0.patch`.

## Vérifier

```
node --test desktop/tests/phase0.test.cjs
node --test free-voice-api/tests/local-token.test.cjs
```

23 tests, aucun besoin d'Electron. Les tests échouent bien si l'on casse une des protections.

## Les quatre critères du §10

| Critère | Ce qui change |
|---|---|
| Dix messages envoyés, aucune capture ne part | `screen-vision` désactivé par défaut. Une capture ne part que si l'appel demande `includeScreen === true` explicitement. |
| `state.json` ne contient plus de clé | `geminiApiKey` et `unifiedApiKey` sont chiffrées avec `safeStorage` (DPAPI sous Windows), préfixe `enc:v1:`. Un ancien fichier en clair est migré au premier enregistrement. Si le chiffrement est indisponible, les clés restent en mémoire et ne sont pas écrites. |
| `/api/auto-key` refuse un appel sans jeton | Jeton local `.local-token` (64 hex, droits 0600) dans le dossier de données du routeur. En-tête `x-sarra-local-token`, Host = le routeur, aucun Origin. L'application de bureau ne l'envoie qu'à une adresse locale. |
| `/desktop//state.json` n'est pas servi | Nouvelle liste de refus appliquée après normalisation du chemin, insensible à la casse. Refuse aussi `state.json.`, `::$DATA`, copies `.tmp-` / `.corrupt-`, `.git`, `*.log`, `.env*`, `free-voice-api/data`, `.local-token`. |

## En plus

- `type_text` : confirmation par boîte de dialogue native avant toute saisie dans une autre application. La confirmation vient du processus principal, jamais du modèle. Entrée n'est plus jamais envoyée, et `pressEnter` a disparu du schéma de l'outil.
- La clé Gemini de la vision passe dans l'en-tête `x-goog-api-key`, plus dans l'URL.
- DevTools (F12, Ctrl+Maj+I) désactivés hors développement ; `SARRA_DEVTOOLS=1` les réactive.

## Ce qui n'est PAS fait dans ce patch

- Politique CSP.
- three.js servi en local au lieu de jsDelivr.
- `sandbox: true` sur la fenêtre.
- Restriction de `setPermissionCheckHandler` aux origines locales.
- Windows : les noms courts 8.3 (`PROGRA~1`) ne sont pas traités par la liste de refus.
- `live.js` garde la clé Live dans l'URL du WebSocket : l'API Live l'exige.

## À savoir

- Non testé dans Electron sous Windows : `safeStorage` et le comportement du focus après la boîte de confirmation. À vérifier sur votre PC (les tests utilisent de faux codecs et de fausses confirmations).
- Les clés chiffrées par DPAPI ne se déplacent pas d'un PC ou d'un compte Windows à l'autre : il faudra les ressaisir.
- Écrire dans une autre application demande désormais un clic, y compris quand Sarra le propose d'elle-même.
- Le réglage `setScreenVision` n'est branché à aucune interface : la vision reste éteinte tant qu'on ne l'ajoute pas.
