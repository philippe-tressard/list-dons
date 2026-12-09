#!/bin/bash
# env-report.sh — Rapport d'environnement injecté au démarrage de session.
#
# Il n'affiche que l'état VIVANT : répertoire, dépôt et branche, hooks git armés ou non.
# Le projet, son étiquette, sa banque de mémoire, ses garde-fous et l'alerte « autre
# projet », le hook SessionStart global les affiche depuis ~/.claude/projets.json, pour
# le poste courant : recopiés ici, ils avaient divergé (chemins Windows restés après le
# passage au Mac, ticket #26 ; skill `nouveau-projet` §2).
#
# Garde-fou : scripts/tester-outillage.sh (CI, job « Outillage »). Le bash d'Apple est
# un 3.2 : pas de `${x,,}` ni de tableaux associatifs ici.
set -uo pipefail

echo "═══════════════ ENVIRONNEMENT DE TRAVAIL ═══════════════"
echo "  Répertoire    : $(pwd)"
if git rev-parse --git-dir >/dev/null 2>&1; then
  echo "  Dépôt/branche : $(git config --get remote.origin.url 2>/dev/null || echo 'aucun distant') [$(git symbolic-ref --quiet --short HEAD 2>/dev/null || echo 'HEAD détachée')]"
  if [ "$(git config --get core.hooksPath 2>/dev/null)" = ".githooks" ]; then
    echo "  Hooks git     : armés (.githooks)"
  else
    echo "  ⚠️ Hooks git   : NON armés — git config core.hooksPath .githooks && git config pull.ff only"
  fi
else
  echo "  Dépôt/branche : INCONNU (pas un dépôt git)"
fi
echo "  → Reprends ces lignes et le bloc « PROJET IDENTIFIÉ » du hook global en tête de ta 1ʳᵉ réponse."
echo "════════════════════════════════════════════════════════"
