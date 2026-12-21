#!/bin/bash
# Garde-fou de l'outillage du poste (tickets #25 et #26). Lancé en CI, job « Outillage ».
#
# 1. `.githooks/pre-commit` (#25, #84, standards/08 §2) : versionné en 100755, il APPELLE le
#    contrôle de retard de claude-config (une seule source, #836, éprouvée là-bas) et en suit
#    le verdict. Il est EXÉCUTÉ par un vrai `git commit`, dans des dépôts jetables, avec un faux
#    script partagé : relire son texte ne prouverait rien (standards/04).
# 2. `.claude/env-report.sh` (#26) : l'état VIVANT seulement. Le projet, l'étiquette,
#    la banque de mémoire et le chemin d'un autre projet, le hook SessionStart global
#    les lit dans ~/.claude/projets.json ; recopiés ici, ils avaient divergé (chemins
#    Windows restés après le passage au Mac). Le script est exécuté, pas relu.
#
# 3. Modes et lancements (#28, standards/08 §3) : un fichier à shebang est en 100755
#    dans l'index, et lui seul ; une ligne de cron écrite dans le dépôt lance son
#    script par `bash`. Un script de sauvegarde copié en 100644 sur le nœud, lancé
#    tel quel par le cron, a échoué 39 nuits de suite sans que rien le dise.
#
# Aucun cas jugé n'est pas un succès : c'est le test qui n'a pas tourné.
#
#     bash scripts/tester-outillage.sh
set -uo pipefail

RACINE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CROCHET="$RACINE/.githooks/pre-commit"
RAPPORT="$RACINE/.claude/env-report.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
ok=0; ko=0

reussi() { ok=$((ok+1)); }
echoue() { ko=$((ko+1)); echo "KO : $1" >&2; }

# git sans configuration du poste : ni hooks globaux, ni identité réelle.
gitj() { git -c user.name=essai -c user.email= -c init.defaultBranch=main -c commit.gpgsign=false "$@"; }

# ── 1. Le hook pre-commit ─────────────────────────────────────────────────────
# Son mode est jugé avec celui de tous les fichiers à shebang (§ 3) ; ici, sa présence.
if git -C "$RACINE" ls-files --error-unmatch .githooks/pre-commit >/dev/null 2>&1; then reussi; else
  echoue ".githooks/pre-commit n'est pas versionné"; fi

# Un dépôt d'origine nu et un clone armé comme le poste (core.hooksPath relatif).
preparer() {
  rm -rf "$TMP/origine.git" "$TMP/clone" "$TMP/autre"
  gitj init -q --bare "$TMP/origine.git"
  gitj clone -q "$TMP/origine.git" "$TMP/autre" 2>/dev/null
  (cd "$TMP/autre" && echo un > f && gitj add f && gitj commit -qm un && gitj push -q origin main) || return 1
  gitj clone -q "$TMP/origine.git" "$TMP/clone" || return 1
  mkdir -p "$TMP/clone/.githooks"
  [ -f "$CROCHET" ] && cp "$CROCHET" "$TMP/clone/.githooks/pre-commit"
  git -C "$TMP/clone" config core.hooksPath .githooks
  # Puis origin/main avance, comme après la fusion d'une autre PR.
  (cd "$TMP/autre" && echo deux >> f && gitj commit -qam deux && gitj push -q origin main) || return 1
}

# Le retard sur l'amont se mesure par le script de claude-config (#836, retard_amont.py --selftest
# là-bas), absent de la CI : ici, seulement que le hook l'APPELLE, avec la bonne branche, qu'il en
# suit le verdict, qu'il n'en garde aucune copie, et qu'il dit INCONNU quand le script manque.
cas_hook() { # cas_hook <libellé> <accepté|refusé> <CLAUDE_CONFIG_DIR> [ALLOW_STALE]
  local libelle="$1" attendu="$2" config="$3" obtenu
  preparer || { echoue "$libelle : dépôt jetable non construit (INCONNU)"; return; }
  rm -f "$TMP/appel"
  if ( cd "$TMP/clone" && echo "$libelle" >> g && gitj add g \
       && CLAUDE_CONFIG_DIR="$config" gitj commit -qm essai ) >"$TMP/sortie" 2>&1
  then obtenu=accepté
  elif grep -q "refus du faux script" "$TMP/sortie"; then obtenu=refusé
  else obtenu="refusé pour une autre cause"; fi
  if [ "$attendu" = "$obtenu" ]; then reussi; else
    echoue "commit « $libelle » : attendu $attendu, obtenu $obtenu"; sed 's/^/    /' "$TMP/sortie" >&2; fi
}
# Un faux script partagé : il note ses arguments, puis rend le verdict demandé.
faux_script() { # faux_script <dossier> <code>
  mkdir -p "$1/skills/nouveau-projet"
  printf '#!/bin/sh\necho "$@" > "%s/appel"\n[ "%s" = 0 ] || echo "refus du faux script" >&2\nexit %s\n' "$TMP" "$2" "$2" \
    > "$1/skills/nouveau-projet/retard-amont.sh"
  chmod +x "$1/skills/nouveau-projet/retard-amont.sh"
}
faux_script "$TMP/cfg-refus" 1
faux_script "$TMP/cfg-ok" 0
cas_hook "le script partagé refuse : le commit est refusé" refusé "$TMP/cfg-refus"
cas_hook "le script partagé accepte : le commit passe"      accepté "$TMP/cfg-ok"
if [ "$(cat "$TMP/appel" 2>/dev/null)" = "main" ]; then reussi; else
  echoue "le hook doit appeler le script avec la branche de travail « main » (reçu : $(cat "$TMP/appel" 2>/dev/null))"; fi
