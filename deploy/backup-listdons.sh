#!/usr/bin/env bash
# =============================================================================
#  backup-listdons.sh — Sauvegarde quotidienne ISOLÉE du volume listdons_data.
#
#  Dump (base JSON + uploads + secret) du volume Docker `listdons_data` vers le
#  dossier `backups` voisin de `deploy/` (~/list-dons/backups sur le nœud), en .tar.gz
#  horodaté, avec rotation. Chaque nuit (ticket #43) :
#   1. l'archive est RELUE par tar, puis RESTAURÉE à l'essai dans un conteneur jetable,
#      sans réseau, sur une extraction temporaire (prototype/lib/restauration.js : la base
#      se lit, chaque reçu désigné est présent) — une archive qui échoue est écartée ;
#   2. les archives sont COPIÉES HORS DU NŒUD (rsync vers LISTDONS_COPIE_DEST, deploy/.env),
#      et le résultat est écrit dans `copie-hors-noeud.etat`, que l'application lit ;
#   3. rotation : 7 archives gardées sur le nœud.
#
#     bash backup-listdons.sh              sauvegarde, relit, éprouve, copie, puis rotation
#     bash backup-listdons.sh --copier     copie hors du nœud seule (installation, reprise)
#     bash backup-listdons.sh --verifier   la dernière archive existe, est récente et se relit,
#                                          et la copie hors du nœud de cette nuit est faite
#     bash backup-listdons.sh --autotest   prouve que tout cela mord (CI, job « Outillage »)
#
#  Isolation (comme le reste de List-dons) : tourne sous le compte de déploiement, ne touche
#  QUE le volume listdons_data (monté en lecture seule) et le dossier backups.
#  N'interagit avec AUCUNE ressource hostachy_*.
#
#  Tâche planifiée : la ligne de cron vit dans deploy/README.md, « Sauvegarde », et
#  nulle part ailleurs. Elle lance ce script par `bash`, jamais directement.
#
#  Qui lit l'état de la sauvegarde :
#   - l'application, à chaque écran : elle lit l'âge de la dernière archive dans ce
#     dossier, monté en lecture seule, et l'affiche (bandeau, onglet Paramètres — #43) ;
#   - deploy-rpi2.sh à chaque déploiement, et quiconque lance --verifier.
#  Personne n'est prévenu s'il n'ouvre pas l'application.
#
#  La copie part avec une clé DÉDIÉE (LISTDONS_COPIE_CLE), qui ne peut sur la machine de
#  destination que DÉPOSER une archive nouvelle : ni lire, ni effacer, ni écraser, ni shell
#  (rrsync -wo -no-del -no-overwrite, deploy/README.md « Copie hors du nœud »).
# =============================================================================
set -euo pipefail

VOLUME="listdons_data"
# Le dossier `backups` voisin de `deploy/` : le même que celui que le Compose monte
# dans le conteneur (`../backups`), où que la copie soit posée.
BACKUP_DIR="${LISTDONS_BACKUP_DIR:-$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)/backups}"
# MOTIF et MAX_HEURES sont repris par prototype/lib/sauvegarde.js, qui juge l'âge pour
# l'écran ; prototype/test/sauvegarde.test.js échoue si les deux divergent.
MOTIF="listdons-*.tar.gz"
KEEP=7                                    # nombre de sauvegardes conservées (1 semaine)
IMAGE="listdons-app:latest"               # image déjà présente (base alpine) — pas de pull
# Seuil de fraîcheur. Régime : le cron passe une fois par 24 h, l'âge de la dernière
# archive va donc de 0 à 24 h sur un nœud sain. Le seuil est AU-DESSUS du régime
# (standards/04 §18) : 24 h + 2 h de marge. L'autotest refuse un seuil qui redescendrait
# sous 25 h.
MAX_HEURES=26
# Ce que la dernière copie hors du nœud a donné : « ok <archive> », « ko <raison> » ou
# « non_configuree », daté par le fichier lui-même. Lu par --verifier et par l'application.
ETAT_COPIE="copie-hors-noeud.etat"

# ── Ce que la sauvegarde et son contrôle partagent ───────────────────────────
# Date de modification en secondes (GNU sur le nœud et dans la CI, BSD sur le poste).
date_fichier() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }

