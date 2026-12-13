'use strict';
/**
 * Forme d'un don, déclarée une fois (ticket #37) : la saisie, les échéances d'un récurrent et
 * la base de démonstration la fabriquent toutes ici. L'exercice d'un don est l'année de sa
 * date (lib/dates.js, ticket #30) ; le montant est en centimes.
 */
const store = require('./store');
const dates = require('./dates');

/** Don neuf : `champs` porte au moins beneficiaireId, date, montant (centimes) et moyen. */
function nouveauDon(champs) {
  return { id: store.uid(), annee: dates.anneeDeDate(champs.date), numeroRecu: '', note: '', recurrentId: null, ...champs, justificatifs: [] };
}

module.exports = { nouveauDon };
