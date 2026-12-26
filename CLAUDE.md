# CLAUDE.md — List-dons

Règles à appliquer dans toutes les sessions sur ce projet.

## ⚠️ Socle commun d'abord

Les bonnes pratiques valables pour **tous** les projets vivent dans
**`~/.claude/standards/`** — index : `standards/INDEX.md`. Elles s'appliquent
intégralement ici : méthode de travail, factorisation, sécurité, fiabilité des
contrôles, tests, données et intégrité, observabilité, git et versioning, livraison,
encodage, interface, documentation, outillage.

C'est là que vivent désormais les pratiques longtemps désignées comme « héritées de
5Hostachy » : elles ne sont plus le référentiel d'un autre projet, elles sont
**communes**. Ce fichier ne contient que l'instanciation List-dons.

## Stack et état

- **Node/Express + JS vanilla + stockage fichier JSON** — implémentation retenue
  définitivement (décision du 19/07/2026). La cible Rust/SvelteKit/SQLite est
  **abandonnée** : les entrées de journal 0.2 → 3.5 qui l'actaient sont un **registre
  historique**, pas l'état courant.
- Authentification **mono-foyer** (un seul compte, pas d'inscription publique),
  **bcrypt**, JWT en cookie HttpOnly, limitation de débit.
- Source de vérité des specs : **`SPECIFICATIONS.md`** (index) + `specs/`.
- Dépôt : `philippe-tressard/list-dons`, branche **`main`**, licence MIT.

## Ce qui est propre à ce projet

### Isolation sur rpi2 — non négociable

L'application est **co-hébergée avec 5Hostachy sur le rpi2** (`192.168.1.x`), qui
reste **prioritaire**. Règle générale : `standards/03-securite.md` §7. Instanciation :
projet Compose `listdons`, conteneurs `listdons_app` (compte `node`, non root) et
`listdons_caddy`, réseau
`listdons_net`, volumes `listdons_data` et `listdons_caddy_*`, ports **8443**
(HTTPS, Caddy `tls internal`) et **8080** (redirection vers HTTPS, tenue par Caddy : `listdons_app`
ne publie aucun port) — jamais 80/443 —, dossier `~/list-dons` (pas `/opt`, pas
de `sudo`), ressources plafonnées, cron propre. **Aucun couplage** avec `bascule.sh`
ou `health-watch.sh` : l'application doit rester debout quel que soit l'état
actif/standby de 5Hostachy.

`deploy/deploy-rpi2.sh` contrôle l'état de 5Hostachy **avant et après**, avec
rollback automatique. Ne pas le contourner.

⚠️ Un `docker system prune` sur ce nœud est **interdit** : il détruirait les volumes
et réseaux du voisin.

### Moteur fiscal

- **Fonction pure** sur données, modulaire **par année et par date d'effet**, avec
  héritage N ← N-1 si aucune règle spécifique. Même principe que l'isolation des
  décisions critiques : `standards/04-fiabilite-des-controles.md` §11.
- **Montants en centimes** (entiers), jamais en flottant —
  `standards/06-donnees-et-integrite.md` §7.
- **Aucun chiffre fiscal non sourcé** : barèmes vérifiés via Légifrance, avec la
  référence écrite à côté de la valeur (`standards/12-documentation.md` §4).
- **Principe de prudence** : en cas de doute, l'estimation **sous-estime**. Mention
  « estimation indicative » visible.
- Fixture de test figée (exemple 2025, réduction ≈ 105,60 €) : elle doit rester verte.

### Résilience — simple et assumée

Mono-nœud : `restart: unless-stopped` + sauvegarde quotidienne (base + reçus) +
**restauration testée**. Pas de failover, pas de monitoring. Les contrôles de
redondance de `standards/09-livraison-et-mep.md` ne s'appliquent donc pas ; la
sauvegarde testée et le post-check **P7** (le correctif est-il observable ?), si.

Chaque nuit (ticket #43), l'archive est relue, **restaurée à l'essai** dans un conteneur
jetable sans réseau (`prototype/lib/restauration.js` : base lisible, chaque reçu présent ;
sinon elle est écartée), puis **copiée hors du nœud** vers le rpi1 par une clé dédiée qui
ne peut que déposer (`rrsync -wo -no-del -no-overwrite`) — installation et restauration
depuis la copie : `deploy/README.md`, « Sauvegarde ».

La sauvegarde se constate, elle ne se suppose pas : `bash deploy/backup-listdons.sh
--verifier` sur le nœud (dernière archive de moins de 26 h, relue par `tar`, et copie hors
du nœud de la nuit faite). Le script de déploiement le lance en fin de course. Du 05/11 au
13/12/2026, 39 nuits sans archive n'ont rien déclenché (ticket #28) : depuis,
**l'application montre l'état de la sauvegarde et de sa copie** — bandeau sur tous les
onglets, état permanent dans Paramètres (`prototype/lib/sauvegarde.js`, dossier `backups`
monté en lecture seule). Personne n'est prévenu s'il n'ouvre pas l'application. Le cron
lance le script par `bash`.

Le seuil, le motif des archives et l'état de la copie sont lus deux fois (script shell,
serveur) : `prototype/test/sauvegarde.test.js` compare les deux verdicts et échoue s'ils
divergent.

### Anti-complexité

`specs/architecture/principes-code.md` : modularité par domaine
(auth / exercices / bénéficiaires / dons / justificatifs / fiscal / shared), zéro
duplication, règle des 3, refactoring continu. C'est
`standards/02-factorisation.md` appliqué au découpage de ce projet.

### Documentation publique

Le dépôt est **public** depuis le 06/11/2026 (ticket #10) : **aucune donnée personnelle**, exemples fictifs, adresses LAN
masquées — `standards/12-documentation.md` §7. Les specs peuvent dire qu'elles
s'inspirent de 5Hostachy, mais restent **instanciées à List-dons** : pas de copie, pas
de tableau comparatif.

### Clone neuf : armer les hooks git

Une fois par clone (`standards/08-git-et-versioning.md` §2) — chemin **relatif**, pour
que chaque worktree joue son propre hook :

```bash
git config core.hooksPath .githooks && git config pull.ff only
```

`.githooks/pre-commit` refuse un commit sur une base en retard sur `origin/main` (le script partagé de
claude-config, `retard-amont.sh`, appelé et jamais recopié, #84), puis
rejoue le moteur fiscal et le contrôle des données fictives. Le rapport de session
(`.claude/env-report.sh`) signale un clone non armé ; il n'affiche que l'état vivant,
le reste vient du registre `~/.claude/projets.json` par le hook global (ticket #26).
