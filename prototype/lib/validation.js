'use strict';
/**
 * Validation des écritures de l'API : un validateur par entité, le même pour la création (POST)
 * et l'édition (PATCH) — ticket #34, specs/web/exigences-non-fonctionnelles.md (validation
 * serveur systématique).
 *
 * Tout est vérifié AVANT d'écrire quoi que ce soit : une requête refusée ne laisse aucune
 * modification, même partielle. Les montants se lisent en entiers, jamais par un flottant
 * (CLAUDE.md : montants en centimes).
 */
const dates = require('./dates');
const fiscal = require('./fiscal');
const { MOYENS, SUIVI, lienWeb } = require('../public/partage');

// Euros avec au plus deux décimales, virgule ou point ; pas d'espace, de signe ni d'exposant.
const MONTANT = /^(\d{1,9})(?:[.,](\d{1,2}))?$/;

/** Montant en euros (texte ou nombre) → centimes entiers ≥ 0, ou null s'il ne se lit pas. */
function montantCents(v) {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : null;
  const m = s === null ? null : MONTANT.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

// Règles de champ : chacune rend la valeur à enregistrer, ou INVALIDE.
const INVALIDE = Symbol('invalide');
const texte = (max, { rogner = false, nonVide = false } = {}) => (v) => {
  if (typeof v !== 'string') return INVALIDE;
  const s = rogner ? v.trim() : v;
  return s.length > max || (nonVide && !s) ? INVALIDE : s;
};
const booleen = (v) => (typeof v === 'boolean' ? v : INVALIDE);
const parmi = (liste) => (v) => (liste.includes(v) ? v : INVALIDE);
const date = (v) => (dates.dateValide(v) ? v : INVALIDE);
// Site web : vide, ou une adresse http(s) (sans schéma, elle devient https) — jamais un autre schéma.
const siteWeb = (v) => (typeof v !== 'string' || v.length > 500 ? INVALIDE : !v.trim() ? '' : lienWeb(v) ?? INVALIDE);
const montantPositif = (v) => { const c = montantCents(v); return c === null || c <= 0 ? INVALIDE : c; };
// Revenu imposable : facultatif, vide = non renseigné.
const montantFacultatif = (v) => { if (v === '' || v === null) return null; const c = montantCents(v); return c === null ? INVALIDE : c; };

/** Messages de refus partagés avec les routes (server.js), écrits une fois (ticket #37). */
const MESSAGES = Object.freeze({ introuvable: 'Introuvable', donIntrouvable: 'Don introuvable', beneficiaireInconnu: 'Bénéficiaire inconnu' });

const identifiant = { regle: texte(100, { nonVide: true }), message: MESSAGES.beneficiaireInconnu };
const moyen = (defaut) => ({ regle: parmi(MOYENS), defaut, message: 'Moyen de paiement invalide' });
const libre = (max, message) => ({ regle: texte(max), defaut: '', message });

/**
 * Champs admis par entité. `defaut` : valeur posée à la création quand le champ manque (ou vaut
 * null) ; sans défaut, le champ est requis à la création. Un champ absent d'un PATCH ne change pas.
 */
const ENTITES = {
  beneficiaire: {
    requis: 'Nom et catégorie requis',
    champs: {
      nom: { regle: texte(200, { rogner: true, nonVide: true }), message: 'Nom invalide' },
      categorie: { regle: parmi(fiscal.CATEGORIES.map((c) => c.code)), message: 'Catégorie fiscale invalide' },
      identifiant: libre(100, 'Identifiant (SIREN/RNA) invalide'),
      habiliteRecu: { regle: booleen, defaut: false, message: 'Habilitation à délivrer des reçus invalide' },
      adresse: libre(500, 'Adresse invalide'),
      telephone: libre(50, 'Téléphone invalide'),
      siteWeb: { regle: siteWeb, defaut: '', message: 'Site web invalide (adresse http ou https attendue)' },
      email: libre(200, 'Courriel invalide'),
      notes: libre(5000, 'Notes invalides'),
      indicateurSuivi: { regle: parmi(Object.keys(SUIVI)), defaut: 'neutre', message: 'Indicateur de suivi invalide' },
      archive: { regle: booleen, defaut: false, message: 'Archivage invalide' },
    },
  },
  don: {
    requis: 'Bénéficiaire, date et montant requis',
    champs: {
      beneficiaireId: identifiant,
      date: { regle: date, message: 'Date invalide (attendu AAAA-MM-JJ)' },
      montant: { regle: montantPositif, message: 'Montant invalide' },
      moyen: moyen('CB'),
      numeroRecu: libre(100, 'Numéro de reçu invalide'),
      note: libre(5000, 'Note invalide'),
    },
  },
  recurrent: {
    requis: 'Champs requis manquants',
    champs: {
      beneficiaireId: identifiant,
      montant: { regle: montantPositif, message: 'Montant invalide' },
      frequence: { regle: parmi(['mensuel', 'trimestriel', 'annuel']), message: 'Fréquence invalide' },
      dateDebut: { regle: date, message: 'Date de début invalide (attendu AAAA-MM-JJ)' },
      moyen: moyen('Prélèvement'),
      note: libre(5000, 'Note invalide'),
    },
  },
  exercice: {
    requis: 'Champs requis manquants',
    champs: { revenuImposable: { regle: montantFacultatif, defaut: null, message: 'Revenu imposable invalide' } },
  },
};

/**
 * Valide le corps d'une écriture : { valeurs } (champs admis, normalisés) ou { erreur }.
 * `partiel` (PATCH) : seuls les champs présents sont lus, aucun n'est requis.
 */
function valider(entite, corps, { partiel = false } = {}) {
  const { requis, champs } = ENTITES[entite];
  const recu = corps && typeof corps === 'object' ? corps : {};
  const valeurs = {};
  for (const [cle, { regle, defaut, message }] of Object.entries(champs)) {
    const present = Object.prototype.hasOwnProperty.call(recu, cle) && recu[cle] !== undefined;
    if (!present || (recu[cle] === null && defaut !== undefined)) {
      if (partiel && !present) continue;
      if (defaut === undefined) return { erreur: requis };
      valeurs[cle] = defaut;
      continue;
    }
    const v = regle(recu[cle]);
    if (v === INVALIDE) return { erreur: message };
    valeurs[cle] = v;
  }
  return { valeurs };
}

module.exports = { montantCents, valider, MESSAGES };