# Script absent : INCONNU dit sur la sortie d'erreur, sans bloquer.
preparer && ( cd "$TMP/clone" && echo x >> g && gitj add g && CLAUDE_CONFIG_DIR="$TMP/vide" gitj commit -qm essai ) >"$TMP/sortie" 2>&1 \
  && grep -q "retard sur l'amont NON mesuré (INCONNU)" "$TMP/sortie" && reussi \
  || { echoue "script partagé absent : le hook doit laisser passer en disant INCONNU"; sed 's/^/    /' "$TMP/sortie" >&2; }
# Aucune copie du contrôle dans le hook : ni fetch, ni rev-list --count, ni @{u}.
if grep -vE '^[[:space:]]*#' "$CROCHET" | grep -qE 'git[[:space:]]+fetch|rev-list[[:space:]]+--count|@\{u(pstream)?\}'; then
  echoue "le hook mesure le retard lui-même : appeler retard-amont.sh, sans copie (claude-config#836)"; else reussi; fi


# ── 2. Le rapport d'environnement ─────────────────────────────────────────────
# Ce que le hook global affiche depuis le registre ne se recopie pas ici.
RECOPIE='^ *(Projet|Étiquette|Mémoire|Autre projet) *:|C:\\Dev|/c/Dev'
rapport() { (cd "$TMP/clone" && bash "$RAPPORT") 2>"$TMP/erreurs"; }

preparer
sortie=$(rapport)
if [ -s "$TMP/erreurs" ]; then echoue "env-report écrit sur la sortie d'erreur : $(cat "$TMP/erreurs")"; else reussi; fi
if grep -qE "$RECOPIE" <<<"$sortie"; then
  echoue "env-report recopie le registre : $(grep -E "$RECOPIE" <<<"$sortie")"
else reussi; fi
# Témoins positifs : un rapport vide passerait le contrôle précédent.
# `grep -q` lit une chaîne, jamais un tube : sous pipefail, l'écrivain coupé par
# SIGPIPE ferait échouer un motif pourtant trouvé.
for motif in '^ *Répertoire *:' '^ *Dépôt/branche *:.*\[main\]' '^ *Hooks git *: armés'; do
  if grep -qE "$motif" <<<"$sortie"; then reussi; else echoue "env-report : « $motif » absent"; fi
done
git -C "$TMP/clone" config --unset core.hooksPath
if grep -qE '^ *⚠️ *Hooks git *: NON armés' <<<"$(rapport)"; then reussi; else
  echoue "env-report : un clone non armé n'est pas signalé"; fi

# ── 3. Modes des fichiers versionnés, lancement des tâches planifiées ─────────
# ecarts_modes <dépôt> : une ligne par écart, puis « lus=N » — zéro fichier lu n'est
# pas zéro écart. Le mode est celui de l'INDEX (ce que git versionne et que la copie
# vers le nœud transporte) ; le shebang est lu dans l'arbre de travail, identique à
# l'index dans la CI.
ecarts_modes() {
  local depot="$1" mode _objet _etage chemin debut lus=0
  while read -r mode _objet _etage chemin; do
    case "$mode" in 100644|100755) ;; *) continue ;; esac   # ni lien ni sous-module
    [ -f "$depot/$chemin" ] || { echo "  $chemin : listé par git, illisible ici (INCONNU)"; continue; }
    lus=$((lus+1))
    debut=$(head -c 2 "$depot/$chemin" | tr -d '\0')
    if [ "$debut" = '#!' ] && [ "$mode" != 100755 ]; then
      echo "  $chemin : shebang, mais mode $mode — git update-index --chmod=+x $chemin && chmod +x $chemin"; fi
    if [ "$debut" != '#!' ] && [ "$mode" = 100755 ]; then
      echo "  $chemin : exécutable (100755) sans shebang"; fi
  done < <(git -C "$depot" -c core.quotepath=off ls-files -s)
  echo "lus=$lus"
}
# verdict_modes <dépôt> → conforme | écart | inconnu ; le détail est dans $TMP/modes.
verdict_modes() {
  ecarts_modes "$1" > "$TMP/modes"
  if grep -qx 'lus=0' "$TMP/modes"; then echo inconnu
  elif [ "$(grep -vc '^lus=' "$TMP/modes")" -gt 0 ]; then echo écart
  else echo conforme; fi
}