# Décision pure : juger_age <âge en secondes> <seuil en heures> → frais | périmé | inconnu.
# Un âge vide, non numérique ou négatif (horloge fausse) n'est pas un âge : inconnu.
juger_age() {
  case "$1" in ''|*[!0-9]*) echo inconnu; return ;; esac
  if [ "$1" -gt $(( $2 * 3600 )) ]; then echo périmé; else echo frais; fi
}

# compter <chemins…> : ceux qui existent. `ls motif | wc -l` échoue sous pipefail dès
# que le motif ne trouve rien — le cas zéro, précisément celui qu'on compte.
compter() { local n=0 f; for f in "$@"; do if [ -e "$f" ]; then n=$((n+1)); fi; done; echo "$n"; }

# relire <archive> : succès si tar la lit jusqu'au bout et qu'elle contient la base.
# Écrit ce qui a été lu, ou ce qui manque. La liste est lue d'une chaîne, jamais d'un
# tube : sous pipefail, `tar | grep -q` échouerait sur un motif pourtant trouvé.
relire() {
  local liste
  liste=$(tar -tzf "$1" 2>/dev/null) || { echo "illisible par tar"; return 1; }
  grep -qxE '(\./)?db\.json' <<<"$liste" || { echo "sans db.json"; return 1; }
  echo "$(grep -c . <<<"$liste") entrées, db.json présent"
}

# verifier_archive <maintenant, en secondes> — la DERNIÈRE archive, par date de modification.
#   0 : elle existe, a moins de MAX_HEURES et se relit
#   1 : aucune archive, ou la dernière est périmée, illisible ou sans base
#   2 : INCONNU — dossier illisible ou âge non mesurable. Jamais un vert.
# Borne déclarée : la présence de db.json, pas sa validité — l'essai de restauration la
# juge à la création, et une archive qui l'échoue n'entre pas dans le motif ; l'âge est
# celui du fichier, qu'une recopie sans `-p` rajeunirait.
# verifier_copie <maintenant> — même échelle que verifier : 0 faite · 1 KO · 2 INCONNU.
# La tentative de cette nuit, pas une plus ancienne : un état de plus de MAX_HEURES est KO.
verifier_copie() {
  local fichier="$BACKUP_DIR/$ETAT_COPIE" modif ligne
  if [ ! -f "$fichier" ]; then echo "copie hors du nœud INCONNUE : aucun ${ETAT_COPIE} (jamais tentée ?)"; return 2; fi
  modif=$(date_fichier "$fichier") || modif=""
  case "$modif" in ''|*[!0-9]*) echo "copie hors du nœud INCONNUE : date de ${ETAT_COPIE} illisible"; return 2 ;; esac
  ligne=$(head -n 1 "$fichier" 2>/dev/null) || ligne=""
  case "$(juger_age "$(( $1 - modif ))" "$MAX_HEURES")" in
    frais)  ;;
    périmé) echo "copie hors du nœud KO : dernière tentative il y a $(( ($1 - modif) / 3600 )) h (seuil ${MAX_HEURES} h)"; return 1 ;;
    *)      echo "copie hors du nœud INCONNUE : ${ETAT_COPIE} daté du futur — horloge ?"; return 2 ;;
  esac
  case "$ligne" in
    "ok "*)           echo "copie hors du nœud OK : ${ligne#ok }"; return 0 ;;
    "ko "*)           echo "copie hors du nœud KO : ${ligne#ko }"; return 1 ;;
    non_configuree)   echo "copie hors du nœud KO : non configurée (LISTDONS_COPIE_DEST, deploy/.env)"; return 1 ;;
    *)                echo "copie hors du nœud INCONNUE : ${ETAT_COPIE} illisible"; return 2 ;;
  esac
}

# verifier [maintenant] — l'archive (verifier_archive), puis sa copie (verifier_copie).
# Un KO l'emporte sur un INCONNU, qui l'emporte sur un OK.
verifier() {
  local maintenant="${1:-$(date +%s)}" a=0 c=0
  verifier_archive "$maintenant" || a=$?
  if [ -d "$BACKUP_DIR" ]; then verifier_copie "$maintenant" || c=$?; else c=2; fi
  if [ "$a" = 1 ] || [ "$c" = 1 ]; then return 1; fi
  if [ "$a" = 2 ] || [ "$c" = 2 ]; then return 2; fi
  return 0
}

