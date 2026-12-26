#!/bin/bash
# Garde-fou du transport (ticket #79), en CI, job « Transport » : le VRAI compose de production
# (deploy/docker-compose.rpi2.yml, Caddy épinglé, deploy/Caddyfile) est démarré puis interrogé.
# Le port HTTP ne sert jamais l'application : il mène à HTTPS sans perdre ni chemin ni
# paramètres, et refuse un envoi en le disant. Relire le Caddyfile ne prouverait rien.
#
# Les noms du compose sont ceux de la production et ce script finit par `down -v` : il refuse
# de tourner hors de la CI, ou là où une ressource de List-dons existe déjà.
#
#     CI=true bash scripts/tester-transport.sh
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../deploy" || exit 1

[ "${CI:-}" = true ] || { echo "INCONNU : réservé à la CI (il supprime les volumes qu'il crée)." >&2; exit 2; }
[ ! -f .env ] || { echo "INCONNU : un .env est présent, ce n'est pas un clone neuf." >&2; exit 2; }
if [ -n "$(docker ps -aq --filter name=listdons; docker volume ls -q --filter name=listdons)" ]; then
  echo "INCONNU : des ressources listdons existent déjà ici — rien n'est lancé." >&2; exit 2
fi

# Ports d'hôte différents des ports du conteneur : une redirection qui écrirait 8443 en dur échoue.
export LISTDONS_PORT=9080 LISTDONS_HTTPS_PORT=9443 LISTDONS_SNI_DEFAUT=localhost
export LISTDONS_HOTES="https://localhost:8443, https://essai.local:8443"
HTTP="http://localhost:$LISTDONS_PORT" HTTPS="https://localhost:$LISTDONS_HTTPS_PORT"
CHEMIN='/api/session?annee=2025&q=a%20b'
compose() { docker compose -f docker-compose.rpi2.yml "$@"; }
TMP=$(mktemp -d)
trap 'compose down -v >/dev/null 2>&1; rm -rf "$TMP"' EXIT
ok=0; ko=0
verifier() { # verifier <libellé> <attendu> <obtenu>
  if [ "$2" = "$3" ]; then ok=$((ok+1)); else ko=$((ko+1)); printf 'KO : %s\n    attendu : %s\n    obtenu  : %s\n' "$1" "$2" "$3" >&2; fi
}
contient() { if grep -q -- "$1" "$2"; then echo oui; else echo non; fi; }
# demander <arguments de curl> → « code destination » ; en-têtes et corps dans $TMP.
demander() { curl -s --max-time 10 -D "$TMP/entetes" -o "$TMP/corps" -w '%{http_code} %{redirect_url}' "$@"; }

mkdir -p ../backups
compose up -d --build || { echo "KO : le compose de production ne démarre pas" >&2; exit 1; }
for _ in $(seq 1 30); do
  docker exec listdons_caddy cat /data/caddy/pki/authorities/local/root.crt > "$TMP/racine.crt" 2>/dev/null \
    && curl -fs --max-time 5 --cacert "$TMP/racine.crt" "$HTTPS/api/session" >/dev/null && break
  sleep 1
done

# ── HTTPS sert l'application ──────────────────────────────────────────────────
demander --cacert "$TMP/racine.crt" "$HTTPS/api/session" >/dev/null
verifier "HTTPS sert l'application" oui "$(contient '"version"' "$TMP/corps")"
verifier "un envoi en HTTPS atteint l'application" "401 " \
  "$(demander --cacert "$TMP/racine.crt" -H 'Content-Type: application/json' -d '{"identifiant":"x","password":"y"}' "$HTTPS/api/login")"

# ── Le port HTTP mène à HTTPS, sans rien servir ───────────────────────────────
verifier "GET : chemin et paramètres gardés" "302 $HTTPS$CHEMIN" "$(demander "$HTTP$CHEMIN")"
verifier "GET : l'application n'est pas servie en clair" non "$(contient '"version"' "$TMP/corps")"
verifier "GET : l'ancien cookie de session HTTP est effacé" oui "$(contient '^[Ss]et-[Cc]ookie: ld_session=;.*Max-Age=0' "$TMP/entetes")"
verifier "la redirection suivie aboutit à l'application" 200 \
  "$(curl -sL --max-time 10 --cacert "$TMP/racine.crt" -o /dev/null -w '%{http_code}' "$HTTP$CHEMIN")"
verifier "un autre nom servi est gardé" "302 https://essai.local:$LISTDONS_HTTPS_PORT/" "$(demander -H "Host: essai.local:$LISTDONS_PORT" "$HTTP/")"
# Le certificat ne nomme que LISTDONS_HOTES : renvoyer vers un autre nom mènerait à une erreur TLS.
verifier "un nom absent du certificat mène à l'adresse par défaut" "302 $HTTPS/" "$(demander -H "Host: rpi:$LISTDONS_PORT" "$HTTP/")"

# ── Un envoi depuis une page restée ouverte : refusé avec un message, jamais perdu en silence ──
verifier "POST : refusé, sans redirection" "403 " "$(demander -H 'Content-Type: application/json' -d '{"identifiant":"x"}' "$HTTP/api/login")"
verifier "POST : le motif est un message que l'écran affiche" oui \
  "$(python3 -c 'import json,sys; print("oui" if "HTTPS" in json.load(open(sys.argv[1]))["error"] else "non")' "$TMP/corps" 2>&1)"

# ── http:// saisi sur le port HTTPS ───────────────────────────────────────────
demander "http://localhost:$LISTDONS_HTTPS_PORT$CHEMIN" >/dev/null
verifier "http:// sur le port HTTPS mène à https://" oui "$(contient "^[Ll]ocation: $HTTPS/api/session?annee=2025" "$TMP/entetes")"

# ── L'application n'est joignable que par Caddy ───────────────────────────────
verifier "listdons_app ne publie aucun port" "" "$(docker port listdons_app)"

echo "tester-transport : $ok OK, $ko KO"
[ "$ko" = 0 ] || docker logs listdons_caddy 2>&1 | tail -20 >&2
[ "$ok" -gt 0 ] && [ "$ko" = 0 ]