# Le contrôle mord-il ? Trois dépôts jetables, avant de juger le vrai.
cas_modes() { # cas_modes <libellé> <verdict attendu> <préparation dans le dépôt jetable>
  local obtenu
  rm -rf "$TMP/jetable" && gitj init -q "$TMP/jetable" \
    && ( cd "$TMP/jetable" && eval "$3" ) >"$TMP/sortie" 2>&1 \
    || { echoue "modes « $1 » : dépôt jetable non construit (INCONNU)"; sed 's/^/    /' "$TMP/sortie" >&2; return; }
  obtenu=$(verdict_modes "$TMP/jetable")
  if [ "$obtenu" = "$2" ]; then reussi; else
    echoue "modes « $1 » : attendu $2, obtenu $obtenu"; sed 's/^/    /' "$TMP/modes" >&2; fi
}
cas_modes "shebang en 100644"        écart    "printf '#!/bin/sh\n' > a.sh && git add a.sh && git update-index --chmod=-x a.sh"
cas_modes "100755 sans shebang"      écart    "echo texte > b && git add b && git update-index --chmod=+x b"
cas_modes "shebang en 100755, texte en 100644" conforme \
  "printf '#!/bin/sh\n' > a.sh && echo texte > b && git add a.sh b && git update-index --chmod=+x a.sh && git update-index --chmod=-x b"
cas_modes "dépôt sans fichier"       inconnu  ":"

case "$(verdict_modes "$RACINE")" in
  conforme) reussi ;;
  inconnu)  echoue "modes : aucun fichier versionné lu (INCONNU)" ;;
  *)        echoue "modes : un fichier à shebang est en 100755 dans l'index, et lui seul"
            grep -v '^lus=' "$TMP/modes" >&2 ;;
esac

# Une tâche planifiée lance son script par `bash` : la ligne tient alors même si une
# copie (rsync, scp, archive) a perdu le bit d'exécution. cron_directs lit des lignes
# « fichier:n°:texte » et rend celles dont la commande, après les cinq champs de
# planification, ne commence pas par `bash `.
CHAMPS_CRON='([0-9*/,-]+[[:space:]]+){5}'
cron_directs() { grep -vE "^[^:]*:[0-9]+:[[:space:]#]*${CHAMPS_CRON}bash[[:space:]]"; }
lignes_cron()  { git -C "$1" grep -nIE "^[[:space:]#]*${CHAMPS_CRON}[^[:space:]]" -- . 2>/dev/null; }

# Les lignes d'essai sont fabriquées : écrites telles quelles ici, ce fichier se
# signalerait lui-même.
essai_cron() { printf 'doc.md:1:%s %s * * * %s >> journal 2>&1\n' 15 4 "$1"; }
if [ -n "$(essai_cron '$HOME/app/sauver.sh' | cron_directs)" ]; then reussi; else
  echoue "cron : un script lancé directement doit être signalé"; fi
if [ -z "$(essai_cron 'bash $HOME/app/sauver.sh' | cron_directs)" ]; then reussi; else
  echoue "cron : un script lancé par bash ne doit pas être signalé"; fi

planifiees=$(lignes_cron "$RACINE")
if [ -z "$planifiees" ]; then
  echoue "cron : aucune ligne de planification lue dans le dépôt (INCONNU) — deploy/README.md en documente une"
elif directes=$(cron_directs <<<"$planifiees") && [ -n "$directes" ]; then
  echoue "cron : ces lignes lancent leur script sans \`bash\` — il cesse de tourner si le fichier perd son bit d'exécution"
  sed 's/^/    /' <<<"$directes" >&2
else reussi; fi

echo "tester-outillage : $ok OK, $ko KO"
[ "$ok" -gt 0 ] || { echo "KO : aucun cas jugé — le test n'a pas tourné" >&2; exit 1; }
[ "$ko" -eq 0 ]
