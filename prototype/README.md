# MVP fonctionnel — List-dons (Node)

> ⚠️ **MVP fonctionnel, déployé et en usage réel — implémentation retenue.** Il valide l'UX et le moteur fiscal en conditions réelles.
> Conforme aux spécifications (`../SPECIFICATIONS.md`, `../specs/`), qui décrivent cette stack Node.js/Express + JS vanilla comme définitive (§8).
> Ce MVP a été fait initialement sur une machine sans Rust ni Docker, pour livrer quelque chose de testable immédiatement — il a fini par devenir l'instance réellement utilisée, et le restera.

## Ce qui fonctionne

- **Authentification** mono-foyer (création du compte au 1er lancement, connexion par **email**, déconnexion, session cookie). **Mot de passe oublié** : réinitialisation locale sans email — un **code à usage unique** est inscrit dans le journal du serveur (accès machine = preuve de légitimité), à saisir avec le nouveau mot de passe. Écran de connexion avec légende « * champ obligatoire ».
- **Exercices** (années d'imposition) : création, sélection.
- **Interface responsive** : sur mobile, les tableaux se replient en cartes empilées (libellé/valeur) ; en-têtes, formulaires et graphiques s'adaptent.
- **Consultation au clic** : toucher un don ou un bénéficiaire ouvre une **fiche détail complète** (tout ce qui est saisi, pièces jointes) avec les actions Éditer / Supprimer.
- **Saisie et édition factorisées** : l'ajout se fait par un **bouton « ＋ Ajouter… »** en tête de section, qui ouvre la **même fenêtre modale** que l'édition (un seul formulaire par entité — pas de zone de saisie permanente).
- **Bénéficiaires** : référentiel réutilisable, création et **édition**, coordonnées optionnelles (SIREN/RNA, adresse, téléphone, site web, email), catégorie fiscale, **indicateur de suivi** (de confiance / neutre / à surveiller / à éviter).
- **Dons** : uniques ou **récurrents** (mensuel/trimestriel/annuel → génération des versements rattachés à l'année) ; **édition** et suppression (qui efface aussi les reçus du don) ; n° de reçu fiscal ; note/raison ; plusieurs dons uniques pour un même bénéficiaire sur un même exercice.
- **Justificatifs** : attacher une pièce jointe **dès la saisie du don** (ou après, en édition) ; consulter/télécharger ; supprimer.
- **Moteur fiscal** (art. 200 CGI) : réduction estimée, détail par régime, **cases 2042 RICI** (lues dans le barème de l'année), **plafond du revenu imposable** (jauge sur le tableau de bord, saisie contextuelle, modification), report — **barèmes par année datés et sourcés, avec héritage N ← N-1** vers l'avant seulement : aucune estimation avant le premier millésime sourcé, 2024 (jamais de taux codé en dur), vérifiés par un auto-test (`node lib/fiscal.selftest.js`).
- **Rappel N-1** : colonne « montant N-1 » dans le tableau des dons, section « Non renouvelée » (tout l'historique, groupée par dernière année de don).
- **Historique pluriannuel** : graphique en barres empilées par bénéficiaire (SVG, sans dépendance).
- **Récapitulatif fiscal en PDF** : estimation, cases 2042 RICI, détail chronologique des dons, détail par bénéficiaire (même présentation de tableau, coordonnées disponibles), **sommaire des pièces jointes puis les reçus annexés** — images intégrées et **pages des reçus PDF réellement importées** (via `pdf-lib`).
- **Récapitulatif des barèmes par exercice** (Paramètres) : règles réellement appliquées à chaque exercice et leur année source en cas d'héritage.
- **Mode confidentialité (démo)** : anonymise bénéficiaires (`Bénéficiaire A/B/C…`) et masque (`*****`) tout montant saisi ou calculé, pour présenter l'app sans exposer de données réelles. Réversible.
- **Pied de page** : copyright, licence, mentions légales (page publique dédiée).
- **État de la sauvegarde** : un bandeau sur tous les onglets dès que la dernière archive a plus de 26 h, qu'il n'y en a aucune, que le dossier est illisible ou que la copie hors du serveur de la nuit n'est pas faite ; l'onglet Paramètres le donne en permanence. Le serveur lit le dossier déclaré par `LISTDONS_BACKUP_DIR` (noms et dates des archives, état de la copie, jamais le contenu d'une archive). Chaque archive est restaurée à l'essai avant d'être gardée (`lib/restauration.js`).
- **Robustesse (mise en production)** : **écriture atomique** de la base (fichier temporaire + `fsync` + `rename`) avec **filet `.bak`** anti-corruption (récupération automatique si `db.json` est illisible, ex. coupure de courant) ; **rate-limiting + verrouillage temporaire** de la connexion ; **en-têtes de sécurité** (CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) ; **validation serveur** stricte (montant, date, catégorie, fréquence, existence du bénéficiaire).

## Lancer

```bash
cd prototype
npm install
npm start
```

Puis ouvrir **http://localhost:8080** dans Chrome ou Firefox. Le cookie de session est toujours `Secure` : hors de HTTPS, un navigateur ne l'accepte que sur `localhost`, et Safari pas du tout. La connexion ne tient donc ni dans Safari, ni depuis un autre appareil du réseau : pour cela, passer par le Caddy de `deploy/`.
Au premier lancement, créez votre compte.

Variable `PORT` pour changer de port (défaut 8080). Données dans `prototype/data/` (non versionné).
Variable `LISTDONS_BACKUP_DIR` : le dossier où `deploy/backup-listdons.sh` pose ses archives. Sans elle, l'application affiche « Sauvegarde : état inconnu » — c'est le cas d'un lancement local.

## Vérifier le moteur fiscal

```bash
node lib/fiscal.selftest.js
```

Auto-test sans dépendance : fixture de référence (specs §6.7) + isolation du barème par année (un barème ajouté pour une année future n'affecte jamais les exercices antérieurs).

## Base de démonstration

```bash
LISTDONS_DATA_DIR=/tmp/listdons-demo node seed.js
```

Crée le compte de démonstration et l'exemple fiscal 2025 (fictif, specs §6.7). Le script **refuse** une base qui contient déjà des données, puisqu'il les remplacerait ; `--ecraser` force, sur demande explicite. Il n'est pas copié dans l'image de production.

## Tests de l'application

```bash
npm test
```

Lance une instance isolée du serveur (dossier de données temporaire via `LISTDONS_DATA_DIR`, port libre — jamais les données réelles) et vérifie le téléversement des reçus (nom accentué conservé, taille maximale de 15 Mo, session obligatoire, seuls PDF, JPEG et PNG admis — reconnus par leurs premiers octets, pas par le type annoncé ni l'extension — et servis en pièce jointe avec ce type), la validation des écritures (montant strict lu en centimes, listes fermées, longueurs, aucune modification partielle après un refus, formulaires de l'écran toujours acceptés), la suppression complète (un don supprimé emporte ses reçus, un envoi refusé ne laisse rien, les reçus orphelins sont comptés au démarrage sans être effacés), la génération du récapitulatif PDF (reçus annexés selon leurs premiers octets, jamais selon leur nom ni le type annoncé), la session (clés servies sans connexion, limitation commune de `/login`, `/forgot` et `/reset`, jeton refusé après réinitialisation ou déconnexion, jeton antérieur toujours accepté), les erreurs (ni pile ni chemin du serveur, entrée mal typée en 400, reçu trop gros en 413), les droits des données (fichiers en 600, dossiers en 700, y compris ceux d'avant, ramenés au démarrage) et le cookie de session en HTTP, le transport (seul le proxy désigné est cru sur `X-Forwarded-For` et `-Proto` ; cookie `__Host-` `Secure` en HTTPS sans gêner la connexion en HTTP ; HSTS en HTTPS seulement, sur interrupteur), les dons récurrents (échéances identiques sous `TZ=Europe/Paris` et `TZ=UTC`, jour borné au dernier du mois, année du don égale à celle de sa date, date inexistante au calendrier refusée), l'année d'exercice (400 si ce n'est pas une année, 422 sans barème sourcé, création refusée avant 2024), le lien moteur ⇆ écran ⇆ PDF (taux et cases 2042 écrits dans le seul moteur et lus par l'écran et le PDF, formateur de montant et avertissement écrits une fois dans `public/partage.js`), et que la version servie (`/api/session`, pied de page, mentions légales) est celle de `package.json`.

## Limites (assumées, MVP)

- Persistance = fichier JSON, désormais **avec écriture atomique + filet `.bak`** (cible : SQLite — non requis tant que l'usage reste mono-foyer). Hachage = bcrypt (cible : Argon2).
- Récurrence générée à la création pour l'année en cours (pas de planificateur).
- **HTTPS (LAN)** : servi par un **Caddy `tls internal`** dédié (port 8443, ticket #48) ; l'application ne croit que lui sur `X-Forwarded-*` (`lib/transport.js`). Le port HTTP 8080 du nœud ne fait que rediriger vers HTTPS (ticket #79) ; HSTS reste éteint (`deploy/README.md`, « HSTS »).
- Pas encore : OCR des reçus, export CSV/JSON (portabilité RGPD).
