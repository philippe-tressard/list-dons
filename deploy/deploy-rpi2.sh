#!/usr/bin/env bash
# =============================================================================
#  deploy-rpi2.sh — Déploie List-dons sur le RPi2 SANS interférer avec 5Hostachy.
#
#  Garde-fous (exigence non négociable, cf. specs §8.1) :
#   - projet Compose dédié "listdons" (conteneurs/réseau/volumes préfixés)
#   - n'expose JAMAIS 80/443 — jugé sur la configuration RÉSOLUE par Compose
#     (`docker compose config`), pas sur le texte du fichier ; ne touche AUCUNE
#     ressource hostachy_*
#   - contrôle AVANT/APRÈS : si l'état de 5Hostachy régresse -> rollback + abort.
#     Le contrôle APRÈS tourne AUSSI quand `docker compose up` échoue (ticket #39) :
#     un `up` raté à mi-chemin est précisément celui qui peut avoir touché le voisin.
#   - en fin de déploiement, la sauvegarde : dernière archive récente et lisible,
#     sinon le script finit en échec (code 3) sans rien défaire
#
#   - en fin de déploiement aussi, le chemin HTTPS (Caddy, ticket #48) : il répond avec un
#     certificat de l'autorité interne, sinon code 4 — le port HTTP reste servi
#
#  Codes : 0 OK · 1 abandon (garde-fou, ou régression de 5Hostachy → rollback)
#          2 `up` en échec, 5Hostachy intact · 3 déployé, sauvegarde pas à jour
#          4 déployé, HTTPS ne répond pas (HTTP servi)
#
#  Usage (sur le RPi2, dans ce dossier) :
#     cp .env.example .env   # ajuster si besoin
#     bash deploy-rpi2.sh
#     bash deploy-rpi2.sh --autotest   # CI, job « Outillage » : doubles de docker, ss, curl
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE="docker-compose.rpi2.yml"

