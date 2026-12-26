# Déploiement sur le RPi2 — isolé de 5Hostachy

Déploie **List-dons** (MVP Node.js/Express — implémentation retenue) dans un projet Docker **dédié et isolé**, à côté de 5Hostachy, **sans jamais interférer**.

> Accès **LAN** en **HTTPS seulement**, sur le port **8443** (Caddy `tls internal`, ticket #48). Le port HTTP **8080** ne fait que rediriger vers lui (ticket #79) : un ancien favori mène toujours à List-dons (voir « HTTPS »).

## Garanties d'isolation (exigence non négociable — specs §8.1)

| Ressource | 5Hostachy | List-dons |
|---|---|---|
| Projet Compose | `5hostachy` | **`listdons`** |
| Conteneurs | `hostachy_*` | **`listdons_app`** (compte `node`, non root), **`listdons_caddy`**, `listdons_proprietaire` (jetable, à chaque démarrage) |
| Réseau | `hostachy` | **`listdons_net`** |
| Volumes | (les siens) | **`listdons_data`**, **`listdons_caddy_data`**, **`listdons_caddy_config`** |
| Ports hôte | 80 / 443 | **8443** (HTTPS), **8080** (redirection vers HTTPS), tous deux tenus par `listdons_caddy` — jamais 80/443 |
| Ressources | — | **plafonnées** (application 0,5 CPU / 256 Mo ; Caddy 0,25 CPU / 96 Mo) |

Le script `deploy-rpi2.sh` **relève l'état de 5Hostachy avant et après** (conteneurs, ports 80/443, santé optionnelle) et **abandonne + rollback** au moindre impact. Le relevé APRÈS tourne **aussi quand `docker compose up` échoue** (ticket #39). Il ne touche **aucune** ressource `hostachy_*`. Les ports interdits sont jugés sur la configuration **résolue** par Compose (`docker compose config`), quelle que soit l'écriture du fichier. Sans `HOSTACHY_HEALTH_URL`, la santé n'est pas contrôlée, et le relevé le dit. Il refuse aussi, avant `up`, une configuration où `app` publie un port ou prend le réseau de l'hôte — elle serait servie en clair —, puis constate que le port HTTP redirige sans rien servir (ticket #79).

Un conteneur `hostachy_*` qui change d'état **pendant** le déploiement, pour une tout autre raison (mise en ligne de 5Hostachy), est lu comme une régression et arrête List-dons : ne jamais déployer les deux en même temps.

Codes de sortie : `0` déployé · `1` abandon (garde-fou, ou régression de 5Hostachy → rollback) · `2` `up` en échec, 5Hostachy intact · `3` déployé, sauvegarde pas à jour · `4` déployé, HTTPS muet : **List-dons est injoignable** (« Revenir à la version précédente ») · `5` déployé, le port HTTP ne redirige pas. `bash deploy-rpi2.sh --autotest` rejoue ces cas avec des doubles de `docker`, `ss` et `curl` (CI, job « Outillage »).

### Le seul point commun : le daemon Docker (contrat réciproque, 31/07/2026)

Les deux applications partagent le **daemon Docker** du RPi2. L'isolation vaut donc **dans les deux sens**, et pas seulement de List-dons vers 5Hostachy :

| Ressource partagée | Règle | Effet sur List-dons |
|---|---|---|
| Images sans tag | la maintenance hebdomadaire de 5Hostachy filtre sur `label=com.docker.compose.project=5hostachy` | **aucun** — `listdons-app:latest` et ses couches ne sont jamais candidates |
| Volumes, réseaux, conteneurs | `docker system prune` **interdit** des deux côtés (vérifié en CI côté 5Hostachy) | **aucun** — `listdons_data` et `listdons_net` intouchables |
| Cache de build BuildKit | **commun, non cloisonnable** : `docker builder prune` n'a pas de filtre par projet. 5Hostachy le purge chaque dimanche **par âge** (couches inutilisées depuis > 7 j), avec un plafond de 10 Go en garde-fou | **bénin** : au pire un rebuild de List-dons reprend depuis zéro (~1 min), jamais une perte d'image ni de données |

Réciproquement, **ne jamais lancer depuis List-dons** : `docker system prune`, `docker image prune` sans filtre de projet, ni `docker volume prune`. Pour nettoyer ses propres couches :

```bash
docker image prune -f --filter label=com.docker.compose.project=listdons
```

## Étapes (sur le RPi2)

```bash
# 1. Copier le code depuis le poste : deploy/ et prototype/ dans ~/list-dons
#    (le nœud n'a pas de clone git ; la copie ne transporte ni .git ni node_modules)
#    depuis le poste :
#      rsync -a --exclude node_modules --exclude data deploy prototype <utilisateur>@<ip-du-rpi2>:list-dons/
cd ~/list-dons/deploy

# 2. Config (optionnel : changer le port, activer le check santé de 5Hostachy)
cp .env.example .env
#   LISTDONS_PORT=8080
#   HOSTACHY_HEALTH_URL=http://localhost/api/health   # si tu veux ce contrôle en plus

# 3. Déployer (avec garde-fou avant/après)
bash deploy-rpi2.sh
```

La copie transporte le **mode** des fichiers : un script du dépôt qui n'est pas en `100755` arrive non exécutable sur le nœud (ticket #28, et « Sauvegarde » ci-dessous).

En cas de succès : `https://<ip-du-rpi2>:8443`. Au premier accès, crée ton compte (mono-foyer).

## HTTPS (Caddy `tls internal`)

Le service `caddy` du projet (`listdons_caddy`, image épinglée par empreinte) sert List-dons en HTTPS sur **8443**, devant `listdons_app`, avec un certificat de sa propre autorité (« Caddy Local Authority »). Il n'écoute ni 80 ni 443 et n'a aucun privilège (`cap_drop: ALL`, système de fichiers en lecture seule hors de ses volumes). Configuration : [`Caddyfile`](Caddyfile).

Dans `deploy/.env` du nœud — l'adresse n'est écrite que là, jamais dans le dépôt :

```bash
LISTDONS_HOTES="https://<ip-du-rpi2>:8443"    # adresses servies, entre guillemets, séparées par des virgules ; le certificat les nomme
LISTDONS_SNI_DEFAUT=<ip-du-rpi2>              # certificat présenté sans SNI : un navigateur n'en envoie pas pour une IP
LISTDONS_HTTPS_PORT=8443
LISTDONS_HSTS=0                               # à laisser éteint, voir « HSTS »
```

L'application ne croit `X-Forwarded-For` et `X-Forwarded-Proto` que de Caddy (`LISTDONS_PROXY=caddy`, résolu par le DNS de `listdons_net` ; `prototype/lib/transport.js`) : un client qui joindrait l'application directement et forgerait ces en-têtes ne change ni l'adresse vue par la limitation de débit, ni le schéma. Le cookie de session s'appelle `__Host-ld_session` et il est toujours `Secure`.

### Le port HTTP 8080 redirige (ticket #79)

`listdons_app` ne publie aucun port : Caddy tient 8080 et 8443. Sur 8080 :

- une **lecture** (`GET`, `HEAD`) est redirigée (302) vers la même page en HTTPS, chemin et paramètres gardés, sur le même hôte s'il figure dans `LISTDONS_HOTES`, sinon sur `LISTDONS_SNI_DEFAUT` (un autre nom mènerait à une erreur de certificat) ;
- un **envoi** (`POST`, `PATCH`, `DELETE`…) est refusé (403) avec un message que l'écran affiche. Seule une page ouverte avant la redirection peut en envoyer un ; ce premier envoi part en clair, comme avant, mais rien n'est enregistré et l'utilisateur le sait ;
- l'ancien cookie `ld_session`, sans `Secure`, est effacé du navigateur.

`http://` saisi sur le port **8443** mène aussi à `https://`. Le tout est éprouvé en CI sur le vrai compose (`scripts/tester-transport.sh`).

### HSTS : éteint, et à laisser éteint

`LISTDONS_HSTS` existe, mais rien ne justifie de l'allumer (décision du ticket #79) :

- List-dons s'ouvre par une **adresse IP**, sur laquelle les navigateurs ignorent HSTS (RFC 6797, § 8.1.1) : il n'y protégerait rien ;
- sur un **nom** (`<nœud>.local`), il casserait la redirection : le navigateur réécrit `http://<nom>:8080` en `https://<nom>:8080`, sans changer le port, et ce port ne parle pas TLS ;
- HSTS vaut pour l'**hôte entier**, tous ports confondus, et cet hôte est aussi celui de 5Hostachy.

`deploy-rpi2.sh` vérifie à la fin que `LISTDONS_HOTES` (première adresse) répond **avec un certificat de cette autorité** (`curl --cacert`), sinon code 4 ; le démarrage de l'application l'écrit aussi (`docker logs listdons_app`, ligne « Transport : »).

**Installer l'autorité racine sur chaque appareil** (geste du foyer, une fois par appareil). La récupérer depuis le poste :

```bash
ssh <compte>@<ip-du-rpi2> 'docker exec listdons_caddy cat /data/caddy/pki/authorities/local/root.crt' > listdons-racine.crt
```

- **iPhone / iPad** : envoyer le fichier sur l'appareil (AirDrop, courriel à soi-même), l'ouvrir → Réglages → « Profil téléchargé » → Installer ; puis Réglages → Général → Informations → **Réglages des certificats** → activer la confiance totale pour « Caddy Local Authority ».
- **Mac** : double-clic → Trousseau « Système » → ouvrir le certificat → « Se fier » → **Toujours approuver**.
- **Android** : Paramètres → Sécurité → Chiffrement et identifiants → Installer un certificat → **Certificat CA**.
- **Windows** : double-clic → Installer le certificat → Ordinateur local → **Autorités de certification racines de confiance**.

Le certificat racine ne contient aucun secret (la clé reste dans le volume) ; il vaut dix ans. **Le volume `listdons_caddy_data` porte la clé de l'autorité** : s'il est supprimé, Caddy en crée une nouvelle et chaque appareil doit réinstaller la racine. Il n'est pas dans la sauvegarde nocturne : le perdre coûte cette réinstallation, aucune donnée.

Un appareil **sans** la racine voit un avertissement de certificat en ouvrant List-dons : il n'y a plus d'accès en HTTP pour l'éviter. Installer la racine d'abord.

## Compte du serveur (non root)

L'application tourne sous le compte `node` de son image (uid 1000), jamais root (ticket #48). Le service jetable `proprietaire` remet le volume `listdons_data` à ce compte avant chaque démarrage (`chown -R`, sans réseau, réduit aux droits `CHOWN` et `DAC_READ_SEARCH`) : il a converti la base et les reçus d'avant, écrits en root, et rattrape une restauration faite en root. Au démarrage, l'application ramène ensuite tout le volume à 700 pour les dossiers et 600 pour les fichiers (ticket #80) : seul `node` les lit. La sauvegarde (`tar` en root) et l'essai de restauration (extraction sous `node`, propriétaire de ce qu'il extrait) n'en dépendent pas.

Un fichier de données que ce compte ne peut pas lire **arrête le démarrage** (journal : `EACCES`) : le serveur ne repart jamais du filet `.bak`, d'une base vide ni d'un secret neuf. La sauvegarde lit le volume en root explicite (`--user 0`, lecture seule) ; l'essai de restauration tourne sous `node`, le compte qui servira la base.

## Exploitation

```bash
docker compose -f docker-compose.rpi2.yml ps       # état
docker compose -f docker-compose.rpi2.yml logs -f   # logs
docker compose -f docker-compose.rpi2.yml down      # arrêter / désinstaller (5Hostachy intact)
```

Après un déploiement, la version **servie** prouve ce qui tourne (elle doit être celle de `prototype/package.json`) ; elle est aussi en pied de page de l'application :

```bash
curl -sk https://<ip-du-rpi2>:8443/api/session                              # … "version":"x.y.z"
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://<ip-du-rpi2>:8080/   # 302 https://<ip-du-rpi2>:8443/
```

### Revenir à la version précédente

Le nœud n'a pas de clone git : la version d'avant se garde **avant** de copier la nouvelle.

```bash
cd ~/list-dons && rm -rf avant && mkdir avant && cp -a deploy prototype avant/
```

Pour y revenir — Caddy s'arrête d'abord, sinon une version d'avant #79, où l'application publie elle-même 8080, trouverait le port pris :

```bash
cd ~/list-dons && test -f avant/deploy/.env && test -f avant/prototype/server.js \
  && docker compose -f deploy/docker-compose.rpi2.yml rm -sf caddy \
  && rm -rf deploy prototype && cp -a avant/deploy avant/prototype . \
  && cd deploy && bash deploy-rpi2.sh
```

Rien n'est supprimé si la copie manque ou n'a pas le `.env` du nœud, qui n'existe nulle part ailleurs. Les volumes (données, autorité de Caddy) ne sont touchés par aucun de ces gestes.

Les données (base + uploads) sont dans le volume `listdons_data`, indépendant de 5Hostachy.

## Sauvegarde (isolée)

`backup-listdons.sh` sauvegarde le volume `listdons_data` (base + reçus) vers le dossier `backups` voisin de `deploy/` (`~/list-dons/backups`), en `.tar.gz` horodaté, avec rotation (**7 dernières = 1 semaine**, les plus anciennes sont supprimées). Tourne sous le compte de déploiement (sans `sudo`), ne touche que les ressources `listdons_*`.

Cron quotidien (04:15, hors des créneaux 5Hostachy), dans la crontab du compte de déploiement — cette ligne en est la seule copie :
```bash
15 4 * * * bash $HOME/list-dons/deploy/backup-listdons.sh >> $HOME/list-dons/backups/backup.log 2>&1
```
Le script est lancé par `bash`, jamais directement : la tâche tient ainsi même si une copie lui a fait perdre son bit d'exécution. Du 05/11 au 13/12/2026, lancé tel quel après une copie en `100644`, il a échoué 39 nuits de suite (« Permission denied ») sans que rien le signale (ticket #28). La CI refuse désormais un fichier à shebang qui n'est pas en `100755` dans l'index, et une ligne de cron qui ne passe pas par `bash`.

Lancer à la demande : `bash ~/list-dons/deploy/backup-listdons.sh`. Avant d'écrire « backup OK » et avant la rotation, le script :

1. **relit** l'archive (`tar` la lit jusqu'au bout, elle contient `db.json`) ;
2. la **restaure à l'essai** : un conteneur jetable de l'image de l'application — sans réseau, plafonné (0,5 CPU / 128 Mo), sans nom de production, sans le volume de l'instance — l'extrait dans un dossier temporaire et la juge avec `prototype/lib/restauration.js` : la base se lit en entier (sans le filet `.bak`), porte le compte du foyer et chaque collection, et chaque reçu qu'elle désigne est présent ;
3. la **copie hors du nœud** (ci-dessous).

Une archive qui échoue 1 ou 2 est écartée (`.invalide`), et aucune archive précédente n'est supprimée. Un échec de la copie n'annule pas la sauvegarde : le script finit en code 4, et l'état de la copie s'écrit dans `copie-hors-noeud.etat`, que `--verifier` et l'application lisent.

**Vérifier** que la sauvegarde tourne — la dernière archive existe, a moins de 26 h (le cron passe toutes les 24 h) et se relit, et la copie hors du nœud de la nuit est faite :
```bash
bash ~/list-dons/deploy/backup-listdons.sh --verifier   # code 0 : OK · 1 : KO · 2 : INCONNU
```
`deploy-rpi2.sh` lance ce contrôle à la fin de chaque déploiement et finit en échec (code 3) s'il n'est pas vert.

**L'application le montre** (ticket #43). Le dossier `backups` est monté en **lecture seule** dans le conteneur (`../backups` → `/sauvegardes`, `docker-compose.rpi2.yml`) : le serveur y lit le nom et la date des archives et l'état de la copie, jamais le contenu d'une archive. Dès que la plus récente a plus de 26 h, qu'il n'y en a aucune, que le dossier est illisible, ou que la copie hors du nœud de la nuit n'est pas faite, un bandeau s'affiche sur tous les onglets ; l'onglet Paramètres donne l'état en permanence (« Dernière sauvegarde le …, éprouvée et copiée hors du serveur »), et le serveur l'écrit à son démarrage (`docker logs listdons_app`, ligne « Sauvegarde : »). `deploy-rpi2.sh` crée `backups` avant de lancer le conteneur : créé par Docker, le dossier appartiendrait à root et le cron n'y écrirait plus.

> ⚠️ **Personne n'est prévenu s'il n'ouvre pas l'application** : pas de courriel, pas de supervision — une alerte poussée demanderait un canal et un secret de plus (ticket #43, option B). L'écran ne relit pas l'archive : il constate qu'elle existe ; c'est la sauvegarde qui l'a éprouvée avant de la garder.

**Restaurer** une sauvegarde :
```bash
cd ~/list-dons/deploy
docker compose -f docker-compose.rpi2.yml stop
docker run --rm --user 0 -v listdons_data:/data -v ~/list-dons/backups:/backup listdons-app:latest \
  sh -c "cd /data && rm -rf ./* ./.[!.]* 2>/dev/null; tar xzf /backup/<FICHIER>.tar.gz && chown -R node:node /data"
docker compose -f docker-compose.rpi2.yml start
```

### Copie hors du nœud

Chaque nuit, les archives qui n'y sont pas encore partent vers une seconde machine (le rpi1), dans `~/list-dons-copie`, avec leur date (`rsync -t`). La clé est **dédiée** et **bridée** sur la destination : elle ne peut que **déposer** un fichier nouveau — ni lire, ni effacer, ni écraser, ni ouvrir un shell. Un nœud compromis ne peut donc ni lire ni détruire les copies, et une archive corrompue ici ne remplace pas une bonne là-bas. La destination ne fait aucune rotation : les copies s'y accumulent, et se purgent à la main.

La copie contient la base, les reçus et le secret de session : son dossier n'est lisible que du compte (`700`).

Installation, une fois (`<compte>`, `<ip-du-rpi2>` et `<ip-de-rpi1>` sont à remplacer) :

```bash
# Sur le rpi2 : la clé dédiée, sans phrase de passe (le cron l'utilise seul)
ssh-keygen -t ed25519 -N '' -C listdons-copie -f ~/.ssh/listdons_copie
```

```bash
# Sur le rpi1 : le dossier de destination, privé
install -d -m 700 ~/list-dons-copie
```

Puis, sur le rpi1, une ligne ajoutée à `~/.ssh/authorized_keys` — la clé publique du rpi2 précédée de sa bride :

```
restrict,from="<ip-du-rpi2>",command="/usr/bin/rrsync -wo -no-del -no-overwrite /home/<compte>/list-dons-copie" ssh-ed25519 AAAA… listdons-copie
```

Sur le rpi2, `deploy/.env` : `LISTDONS_COPIE_DEST=<compte>@<ip-de-rpi1>:`. La copie tourne sans terminal (`BatchMode`) : l'empreinte du rpi1 doit déjà être connue du compte, sinon elle échoue en « Host key verification failed » — `ssh-keygen -F <ip-de-rpi1>` doit répondre une ligne.

Puis une première copie, qui doit finir par « copie hors du nœud OK ». Elle se fait **avant** le déploiement qui introduit la copie : jusqu'à elle, `--verifier` rend INCONNU (aucun état de copie), et `deploy-rpi2.sh` finit en code 3.

```bash
bash ~/list-dons/deploy/backup-listdons.sh --copier
```

**Restaurer depuis la copie** (le rpi2 perdu ou ses archives détruites) : la clé de la copie ne sait pas lire ; on reprend l'archive depuis le poste, avec l'accès habituel au rpi1, puis on suit « Restaurer » ci-dessus sur le nœud reconstruit :

```bash
scp <compte>@<ip-de-rpi1>:list-dons-copie/<FICHIER>.tar.gz <compte>@<ip-du-rpi2>:list-dons/backups/
```

## Ce que le script NE fait jamais
- prendre les ports 80/443 ;
- créer/modifier/supprimer/redémarrer un conteneur, réseau ou volume `hostachy_*` ;
- modifier les règles firewall/UFW existantes ;
- rester en place s'il détecte une régression sur 5Hostachy (rollback automatique).