verifier_archive() {
  local maintenant="$1" derniere nom modif age contenu
  if [ ! -d "$BACKUP_DIR" ] || [ ! -r "$BACKUP_DIR" ]; then
    echo "sauvegarde INCONNUE : dossier ${BACKUP_DIR} absent ou illisible"; return 2
  fi
  # shellcheck disable=SC2012,SC2086  # MOTIF est un motif : il doit s'étendre.
  derniere=$(ls -1t "$BACKUP_DIR"/$MOTIF 2>/dev/null | sed -n 1p) || true
  if [ -z "$derniere" ]; then
    echo "sauvegarde KO : aucune archive ${MOTIF} dans ${BACKUP_DIR}"; return 1
  fi
  nom=$(basename "$derniere")
  modif=$(date_fichier "$derniere") || modif=""
  case "$modif" in ''|*[!0-9]*) echo "sauvegarde INCONNUE : date de ${nom} illisible"; return 2 ;; esac
  age=$(( maintenant - modif ))
  case "$(juger_age "$age" "$MAX_HEURES")" in
    frais)  ;;
    périmé) echo "sauvegarde KO : la dernière archive, ${nom}, a $(( age / 3600 )) h (seuil ${MAX_HEURES} h)"; return 1 ;;
    *)      echo "sauvegarde INCONNUE : âge de ${nom} non mesurable (${age} s) — horloge ?"; return 2 ;;
  esac
  if ! contenu=$(relire "$derniere"); then
    echo "sauvegarde KO : la dernière archive, ${nom}, est ${contenu}"; return 1
  fi
  echo "sauvegarde OK : ${nom}, il y a $(( age / 3600 )) h (seuil ${MAX_HEURES} h), ${contenu}"
}

# ── Sauvegarde ───────────────────────────────────────────────────────────────
# Une archive ratée sort du motif : restée là, elle compterait parmi les KEEP plus
# récentes, et la rotation suivante supprimerait une bonne archive à sa place.
# Une seule archive écartée est gardée, la dernière, pour le diagnostic.
ecarter() { # ecarter <fichier> <raison>
  # shellcheck disable=SC2086
  rm -f "$BACKUP_DIR"/${MOTIF}.invalide
  if [ -e "$BACKUP_DIR/$1" ]; then mv "$BACKUP_DIR/$1" "$BACKUP_DIR/$1.invalide"; fi
  echo "[$(date '+%F %T')] backup KO : $1 — $2 ; rotation non faite, les archives précédentes sont gardées" >&2
  exit 1
}

sauvegarder() {
  local ts fichier proprietaire contenu essai copie copie_ko=0 n taille
  mkdir -p "$BACKUP_DIR"
  ts=$(date +%Y%m%d-%H%M%S)
  fichier="listdons-${ts}.tar.gz"
  proprietaire="$(id -u):$(id -g)"

  # Dump via conteneur éphémère : lit le volume, écrit dans le dossier backups monté, puis
  # rend le fichier à l'utilisateur hôte. En root EXPLICITE (`--user 0`) depuis que l'image
  # tourne sous `node` (ticket #48) : la sauvegarde lit tout le volume quel qu'en soit le
  # propriétaire (un fichier resté à root ne la fait pas échouer), volume monté en lecture seule.
  docker run --rm --user 0 --network none \
    -v "${VOLUME}":/data:ro \
    -v "${BACKUP_DIR}":/backup \
    "${IMAGE}" sh -c "tar czf /backup/${fichier} -C /data . && chown ${proprietaire} /backup/${fichier}" \
    || ecarter "$fichier" "le conteneur de sauvegarde a échoué"

  # Relire, puis restaurer à l'essai, AVANT d'annoncer « OK » et AVANT la rotation.
  contenu=$(relire "$BACKUP_DIR/$fichier") || ecarter "$fichier" "archive ${contenu}"
  essai=$(essayer_restauration "$BACKUP_DIR/$fichier" 2>&1) || ecarter "$fichier" "essai de restauration en échec : $(tail -n 1 <<<"$essai")"

  # Copie hors du nœud AVANT la rotation : une archive qui va sortir part d'abord.
  # Son échec n'annule pas la sauvegarde : il s'écrit, et --verifier comme l'écran le disent.
  copie=$(copier) || copie_ko=1

  # Rotation : ne garder que les KEEP plus récentes.
  # shellcheck disable=SC2012,SC2086
  ls -1t "$BACKUP_DIR"/$MOTIF 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f

  # shellcheck disable=SC2086
  n=$(compter "$BACKUP_DIR"/$MOTIF)
  taille=$(du -h "$BACKUP_DIR/$fichier" 2>/dev/null | cut -f1)
  echo "[$(date '+%F %T')] backup OK : ${fichier} (${taille}, ${contenu}, ${essai}) — ${n} sauvegarde(s) conservée(s)"
  echo "[$(date '+%F %T')] ${copie}"
  [ "$copie_ko" = 0 ] || exit 4
}

