'use strict';
/**
 * Dates civiles (AAAA-MM-JJ) : la seule porte qui en fabrique ou en lit une (ticket #30).
 *
 * Une date de don est un jour du calendrier, pas un instant : elle ne passe jamais par un
 * `Date` à minuit converti en UTC, qui la décale d'un jour sous TZ=Europe/Paris
 * (standards/06 §7). Les calculs se font en entiers année / mois / jour.
 */

const MOTIF = /^(\d{4})-(\d{2})-(\d{2})$/;
const deux = (n) => String(n).padStart(2, '0');

/** Nombre de jours du mois `mois` (1-12) de l'année `annee`. */
function joursDuMois(annee, mois) {
  return new Date(Date.UTC(annee, mois, 0)).getUTCDate();
}

/** { annee, mois, jour } d'une date AAAA-MM-JJ qui existe au calendrier, sinon null. */
function lire(s) {
  const m = MOTIF.exec(String(s ?? ''));
  if (!m) return null;
  const [annee, mois, jour] = m.slice(1).map(Number);
  if (mois < 1 || mois > 12 || jour < 1 || jour > joursDuMois(annee, mois)) return null;
  return { annee, mois, jour };
}

const ecrire = (annee, mois, jour) => `${annee}-${deux(mois)}-${deux(jour)}`;

/** Vrai si `s` est une date AAAA-MM-JJ qui existe au calendrier (pas de 30 février). */
const dateValide = (s) => lire(s) !== null;

/** Exercice d'un don : l'année de sa date, et elle seule. */
const anneeDeDate = (s) => lire(s)?.annee ?? null;

/** Date du jour, dans le fuseau du serveur (TZ=Europe/Paris en production). */
function aujourdhui(maintenant = new Date()) {
  return ecrire(maintenant.getFullYear(), maintenant.getMonth() + 1, maintenant.getDate());
}

/**
 * Échéances d'un versement récurrent tombant dans l'exercice `annee`, jusqu'à `jusqua` inclus :
 * une tous les `pas` mois depuis `dateDebut`, le jour borné au dernier du mois (un départ le 31
 * donne le 28 ou 29 février, puis de nouveau le 31 mars).
 */
function echeances(dateDebut, pas, annee, jusqua) {
  const debut = lire(dateDebut);
  if (!debut || !(pas > 0)) return [];
  const limite = jusqua < `${annee}-12-31` ? jusqua : `${annee}-12-31`;
  const dates = [];
  for (let k = 0; ; k++) {
    const rang = debut.mois - 1 + k * pas;
    const a = debut.annee + Math.floor(rang / 12);
    const m = (rang % 12) + 1;
    const iso = ecrire(a, m, Math.min(debut.jour, joursDuMois(a, m)));
    if (iso > limite) break;
    if (a === annee) dates.push(iso);
  }
  return dates;
}

module.exports = { dateValide, anneeDeDate, aujourdhui, echeances };
