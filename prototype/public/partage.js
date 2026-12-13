'use strict';
/**
 * Ce que l'écran et le serveur partagent, écrit une seule fois :
 * - listes fermées (ticket #34) : l'écran en fait ses menus, le serveur refuse toute autre
 *   valeur (lib/validation.js) ;
 * - formateur de montant et avertissement (ticket #38) : l'écran, le PDF et le moteur les lisent ici ;
 * - adresse d'un site web (lienWeb) : le serveur refuse ce qu'elle refuse, l'écran n'en fait un lien
 *   que si elle l'accepte.
 * Chargé tel quel par le navigateur (window.partage) et requis par Node (module.exports).
 */
(function (racine, fabrique) {
  if (typeof module === 'object' && module.exports) module.exports = fabrique();
  else racine.partage = fabrique();
})(typeof self !== 'undefined' ? self : this, function () {
  return Object.freeze({
    /** Centimes (entier) → texte en euros, à la française : 1234 → « 12,34 € ». */
    fmtEuros: (cents) => (cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €',
    // Principe de prudence (CLAUDE.md) : mention visible sur l'écran et dans le PDF.
    AVERTISSEMENT: 'Estimation indicative — ne remplace pas votre déclaration officielle ni un conseil fiscal.',
    /**
     * Site web → adresse http(s) à enregistrer et à mettre en lien, ou null. Tout autre schéma
     * (javascript:, data:, vbscript:, file:…) est refusé, casse et espaces de tête compris ;
     * une adresse sans schéma (« www.exemple.org ») devient https.
     */
    lienWeb: (v) => {
      if (typeof v !== 'string' || !v.trim()) return null;
      const s = v.trim();
      const adresse = /^[a-z][a-z\d+.-]*:/i.test(s) ? s : 'https://' + s;
      if (!/^https?:\/\/[^/?#\s]/i.test(adresse)) return null;
      try { return new URL(adresse).hostname ? adresse : null; } catch { return null; }
    },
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