red()  { printf '\033[31m%s\033[0m\n' "$*"; }
grn()  { printf '\033[32m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }

# --- Snapshots de l'état de 5Hostachy ---------------------------------------
snap_hostachy() { docker ps --filter "name=hostachy" --format '{{.Names}}={{.State}}' | sort; }
port_busy()     { ss -Hltn "sport = :$1" 2>/dev/null | grep -q . && echo "up" || echo "down"; }
# « skip » : aucune URL déclarée. Le contrôle ne s'exécute pas, et le relevé le dit.
hostachy_health() {
  [ -z "$HOSTACHY_HEALTH_URL" ] && { echo "skip"; return; }
  curl -fsk --max-time 5 "$HOSTACHY_HEALTH_URL" >/dev/null 2>&1 && echo "ok" || echo "ko"
}

# Décision pure : juger_regression <conteneurs avant> <après> <80 avant> <80 après>
#   <443 avant> <443 après> <santé avant> <santé après> → les régressions, séparées
#   par des espaces ; rien si 5Hostachy est intact. Seul ce qui marchait AVANT et ne
#   marche plus APRÈS est une régression : un port déjà libre n'en est pas une.
juger_regression() {
  local reg=""
  [ "$2" != "$1" ] && reg="$reg conteneurs-hostachy"
  [ "$3" = "up" ] && [ "$4" != "up" ] && reg="$reg port80"
  [ "$5" = "up" ] && [ "$6" != "up" ] && reg="$reg port443"
  [ "$7" = "ok" ] && [ "$8" != "ok" ] && reg="$reg health"
  echo "${reg# }"
}

# Garde 80/443 sur ce que Compose publiera vraiment : variables résolues, toutes les
# écritures (`"80:8080"`, `- 80:8080`, `"0.0.0.0:80:8080"`, forme longue) ramenées à
# `"published":"80"`. Une configuration que Compose ne sait pas résoudre est un abandon.
ports_interdits() {
  local config
  config=$(docker compose -f "$COMPOSE" config --format json) || { echo "configuration Compose illisible"; return 1; }
  config=$(tr -d ' \n' <<<"$config")
  if grep -Eq '"published":"?(80|443)"?[,}]' <<<"$config"; then echo "le compose publie 80 ou 443 sur l'hôte"; return 1; fi
  grep -q '"published"' <<<"$config" || { echo "aucun port publié lu dans la configuration (INCONNU)"; return 1; }
}

# Lu ici en plus de l'application, qui n'en montre que l'âge (bandeau, ticket #43).
verifier_sauvegarde() { bash backup-listdons.sh --verifier; }

# Le chemin HTTPS répond-il, avec un certificat de l'autorité interne valide pour la première
# adresse de LISTDONS_HOTES ? Le certificat se vérifie (--cacert), jamais -k : un certificat
# émis pour un autre nom serait refusé par les appareils, il doit l'être ici. Caddy émet ses
# certificats au démarrage : quelques secondes de patience.
verifier_https() {
  local url racine i
  url="$(printf '%s' "${LISTDONS_HOTES%%,*}" | tr -d ' ')"
  racine="$(mktemp)"
  for i in $(seq 1 15); do
    if docker exec listdons_caddy cat /data/caddy/pki/authorities/local/root.crt > "$racine" 2>/dev/null \
      && curl -fs --max-time 5 --cacert "$racine" "$url/api/session" | grep -q '"version"'; then
      rm -f "$racine"; echo "HTTPS OK : $url (certificat de l'autorité interne)"; return 0
    fi
    sleep 2
  done
  rm -f "$racine"; echo "HTTPS KO : $url ne répond pas avec un certificat de l'autorité interne"; return 1
}

deployer() {
  [ -f .env ] && set -a && . ./.env && set +a
  # Une valeur à espace non citée est coupée par le shell sans un mot (premier déploiement
  # HTTPS, 15/12/2026) : déclarée dans .env, elle doit avoir été lue.
  if [ -f .env ] && grep -Eq '^LISTDONS_HOTES=.+' .env && [ -z "${LISTDONS_HOTES:-}" ]; then
    red "ABORT : LISTDONS_HOTES est dans .env mais n'a pas été lu — mettre la valeur entre guillemets."; exit 1
  fi
  LISTDONS_PORT="${LISTDONS_PORT:-8080}"
  LISTDONS_HOTES="${LISTDONS_HOTES:-https://localhost:8443}"
  HOSTACHY_HEALTH_URL="${HOSTACHY_HEALTH_URL:-}"

  # --- 0. Garde-fou : ne jamais réclamer 80/443 ------------------------------
  if [ "$LISTDONS_PORT" = "80" ] || [ "$LISTDONS_PORT" = "443" ]; then
    red "ABORT : LISTDONS_PORT=$LISTDONS_PORT interdit (réservé à 5Hostachy)."; exit 1
  fi
  # Une valeur à espace non citée dans .env est coupée par le shell : la première adresse doit
  # être une URL https:// complète, sinon la vérification HTTPS jugerait une autre adresse.
  case "$LISTDONS_HOTES" in
    https://*) ;;
    *) red "ABORT : LISTDONS_HOTES='$LISTDONS_HOTES' — attendu \"https://<adresse>:8443[, …]\", entre guillemets dans .env."; exit 1 ;;
  esac
  local motif
  if ! motif=$(ports_interdits); then red "ABORT : $motif — interdit."; exit 1; fi

  echo "== Contrôle AVANT (5Hostachy) =="
  local BEFORE_CONT BEFORE_80 BEFORE_443 BEFORE_H AFTER_CONT AFTER_80 AFTER_443 AFTER_H REG up_code=0
  BEFORE_CONT="$(snap_hostachy)"; BEFORE_80="$(port_busy 80)"; BEFORE_443="$(port_busy 443)"; BEFORE_H="$(hostachy_health)"
  info "conteneurs hostachy_* :"; echo "${BEFORE_CONT:-  (aucun)}" | sed 's/^/    /'
  info "port 80=$BEFORE_80  port 443=$BEFORE_443  health=$BEFORE_H"
  [ "$BEFORE_H" = skip ] && info "santé de 5Hostachy : non contrôlée : HOSTACHY_HEALTH_URL vide (.env) — conteneurs et ports seulement."

  # --- Dossier des sauvegardes ----------------------------------------------
  # Monté en lecture seule dans le conteneur, qui y lit l'âge de la dernière archive
  # (bandeau de l'application, ticket #43). Il doit exister AVANT `up` et appartenir à ce
  # compte : créé par Docker, il serait à root, et la sauvegarde nocturne n'y écrirait plus.
  mkdir -p ../backups
  if [ ! -w ../backups ]; then
    red "ABORT : ../backups n'est pas inscriptible par $(id -un) — la sauvegarde n'y écrirait pas."; exit 1
  fi

  # --- Déploiement (projet isolé) -------------------------------------------
  # Son échec ne sort PAS du script : le contrôle APRÈS passe d'abord (ticket #39).
  echo "== Déploiement de List-dons (projet 'listdons', port $LISTDONS_PORT) =="
  docker compose -f "$COMPOSE" up -d --build || up_code=$?

  # --- Contrôle APRÈS ---------------------------------------------------------
  sleep 3
  echo "== Contrôle APRÈS (5Hostachy inchangé ?) =="
  AFTER_CONT="$(snap_hostachy)"; AFTER_80="$(port_busy 80)"; AFTER_443="$(port_busy 443)"; AFTER_H="$(hostachy_health)"
  info "port 80=$AFTER_80  port 443=$AFTER_443  health=$AFTER_H"

  REG="$(juger_regression "$BEFORE_CONT" "$AFTER_CONT" "$BEFORE_80" "$AFTER_80" "$BEFORE_443" "$AFTER_443" "$BEFORE_H" "$AFTER_H")"
  if [ -n "$REG" ]; then
    red "!! RÉGRESSION détectée sur 5Hostachy : $REG"
    red "!! Rollback de List-dons (docker compose down)…"
    docker compose -f "$COMPOSE" down || true
    red "Rollback effectué. 5Hostachy prioritaire — rien n'est laissé en place."
    exit 1
  fi
  if [ "$up_code" != 0 ]; then
    red "!! docker compose up a échoué (code $up_code). 5Hostachy intact (contrôle APRÈS ci-dessus)."
    red "!! List-dons n'est pas déployé : état des conteneurs ci-dessous, journal de compose plus haut."
    docker compose -f "$COMPOSE" ps || true
    exit 2
  fi

  grn "OK : List-dons déployé, 5Hostachy intact."
  local IP
  IP="$(hostname -I 2>/dev/null | awk '{print $1}')" || IP=""
  echo "Accès LAN : http://${IP:-<ip-du-rpi2>}:$LISTDONS_PORT · HTTPS : $LISTDONS_HOTES"
  echo "État List-dons :"; docker compose -f "$COMPOSE" ps

  # --- HTTPS (Caddy) : un échec n'arrête rien, HTTP reste servi ; il fait finir en code 4 ---
  local https_code=0
  echo "== HTTPS (Caddy, autorité interne) =="
  if ! verifier_https; then
    red "!! List-dons est servi en HTTP, mais pas en HTTPS (ligne ci-dessus) : docker logs listdons_caddy."
    https_code=4
  fi

  # --- Sauvegarde : la dernière archive est-elle récente et lisible ? --------
  # Vient APRÈS le déploiement et le contrôle de 5Hostachy : elle ne bloque ni l'un
  # ni l'autre, elle fait finir en échec.
  echo "== Sauvegarde (dernière archive) =="
  if ! verifier_sauvegarde; then
    red "!! List-dons est déployé, mais sa sauvegarde n'est pas à jour (ligne ci-dessus)."
    red "!! Tâche planifiée et lancement à la main : README, « Sauvegarde »."
    exit 3
  fi
  return "$https_code"
}