# essayer_restauration <archive> : l'archive extraite dans un conteneur JETABLE — sans
# réseau, plafonné, sans nom de production, sans le volume de l'instance — et jugée par
# le code de l'application. Code 0 : elle se restaure.
essayer_restauration() {
  # Sous le compte du serveur (`node`, celui de l'image) : l'essai prouve aussi que le compte
  # qui servira la base restaurée sait la lire.
  docker run --rm --user node --network none --cpus 0.5 --memory 128m \
    -v "$1":/essai/archive.tar.gz:ro \
    "${IMAGE}" sh -c 'd=$(mktemp -d) && tar xzf /essai/archive.tar.gz -C "$d" && node lib/restauration.js "$d"'
}

# copier : dépose hors du nœud les archives qui n'y sont pas encore, en gardant leur date
# (`-t` : l'âge jugé là-bas reste celui d'ici). L'état de la copie s'écrit dans tous les cas.
# La destination n'efface ni n'écrase rien (rrsync -no-del -no-overwrite) : la rotation
# d'ici ne la touche pas, et une archive corrompue ici ne remplace pas une bonne là-bas.
copier() {
  local etat="$BACKUP_DIR/$ETAT_COPIE" derniere sortie
  if [ -z "${LISTDONS_COPIE_DEST:-}" ]; then
    echo non_configuree > "$etat"
    echo "copie hors du nœud KO : non configurée (LISTDONS_COPIE_DEST vide, deploy/.env)"; return 1
  fi
  # shellcheck disable=SC2012,SC2086
  derniere=$(ls -1t "$BACKUP_DIR"/$MOTIF 2>/dev/null | sed -n 1p) || true
  if [ -z "$derniere" ]; then echo "ko aucune archive à copier" > "$etat"; echo "copie hors du nœud KO : aucune archive"; return 1; fi
  # shellcheck disable=SC2086
  if sortie=$(rsync -t --timeout=60 \
      -e "ssh -i ${LISTDONS_COPIE_CLE:-$HOME/.ssh/listdons_copie} -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=10" \
      "$BACKUP_DIR"/$MOTIF "$LISTDONS_COPIE_DEST" 2>&1); then
    echo "ok $(basename "$derniere")" > "$etat"
    echo "copie hors du nœud OK : jusqu'à $(basename "$derniere")"
  else
    sortie=$(tail -n 1 <<<"$sortie" | tr -d '\r'); echo "ko rsync : ${sortie:-sans message}" > "$etat"
    echo "copie hors du nœud KO : rsync : ${sortie:-sans message}"; return 1
  fi
}

# La configuration du nœud (destination et clé de la copie), jamais versionnée.
lire_env() {
  local env
  env="$(dirname -- "$0")/.env"
  if [ -f "$env" ]; then set -a; . "$env"; set +a; fi
}

