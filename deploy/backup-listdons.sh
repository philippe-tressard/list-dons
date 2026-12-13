#!/usr/bin/env bash
# =============================================================================
#  backup-listdons.sh — Sauvegarde quotidienne ISOLÉE du volume listdons_data.
#
#  Dump (base JSON + uploads + secret) du volume Docker `listdons_data` vers le
#  dossier `backups` voisin de `deploy/` (~/list-dons/backups sur le nœud), en .tar.gz
#  horodaté, avec rotation.
#
#     bash backup-listdons.sh              sauvegarde, RELIT l'archive, puis rotation
#     bash backup-listdons.sh --verifier   la dernière archive existe, est récente et se relit
#     bash backup-listdons.sh --autotest   prouve que --verifier mord (CI, job « Outillage »)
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

# verifier [maintenant, en secondes] — la DERNIÈRE archive, par date de modification.
#   0 : elle existe, a moins de MAX_HEURES et se relit
#   1 : aucune archive, ou la dernière est périmée, illisible ou sans base
#   2 : INCONNU — dossier illisible ou âge non mesurable. Jamais un vert.
# Borne déclarée : la présence de db.json, pas sa validité ; l'âge est celui du
# fichier, qu'une recopie sans `-p` rajeunirait.
verifier() {
  local maintenant="${1:-$(date +%s)}" derniere nom modif age contenu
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
  local ts fichier proprietaire contenu n taille
  mkdir -p "$BACKUP_DIR"
  ts=$(date +%Y%m%d-%H%M%S)
  fichier="listdons-${ts}.tar.gz"
  proprietaire="$(id -u):$(id -g)"

  # Dump via conteneur éphémère : lit le volume (root interne), écrit dans le
  # dossier backups monté, puis rend le fichier à l'utilisateur hôte.
  docker run --rm \
    -v "${VOLUME}":/data:ro \
    -v "${BACKUP_DIR}":/backup \
    "${IMAGE}" sh -c "tar czf /backup/${fichier} -C /data . && chown ${proprietaire} /backup/${fichier}" \
    || ecarter "$fichier" "le conteneur de sauvegarde a échoué"

  # Relire AVANT d'annoncer « OK » et AVANT la rotation.
  contenu=$(relire "$BACKUP_DIR/$fichier") || ecarter "$fichier" "archive ${contenu}"

  # Rotation : ne garder que les KEEP plus récentes.
  # shellcheck disable=SC2012,SC2086
  ls -1t "$BACKUP_DIR"/$MOTIF 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f

  # shellcheck disable=SC2086
  n=$(compter "$BACKUP_DIR"/$MOTIF)
  taille=$(du -h "$BACKUP_DIR/$fichier" 2>/dev/null | cut -f1)
  echo "[$(date '+%F %T')] backup OK : ${fichier} (${taille}, ${contenu}) — ${n} sauvegarde(s) conservée(s)"
}

# ── Autotest de --verifier : de vraies archives, dans un dossier jetable ─────
autotest() {
  local tmp ok=0 ko=0 base entree
  tmp=$(mktemp -d)
  # Le chemin est figé dans le piège : à la sortie du script, `tmp` n'existe plus.
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  mkdir -p "$tmp/src/uploads"
  echo '{"dons":[]}' > "$tmp/src/db.json"
  echo recu > "$tmp/src/uploads/r1.pdf"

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
  cas() {
    local code=0 sortie recente
    BACKUP_DIR="$3"
    # shellcheck disable=SC2012,SC2086
    recente=$(ls -1t "$3"/$MOTIF 2>/dev/null | sed -n 1p) || true
    if [ -n "$recente" ]; then base=$(date_fichier "$recente"); else base=$(date +%s); fi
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
  local faux
  docker() {
    local cible="${*: -1}"
    cible="${cible#*tar czf /backup/}"; cible="$BACKUP_DIR/${cible%% *}"
    case "$faux" in
      bonne)    tar czf "$cible" -C "$tmp/src" . ;;
      tronquée) tar czf "$cible" -C "$tmp/src" . && head -c 40 "$cible" > "$cible.t" && mv "$cible.t" "$cible" ;;
      échec)    echo partiel > "$cible"; return 1 ;;
    esac
  }
  # cas_rotation <libellé> <faux conteneur> <code> <archives attendues> <la plus ancienne reste ?> <écartées>
  cas_rotation() {
    local code=0 j n ancienne=non ecartees
    faux="$2"; BACKUP_DIR="$tmp/rotation"
    rm -rf "$BACKUP_DIR"
    for j in 1 2 3 4 5 6 7; do fabriquer "$BACKUP_DIR" "listdons-2026010${j}-041501.tar.gz" "2026010${j}0415" bonne; done
    ( sauvegarder ) > "$tmp/sortie" 2>&1 || code=$?
    # shellcheck disable=SC2086
    n=$(compter "$BACKUP_DIR"/$MOTIF); ecartees=$(compter "$BACKUP_DIR"/${MOTIF}.invalide)
    [ -e "$BACKUP_DIR/listdons-20260101-041501.tar.gz" ] && ancienne=oui
    if [ "$code $n $ancienne $ecartees" = "$3 $4 $5 $6" ]; then ok=$((ok+1)); else
      ko=$((ko+1)); echo "KO : « $1 » — attendu « $3 $4 $5 $6 », obtenu « $code $n $ancienne $ecartees » (code, archives, plus ancienne, écartées)" >&2
      sed 's/^/    /' "$tmp/sortie" >&2; fi
    # « backup OK » ne s'écrit que sur une archive relue.
    if grep -q "backup OK" "$tmp/sortie"; then [ "$3" = 0 ] || { ko=$((ko+1)); echo "KO : « $1 » annonce « backup OK »" >&2; }
    else [ "$3" != 0 ] || { ko=$((ko+1)); echo "KO : « $1 » n'annonce pas « backup OK »" >&2; }; fi
  }
  cas_rotation "archive relue : la plus ancienne des 8 est retirée"  bonne    0 7 non 0
  cas_rotation "archive tronquée : écartée, aucune ancienne retirée" tronquée 1 7 oui 1
  cas_rotation "conteneur en échec : reste écarté, rien de retiré"   échec    1 7 oui 1
  unset -f docker

  echo "backup-listdons --autotest : $ok OK, $ko KO"
  [ "$ok" -gt 0 ] || { echo "KO : aucun cas jugé — l'autotest n'a pas tourné" >&2; return 1; }
  [ "$ko" -eq 0 ]
}

case "${1:-}" in
  "")         sauvegarder ;;
  --verifier) verifier ;;
  --autotest) autotest ;;
  *)          echo "usage : bash backup-listdons.sh [--verifier | --autotest]" >&2; exit 64 ;;
esac