# ── Autotest : le vrai déroulé, avec des doubles de docker, ss, curl, sleep ───
# Aucun vrai docker n'est appelé : chaque commande est une fonction du test, qui
# rend l'état « avant » jusqu'au `up`, puis l'état « après » du cas.
autotest() {
  local ok=0 ko=0 tmp sortie code
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  # Le cas : ce que voient les doubles. phase=avant jusqu'au `up`, puis apres.
  local phase cont_av cont_ap p80_av p80_ap h_av h_ap up_rend publie publie_https https_rend sauvegarde_rend journal
  docker() {
    echo "docker $*" >> "$journal"
    case "$*" in
      "ps --filter name=hostachy"*) if [ "$phase" = avant ]; then printf '%s\n' "$cont_av"; else printf '%s\n' "$cont_ap"; fi ;;
      *" config --format json") printf '{"name":"listdons","services":{"app":{"ports":[{"mode":"ingress",%s"target":8080,"published":"%s","protocol":"tcp"}]},"caddy":{"ports":[{"mode":"ingress","target":8443,"published":"%s","protocol":"tcp"}]}}}\n' "${publie_ip:+\"host_ip\":\"$publie_ip\",}" "$publie" "$publie_https" ;;
      *" up -d --build") phase=apres; return "$up_rend" ;;
      *) return 0 ;;
    esac
  }
  ss() {
    local etat; if [ "$phase" = avant ]; then etat="$p80_av"; else etat="$p80_ap"; fi
    case "$*" in *":80") [ "$etat" = up ] && echo "LISTEN 0 4096 *:80 *:*" ;; esac
    return 0
  }
  curl() { local etat; if [ "$phase" = avant ]; then etat="$h_av"; else etat="$h_ap"; fi; [ "$etat" = ok ]; }
  sleep() { :; }
  hostname() { echo 192.0.2.10; }
  verifier_sauvegarde() { return "$sauvegarde_rend"; }
  verifier_https() { return "$https_rend"; }

  # cas <libellé> <code attendu> <rollback attendu oui|non> <APRÈS attendu oui|non> <up appelé oui|non>
  #     puis les variables du cas, en affectations : cont_ap=… up_rend=… etc.
  cas() {
    local libelle="$1" attendu="$2" rollback="$3" apres="$4" up="$5" obtenu r a u; shift 5
    phase=avant; cont_av="hostachy_app=running"; cont_ap="$cont_av"; p80_av=up; p80_ap=up
    h_av=ok; h_ap=ok; up_rend=0; publie=8080; publie_https=8443; publie_ip=""; sauvegarde_rend=0; https_rend=0; LISTDONS_PORT=""; LISTDONS_HOTES=""
    HOSTACHY_HEALTH_URL="http://127.0.0.1/api/health"
    local v; for v in "$@"; do eval "$v"; done
    journal="$tmp/journal"; : > "$journal"
    set +e; ( set -e; deployer ) > "$tmp/sortie" 2>&1; obtenu=$?; set -e
    grep -q "compose -f $COMPOSE down" "$journal" && r=oui || r=non
    grep -q "Contrôle APRÈS" "$tmp/sortie" && a=oui || a=non
    grep -q " up -d --build" "$journal" && u=oui || u=non
    if [ "$obtenu $r $a $u" = "$attendu $rollback $apres $up" ]; then ok=$((ok+1)); else
      ko=$((ko+1)); echo "KO : « $libelle » — attendu « $attendu $rollback $apres $up », obtenu « $obtenu $r $a $u » (code, rollback, APRÈS, up)" >&2
      sed 's/^/    /' "$tmp/sortie" >&2; fi
  }
  # Le .env du nœud n'existe pas en CI ; HOSTACHY_HEALTH_URL vient du cas.
  [ ! -f .env ] || { echo "deploy-rpi2 --autotest INCONNU : un .env est présent, il fausserait les cas" >&2; return 2; }

  cas "déploiement nominal"                               0 non oui oui
  cas "up en échec, voisin intact : APRÈS passe, code 2"  2 non oui oui up_rend=1
  cas "up en échec ET conteneur voisin disparu"           1 oui oui oui up_rend=1 cont_ap=""
  cas "conteneur voisin arrêté après up"                  1 oui oui oui cont_ap="hostachy_app=exited"
  cas "port 80 perdu après up"                            1 oui oui oui p80_ap=down
  cas "port 80 déjà libre avant : pas une régression"     0 non oui oui p80_av=down p80_ap=down
  cas "santé passée de ok à ko"                           1 oui oui oui h_ap=ko
  cas "santé non déclarée : pas de faux vert, ni de rollback" 0 non oui oui HOSTACHY_HEALTH_URL="" h_ap=ko
  cas "le compose publie 80 : abandon avant up"           1 non non non publie=80
  cas "le compose publie 443 sur 0.0.0.0 : abandon"       1 non non non publie=443 publie_ip=0.0.0.0
  cas "LISTDONS_PORT=443 : abandon avant up"              1 non non non LISTDONS_PORT=443
  cas "déployé, sauvegarde pas à jour : code 3"           3 non oui oui sauvegarde_rend=1
  cas "déployé, HTTPS muet : code 4, sans rollback"       4 non oui oui https_rend=1
  cas "HTTPS muet ET sauvegarde pas à jour : code 3"      3 non oui oui https_rend=1 sauvegarde_rend=1
  cas "Caddy publié sur 443 : abandon avant up"           1 non non non publie_https=443
  cas "LISTDONS_HOTES sans https:// : abandon avant up"  1 non non non LISTDONS_HOTES=192.0.2.10:8443
  unset LISTDONS_PORT LISTDONS_HOTES

  # La santé non déclarée se DIT dans le relevé.
  phase=avant; HOSTACHY_HEALTH_URL=""; up_rend=0; publie=8080; publie_https=8443; publie_ip=""; sauvegarde_rend=0; https_rend=0
  cont_av=x; cont_ap=x; p80_av=up; p80_ap=up; journal="$tmp/journal"
  set +e; ( set -e; deployer ) > "$tmp/sortie" 2>&1; set -e
  if grep -q "santé de 5Hostachy : non contrôlée" "$tmp/sortie"; then ok=$((ok+1)); else
    ko=$((ko+1)); echo "KO : une santé non déclarée doit se dire dans le relevé" >&2; fi

  # La décision seule.
  [ -z "$(juger_regression a a up up up up ok ok)" ] && ok=$((ok+1)) || { ko=$((ko+1)); echo "KO : juger_regression intact" >&2; }
  [ "$(juger_regression a b up down up down ok ko)" = "conteneurs-hostachy port80 port443 health" ] && ok=$((ok+1)) || { ko=$((ko+1)); echo "KO : juger_regression tout perdu" >&2; }
  [ -z "$(juger_regression a a down down down down skip skip)" ] && ok=$((ok+1)) || { ko=$((ko+1)); echo "KO : juger_regression rien à perdre" >&2; }

  unset -f docker ss curl sleep hostname
  echo "deploy-rpi2 --autotest : $ok OK, $ko KO"
  [ "$ok" -gt 0 ] || { echo "KO : aucun cas jugé — l'autotest n'a pas tourné" >&2; return 1; }
  [ "$ko" -eq 0 ]
}

case "${1:-}" in
  "")         deployer ;;
  --autotest) autotest ;;
  *)          echo "usage : bash deploy-rpi2.sh [--autotest]" >&2; exit 64 ;;
esac