# ── Autotest de --verifier : de vraies archives, dans un dossier jetable ─────
autotest() {
  local tmp ok=0 ko=0 base entree restauration
  # L'essai de restauration est jugé par le vrai module de l'application, lancé par node.
  restauration="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)/prototype/lib/restauration.js"
  if ! command -v node >/dev/null || [ ! -f "$restauration" ]; then
    echo "backup-listdons --autotest INCONNU : node ou ${restauration} absent" >&2; return 2
  fi
  tmp=$(mktemp -d)
  # Le chemin est figé dans le piège : à la sortie du script, `tmp` n'existe plus.
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  mkdir -p "$tmp/src/uploads"
  # Une base fictive complète, dont le reçu est présent : elle se restaure.
  echo '{"utilisateur":{"identifiant":"essai"},"exercices":[],"beneficiaires":[],"dons":[{"id":"d1","justificatifs":[{"fichier":"r1.pdf"}]}]}' > "$tmp/src/db.json"
  echo recu > "$tmp/src/uploads/r1.pdf"
  mkdir -p "$tmp/cassee/uploads" && echo '{"dons": [' > "$tmp/cassee/db.json"

  # fabriquer <dossier> <nom> <AAAAMMJJhhmm> <bonne|tronquée|sans-base>
  fabriquer() {
    mkdir -p "$1"
    case "$4" in
      sans-base) tar czf "$1/$2" -C "$tmp/src" ./uploads ;;
      *)         tar czf "$1/$2" -C "$tmp/src" . ;;
    esac
    if [ "$4" = tronquée ]; then
      head -c $(( $(wc -c < "$1/$2") / 2 )) "$1/$2" > "$1/$2.t" && mv "$1/$2.t" "$1/$2"
    fi
    touch -t "$3" "$1/$2"
  }
  # cas <libellé> <code attendu> <dossier> <heures écoulées depuis la plus récente>
  # La copie hors du nœud y est faite, à la même heure que l'archive : seule l'archive est jugée.
  cas() {
    local code=0 sortie recente
    BACKUP_DIR="$3"
    # shellcheck disable=SC2012,SC2086
    recente=$(ls -1t "$3"/$MOTIF 2>/dev/null | sed -n 1p) || true
    if [ -n "$recente" ]; then base=$(date_fichier "$recente"); else base=$(date +%s); fi
    if [ -d "$3" ]; then
      echo "ok copie" > "$3/$ETAT_COPIE"
      if [ -n "$recente" ]; then touch -r "$recente" "$3/$ETAT_COPIE"; else touch -t "$(date -r "$base" +%Y%m%d%H%M.%S 2>/dev/null || date -d "@$base" +%Y%m%d%H%M.%S)" "$3/$ETAT_COPIE"; fi
    fi
    sortie=$(verifier $(( base + $4 * 3600 ))) || code=$?
    if [ "$code" = "$2" ]; then ok=$((ok+1)); else
      ko=$((ko+1)); echo "KO : « $1 » — code attendu $2, obtenu $code : $sortie" >&2; fi
  }

  fabriquer "$tmp/a" listdons-20260115-041501.tar.gz 202601150415 bonne
  cas "archive d'il y a 1 h"                         0 "$tmp/a" 1
  cas "archive de 25 h (cron en retard d'une heure)" 0 "$tmp/a" 25
  cas "archive de 27 h (une nuit manquée)"           1 "$tmp/a" 27
  cas "archive de 38 jours (la panne du ticket #28)" 1 "$tmp/a" 912
  cas "archive datée du futur (horloge fausse)"      2 "$tmp/a" -3

  mkdir -p "$tmp/vide"
  cas "dossier sans archive"                         1 "$tmp/vide" 0
  cas "dossier absent"                               2 "$tmp/absent" 0

  fabriquer "$tmp/b" listdons-20260115-041501.tar.gz 202601150415 tronquée
  cas "archive récente tronquée"                     1 "$tmp/b" 1
  fabriquer "$tmp/c" listdons-20260115-041501.tar.gz 202601150415 sans-base
  cas "archive récente sans db.json"                 1 "$tmp/c" 1
  # C'est la dernière qui est jugée : une bonne archive plus ancienne ne la rattrape pas.
  fabriquer "$tmp/d" listdons-20260114-041501.tar.gz 202601140415 bonne
  fabriquer "$tmp/d" listdons-20260115-041501.tar.gz 202601150415 tronquée
  cas "dernière tronquée, précédente bonne"          1 "$tmp/d" 1

  # La copie hors du nœud, sur une archive de cette nuit qui, elle, est bonne.
  # cas_copie <libellé> <code> <contenu de l'état | ABSENT> <heures écoulées> [date de l'état, si plus vieille]
  cas_copie() {
    local code=0 sortie d="$tmp/copie"
    BACKUP_DIR="$d"; rm -rf "$d"
    fabriquer "$d" listdons-20260115-041501.tar.gz 202601150415 bonne
    base=$(date_fichier "$d/listdons-20260115-041501.tar.gz")
    if [ "$3" != ABSENT ]; then
      printf '%s\n' "$3" > "$d/$ETAT_COPIE"
      if [ -n "${5:-}" ]; then touch -t "$5" "$d/$ETAT_COPIE"; else touch -r "$d/listdons-20260115-041501.tar.gz" "$d/$ETAT_COPIE"; fi
    fi
    sortie=$(verifier $(( base + $4 * 3600 ))) || code=$?
    if [ "$code" = "$2" ]; then ok=$((ok+1)); else
      ko=$((ko+1)); echo "KO : « $1 » — code attendu $2, obtenu $code : $sortie" >&2; fi
  }
  cas_copie "copie faite cette nuit"                       0 "ok listdons-20260115-041501.tar.gz" 1
  cas_copie "copie en échec"                               1 "ko rsync : Connection timed out" 1
  cas_copie "copie non configurée"                         1 non_configuree 1
  cas_copie "copie jamais tentée"                          2 ABSENT 1
  cas_copie "état de copie illisible"                      2 "n'importe quoi" 1
  cas_copie "copie d'avant-hier, archive de cette nuit"    1 "ok listdons-20260114-041501.tar.gz" 3 202601140415
  cas_copie "archive périmée, copie jamais tentée : KO"    1 ABSENT 27

  # La décision seule, sur ce qu'une mesure ratée lui passerait.
  for entree in "" "abc" "-5"; do
    if [ "$(juger_age "$entree" "$MAX_HEURES")" = inconnu ]; then ok=$((ok+1)); else
      ko=$((ko+1)); echo "KO : juger_age « $entree » doit rendre inconnu" >&2; fi
  done
  # Le seuil reste au-dessus du régime (une archive par 24 h).
  if [ "$MAX_HEURES" -ge 25 ]; then ok=$((ok+1)); else
    ko=$((ko+1)); echo "KO : MAX_HEURES=$MAX_HEURES est sous le régime du cron (24 h)" >&2; fi

  # La sauvegarde elle-même, avec un FAUX conteneur : `docker` devient une fonction,
  # le vrai n'est jamais appelé. Ce qui est éprouvé : ce que la rotation supprime.
  # Non couvert : le vrai `docker run` (volume, image, droits) — il ne se constate
  # que sur le nœud.
  # L'essai de restauration, lui, est le vrai : extraction, puis le module de l'application.
  # La copie va dans un dossier « distant » qui, comme rrsync -no-overwrite, n'écrase rien.
  local faux faux_copie
  docker() {
    local cible="${*: -1}" a archive x
    case "$cible" in
      *restauration.js*)
        for a in "$@"; do case "$a" in *:/essai/archive.tar.gz:ro) archive="${a%%:/essai/*}" ;; esac; done
        x=$(mktemp -d "$tmp/essai.XXXXXX")
        tar xzf "$archive" -C "$x" && node "$restauration" "$x"; return ;;
    esac
    cible="${cible#*tar czf /backup/}"; cible="$BACKUP_DIR/${cible%% *}"
    case "$faux" in
      bonne)    tar czf "$cible" -C "$tmp/src" . ;;
      cassée)   tar czf "$cible" -C "$tmp/cassee" . ;;
      tronquée) tar czf "$cible" -C "$tmp/src" . && head -c 40 "$cible" > "$cible.t" && mv "$cible.t" "$cible" ;;
      échec)    echo partiel > "$cible"; return 1 ;;
    esac
  }
  rsync() {
    local dest="${*: -1}" f
    if [ "$faux_copie" = échec ]; then echo "ssh: connect to host destination port 22: Connection timed out" >&2; return 255; fi
    for f in "$@"; do case "$f" in *.tar.gz) [ -e "$dest/$(basename "$f")" ] || cp -p "$f" "$dest/" ;; esac; done
  }
  # cas_rotation <libellé> <faux conteneur> <fausse copie> <code> <archives attendues>
  #              <la plus ancienne reste ?> <écartées> <archives copiées> <état de la copie>
  cas_rotation() {
    local code=0 j n ancienne=non ecartees copiees etat
    faux="$2"; faux_copie="$3"; BACKUP_DIR="$tmp/rotation"
    rm -rf "$BACKUP_DIR" "$tmp/distant"; mkdir -p "$tmp/distant"
    for j in 1 2 3 4 5 6 7; do fabriquer "$BACKUP_DIR" "listdons-2026010${j}-041501.tar.gz" "2026010${j}0415" bonne; done
    ( LISTDONS_COPIE_DEST="$tmp/distant"; sauvegarder ) > "$tmp/sortie" 2>&1 || code=$?
    # shellcheck disable=SC2086
    n=$(compter "$BACKUP_DIR"/$MOTIF); ecartees=$(compter "$BACKUP_DIR"/${MOTIF}.invalide)
    # shellcheck disable=SC2086
    copiees=$(compter "$tmp/distant"/$MOTIF); etat=$(cut -d' ' -f1 "$BACKUP_DIR/$ETAT_COPIE" 2>/dev/null || echo absent)
    [ -e "$BACKUP_DIR/listdons-20260101-041501.tar.gz" ] && ancienne=oui
    if [ "$code $n $ancienne $ecartees $copiees $etat" = "$4 $5 $6 $7 $8 $9" ]; then ok=$((ok+1)); else
      ko=$((ko+1)); echo "KO : « $1 » — attendu « $4 $5 $6 $7 $8 $9 », obtenu « $code $n $ancienne $ecartees $copiees $etat » (code, archives, plus ancienne, écartées, copiées, état de la copie)" >&2
      sed 's/^/    /' "$tmp/sortie" >&2; fi
    # « backup OK » ne s'écrit que sur une archive relue et éprouvée (code 0, ou 4 : copie KO).
    if grep -q "backup OK" "$tmp/sortie"; then [ "$4" = 0 ] || [ "$4" = 4 ] || { ko=$((ko+1)); echo "KO : « $1 » annonce « backup OK »" >&2; }
    else [ "$4" != 0 ] || { ko=$((ko+1)); echo "KO : « $1 » n'annonce pas « backup OK »" >&2; }; fi
  }
  # Bonne archive : les 8 partent hors du nœud AVANT que la plus ancienne ne sorte d'ici.
  cas_rotation "archive éprouvée : copiée, la plus ancienne des 8 est retirée"  bonne    ok     0 7 non 0 8 ok
  cas_rotation "copie en échec : sauvegarde gardée, code 4, état ko"           bonne    échec  4 7 non 0 0 ko
  cas_rotation "base cassée : écartée par l'essai, rien copié ni retiré"       cassée   ok     1 7 oui 1 0 absent
  cas_rotation "archive tronquée : écartée, aucune ancienne retirée"           tronquée ok     1 7 oui 1 0 absent
  cas_rotation "conteneur en échec : reste écarté, rien de retiré"             échec    ok     1 7 oui 1 0 absent
  ( faux=bonne; faux_copie=ok; BACKUP_DIR="$tmp/rotation"; LISTDONS_COPIE_DEST=""; copier ) > "$tmp/sortie" 2>&1 || true
  if [ "$(cat "$tmp/rotation/$ETAT_COPIE")" = non_configuree ]; then ok=$((ok+1)); else
    ko=$((ko+1)); echo "KO : sans destination, l'état de la copie doit dire non_configuree" >&2; fi
  unset -f docker rsync

  echo "backup-listdons --autotest : $ok OK, $ko KO"
  [ "$ok" -gt 0 ] || { echo "KO : aucun cas jugé — l'autotest n'a pas tourné" >&2; return 1; }
  [ "$ko" -eq 0 ]
}

case "${1:-}" in
  "")         lire_env; sauvegarder ;;
  --copier)   lire_env; copier ;;
  --verifier) verifier ;;
  --autotest) autotest ;;
  *)          echo "usage : bash backup-listdons.sh [--copier | --verifier | --autotest]" >&2; exit 64 ;;
esac
