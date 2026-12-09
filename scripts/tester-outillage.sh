#!/bin/bash
# Garde-fou de l'outillage du poste (tickets #25 et #26). Lancé en CI, job « Outillage ».
#
# 1. `.githooks/pre-commit` (#25, standards/08 §2) : versionné en 100755, il REFUSE un
#    commit sur une branche en retard sur origin/main — branche de travail ou branche
#    de lot sans amont, comme celles des worktrees — et laisse passer une branche à
#    jour, la fusion qui resynchronise et la dérogation ALLOW_STALE=1. Le hook est
#    EXÉCUTÉ par un vrai `git commit`, dans des dépôts jetables : relire son texte ne
#    prouverait rien (standards/04).
# 2. `.claude/env-report.sh` (#26) : l'état VIVANT seulement. Le projet, l'étiquette,
#    la banque de mémoire et le chemin d'un autre projet, le hook SessionStart global
#    les lit dans ~/.claude/projets.json ; recopiés ici, ils avaient divergé (chemins
#    Windows restés après le passage au Mac). Le script est exécuté, pas relu.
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
mode=$(git -C "$RACINE" ls-files -s .githooks/pre-commit | cut -d' ' -f1)
if [ "$mode" = "100755" ]; then reussi; else
  echoue ".githooks/pre-commit non versionné en 100755 (mode : « ${mode:-absent} »)"; fi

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

# cas_commit <libellé> <accepté|refusé> <commande préparatoire dans le clone> [ALLOW_STALE]
cas_commit() {
  local libelle="$1" attendu="$2" prep="$3" derogation="${4:-}" obtenu
  preparer || { echoue "$libelle : dépôt jetable non construit (INCONNU)"; return; }
  # Une préparation ratée ferait juger un autre cas que celui annoncé.
  ( cd "$TMP/clone" && eval "$prep" ) >"$TMP/sortie" 2>&1 \
    || { echoue "$libelle : préparation en échec (INCONNU)"; sed 's/^/    /' "$TMP/sortie" >&2; return; }
  if ( cd "$TMP/clone" && echo "$libelle" >> g && gitj add g \
       && ALLOW_STALE="$derogation" gitj commit -qm essai ) >"$TMP/sortie" 2>&1
  then obtenu=accepté
  # Un refus ne compte que s'il vient du hook, pas d'une identité git ou d'un contrôle rapide.
  elif grep -q "Commit refusé" "$TMP/sortie"; then obtenu=refusé
  else obtenu="refusé pour une autre cause"; fi
  if [ "$attendu" = "$obtenu" ]; then reussi; else
    echoue "commit « $libelle » : attendu $attendu, obtenu $obtenu"; sed 's/^/    /' "$TMP/sortie" >&2; fi
}

cas_commit "main en retard sur origin/main"            refusé  ":"
cas_commit "branche de lot sans amont, en retard"      refusé  "gitj switch -qc lot"
cas_commit "branche de lot avec commits, en retard"    refusé  "gitj switch -qc lot && echo x > h && gitj add h && gitj commit -qnm x"
cas_commit "main resynchronisée"                       accepté "gitj fetch -q && gitj merge -q --ff-only origin/main"
cas_commit "branche de lot partie d'origin/main à jour" accepté "gitj fetch -q && gitj switch -qc lot origin/main"
cas_commit "dérogation ALLOW_STALE=1"                  accepté ":" 1
cas_commit "fusion de resynchronisation en conflit"    accepté \
  "gitj switch -qc lot && echo conflit > f && gitj commit -qnam conflit && gitj fetch -q \
   && { gitj merge -q origin/main; echo résolu > f; gitj add f; }"

# Retard non mesurable : INCONNU dit sur la sortie d'erreur, sans bloquer. Le message
# propre au retard est exigé : les contrôles rapides absents du dépôt jetable disent
# aussi INCONNU, et suffiraient à un motif plus large.
inconnu() { # inconnu <libellé> <commande préparatoire dans le clone>
  preparer && ( cd "$TMP/clone" && eval "$2" ) >/dev/null 2>&1 \
    || { echoue "$1 : préparation en échec (INCONNU)"; return; }
  if ( cd "$TMP/clone" && echo x >> g && gitj add g && gitj commit -qm essai ) >"$TMP/sortie" 2>&1 \
     && grep -q "retard NON mesuré" "$TMP/sortie"; then reussi; else
    echoue "$1 : le hook doit laisser passer en disant « retard NON mesuré »"; sed 's/^/    /' "$TMP/sortie" >&2; fi
}
inconnu "sans origin/main"            "git remote remove origin"
inconnu "branche orpheline (HEAD vide)" "gitj switch -q --orphan neuve"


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

echo "tester-outillage : $ok OK, $ko KO"
[ "$ok" -gt 0 ] || { echo "KO : aucun cas jugé — le test n'a pas tourné" >&2; exit 1; }
[ "$ko" -eq 0 ]
