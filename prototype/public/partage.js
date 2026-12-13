'use strict';
/**
 * Listes fermées partagées par l'écran et le serveur, écrites une seule fois (ticket #34) :
 * l'écran en fait ses menus, le serveur refuse toute autre valeur (lib/validation.js).
 * Chargé tel quel par le navigateur (window.partage) et requis par Node (module.exports).
 */
(function (racine, fabrique) {
  if (typeof module === 'object' && module.exports) module.exports = fabrique();
  else racine.partage = fabrique();
})(typeof self !== 'undefined' ? self : this, function () {
  return Object.freeze({
    MOYENS: Object.freeze(['CB', 'Virement', 'Chèque', 'Prélèvement', 'Espèces']),
    // Notation affective d'un bénéficiaire (indicateurSuivi), rendue en badge par l'écran.
    SUIVI: Object.freeze({
      confiance: { icon: '💚', label: 'De confiance', cls: 'suivi-confiance' },
      neutre: { icon: '🤍', label: 'Neutre', cls: 'suivi-neutre' },
      surveiller: { icon: '🧡', label: 'À surveiller', cls: 'suivi-surveiller' },
      eviter: { icon: '💔', label: 'À éviter', cls: 'suivi-eviter' },
    }),
  });
});
