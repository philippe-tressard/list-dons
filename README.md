<h1 align="center">List-dons</h1>

<p align="center">
  <em>Centralisez vos dons et estimez votre réduction d'impôt sur le revenu, année par année.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/statut-MVP%20d%C3%A9ploy%C3%A9-brightgreen.svg" alt="Statut : MVP déployé" />
  <img src="https://img.shields.io/badge/stack-Node.js-339933.svg" alt="Stack Node.js" />
</p>

---

> **Statut : MVP fonctionnel déployé et utilisé.** Le MVP Node/Express ([`prototype/`](prototype/)) implémente l'essentiel des spécifications et tourne en usage réel, auto-hébergé sur un réseau local.

## Objectif

Pour chaque **année d'imposition**, List-dons permet de :

- **saisir les dons** ouvrant droit à réduction d'impôt (art. 200 du CGI) — ponctuels ou récurrents ;
- gérer un **référentiel de bénéficiaires** réutilisable (coordonnées, catégorie fiscale, suivi) ;
- estimer la **réduction d'impôt probable**, avec le détail par régime et le plafond du revenu imposable ;
- comparer les dons d'une année à l'autre (**rappel N-1**, historique pluriannuel) ;
- **conserver et retrouver les justificatifs** (reçus fiscaux) ;
- générer un **récapitulatif PDF** (avec les **reçus annexés** : images intégrées et pages PDF importées) pour aider à la déclaration ;
- présenter l'application sans exposer de données réelles (**mode confidentialité**).

Application **mono-foyer**, **auto-hébergée**, **accès local (LAN)**, **interface responsive** (mobile/desktop), respectueuse de la vie privée (**RGPD**).

## État actuel

- **MVP fonctionnel** ([`prototype/`](prototype/), Node/Express + JS vanilla) : couvre l'authentification (dont le mot de passe oublié en réinitialisation locale), les exercices, les bénéficiaires, les dons (uniques/récurrents), les justificatifs, le moteur fiscal (barèmes par année avec héritage N ← N-1, plafond du revenu imposable), le rappel N-1, l'historique pluriannuel, le récapitulatif PDF (reçus annexés) et le mode confidentialité. **Interface responsive** : tableaux qui se transforment en cartes sur mobile, consultation d'un don/bénéficiaire au clic (fiche détail complète), saisie et édition par une même fenêtre modale. Détail complet : [`prototype/README.md`](prototype/README.md).
- **Déployé** sur un Raspberry Pi du foyer, isolé d'une autre application co-hébergée sur la même machine — voir [`deploy/README.md`](deploy/README.md) pour les garanties d'isolation et la procédure.
- **Durcissement (usage réel)** : écriture atomique de la base avec filet anti-corruption, rate-limiting de la connexion, en-têtes de sécurité (CSP…) et validation serveur. HTTPS seul sur le réseau local, par un Caddy `tls internal` dédié (port 8443) ; le port HTTP 8080 ne fait que rediriger vers lui.

## Stack

| Composant | Choix |
|---|---|
| Backend | Node.js · Express |
| Persistance | Fichier JSON |
| Frontend | JS vanilla |
| Déploiement | Docker Compose |

## Spécifications

- Index : [`SPECIFICATIONS.md`](SPECIFICATIONS.md) (source de vérité)
- Détail par domaine : [`specs/`](specs/) — contexte, architecture, design, exigences

## Contrôles

Chaque contribution passe par la CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)). Un contrôle qui ne peut pas s'exécuter échoue, il ne passe jamais.

| Contrôle | Ce qu'il refuse |
|---|---|
| Moteur fiscal | une évolution qui change le résultat de la fixture 2025 (105,60 €), applique un barème à une autre année, ou estime une année antérieure au premier millésime sourcé |
| Application | une régression du téléversement des reçus (nom accentué, taille, session, type contrôlé par les octets de tête) ou du récapitulatif PDF, une réponse de session qui servirait sans connexion une clé non déclarée, des routes de compte sans limitation commune, un jeton accepté après réinitialisation ou déconnexion, une erreur qui rendrait une pile ou un chemin du serveur, une entrée mal typée qui finirait en 500, un fichier de données lisible d'un autre compte que le sien, un cookie de session qui ne serait pas `Secure`, ou l'ancien cookie HTTP encore accepté, un état de la sauvegarde affiché qui ne serait plus celui que rend `deploy/backup-listdons.sh --verifier` (seuil, motif des archives, dossier illisible, copie hors du nœud) ou qui se tairait sur un cas imprévu, un essai de restauration qui accepterait une base illisible, sans compte ni collection, ou un reçu désigné absent, et toute dépendance de production à vulnérabilité **moderate**, **high** ou **critical** (`npm audit`, seuil abaissé le 20/12/2026 : une alerte « moderate » sur `semver` n'avait été vue que par Dependabot, ticket #82) |
| Image de production | une image qui embarquerait le seed de démonstration ou les tests, qui tournerait en root (ou sans pouvoir écrire `/app/data`, ou en pouvant réécrire son code), ou qui ne tournerait pas en `NODE_ENV=production` |
| Transport | le vrai compose de production, démarré avec son Caddy : un port HTTP qui servirait l'application en clair, une redirection vers HTTPS qui perdrait l'hôte, le chemin ou les paramètres, un envoi en HTTP perdu sans message, une application qui publierait elle-même un port |
| Licences | un fichier sans licence déclarée (`reuse lint`, [`REUSE.toml`](REUSE.toml)), une dépendance à licence inconnue ou non admise, un nombre de paquets de production au-delà de son plafond (ou en dessous sans que le plafond soit baissé), un inventaire [`prototype/LICENCES-DEPENDANCES.md`](prototype/LICENCES-DEPENDANCES.md) pas à jour |
| Données personnelles | toute identité (courriel, organisme, civilité + nom, prénom suivi d’un nom en capitales, nom de fixture) absente de la liste blanche [`scripts/identites-fictives.json`](scripts/identites-fictives.json) |
| Tenue | un fichier de code de plus de 500 lignes non déclaré, ou qui dépasse son plafond (le plafond se baisse à mesure que le fichier maigrit, et l'exception disparaît sous 500), un `parseFloat` dans le code de l'application, un taux fiscal écrit en dur hors de `lib/fiscal.js`, un `docker … prune` sans filtre de projet `listdons` dans `deploy/` ou `scripts/`, une route du serveur qu'aucun test n'appelle avec sa méthode (exceptions déclarées avec leur raison, vérifiées dans les deux sens), un bloc de six lignes de code identiques à deux endroits, tests compris — [`scripts/tenue.js`](scripts/tenue.js) ; un nom non défini, une variable inutilisée, une égalité lâche, du code inatteignable, une clé en double, un nom déclaré par deux scripts d'écran — [`scripts/lint.js`](scripts/lint.js), ESLint épinglé en dépendance de développement |
| Outillage | un `.githooks/pre-commit` qui n'appellerait pas le contrôle de retard de claude-config, source unique (branche sans amont comprise), un rapport d'environnement qui recopierait l'étiquette ou la banque de mémoire du registre des projets, un fichier à shebang qui ne serait pas en `100755` dans l'index (ou l'inverse), une ligne de cron qui lancerait son script sans `bash`, un déploiement qui sauterait le contrôle APRÈS de 5Hostachy quand `docker compose up` échoue, ou qui laisserait publier 80/443 par une autre écriture du compose (`- 80:8080`, `"0.0.0.0:443:8080"`), ou l'application publier un port, un script de `deploy/` syntaxiquement invalide |
| Sauvegarde | un contrôle de fraîcheur qui laisserait passer une archive de plus de 26 h, illisible, sans `db.json` ou absente, ou une copie hors du nœud en échec, non configurée, jamais tentée ou d'une autre nuit ; une sauvegarde qui écrirait « backup OK » ou ferait sa rotation sur une archive qu'elle n'a pas pu relire ou restaurer à l'essai, qui ferait sa rotation avant d'avoir copié, ou qui tairait une copie en échec |
| Secrets | tout secret détecté par gitleaks dans **tout** l'historique, et un scan qui n'aurait pas lu tous les commits |

En local : `node scripts/tenue.js` (et `--autotest`), `node scripts/lint.js` (et `--autotest`, après `npm ci` dans `prototype/`), `bash scripts/tester-outillage.sh`, `bash deploy/backup-listdons.sh --autotest`, `bash deploy/deploy-rpi2.sh --autotest`, `node scripts/verifier-donnees-fictives.js`, `reuse lint`, `node scripts/inventaire-licences.js --verifier` et, depuis `prototype/`, `node lib/fiscal.selftest.js` puis `npm test`.

## Avertissement

Outil d'**estimation** indicatif : il ne remplace ni votre déclaration officielle ni un conseil fiscal.

## Licence

[MIT](LICENSE) — © 2026 Philippe Tressard. Licence de chaque fichier : [`REUSE.toml`](REUSE.toml), conforme à la spécification [REUSE](https://reuse.software). Licences des dépendances : [`prototype/LICENCES-DEPENDANCES.md`](prototype/LICENCES-DEPENDANCES.md).
