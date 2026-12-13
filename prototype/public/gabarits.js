'use strict';
// List-dons — gabarits d'écran écrits une fois (ticket #38), sortis de app.js (ticket #33).
// Chargé avant app.js ; lit `state` (app.js) au moment de l'appel, jamais au chargement.

// Écrits une fois (public/partage.js) : listes fermées, formateur de montant, avertissement.
const { MOYENS, SUIVI, fmtEuros, AVERTISSEMENT, lienWeb } = window.partage;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Catégories de l'exercice affiché, avec taux et case 2042 lus dans son barème (ticket #38).
const categorie = (code) => state.cats.find((c) => c.code === code) || { libelle: code };
const catLabel = (code) => categorie(code).libelle;
const badgeCase = (cse, texte = cse) => `<span class="badge badge-${cse.slice(1).toLowerCase()}">${texte}</span>`;
const caseBadge = (code) => (categorie(code).case ? badgeCase(categorie(code).case) : '');
const optionsCat = (choisi) => state.cats.map((c) => `<option value="${c.code}" ${c.code === choisi ? 'selected' : ''}>${esc(c.libelle)}</option>`).join('');

// Valeur absente d'une fiche ou d'un tableau.
const VIDE = '<span class="muted">—</span>';
const ouVide = (v, rendu = esc) => (v ? rendu(v) : VIDE);
const listeDetail = (lignes) => `<dl class="detail-list">${lignes.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

/** Pièces jointes d'un don : un lien par pièce, suivi de `action(j)` (bouton de retrait en édition). */
const listePieces = (don, { prefixe = '', action = () => '' } = {}) => (don.justificatifs.length
  ? `<ul class="attach-list">${don.justificatifs.map((j) => `<li><a href="/api/justificatifs/${don.id}/${j.id}" target="_blank">${prefixe}${esc(j.nom)}</a>${action(j)}</li>`).join('')}</ul>`
  : '<p class="muted">Aucune pièce jointe.</p>');

/** Une ligne de tableau [data-cle] ouvre sa fiche au clic, sauf sur un contrôle qu'elle contient. */
function lignesCliquables(c, cle, liste, ouvrir) {
  c.querySelectorAll(`tr[data-${cle}]`).forEach((tr) => tr.onclick = (e) => {
    if (e.target.closest('a,button,select,input,label')) return;
    const x = liste.find((o) => o.id === tr.dataset[cle]);
    if (x) ouvrir(x);
  });
}

// Site web d'un bénéficiaire : un lien seulement pour une adresse que partage.lienWeb accepte
// (http ou https) ; toute autre valeur, même déjà enregistrée, reste du texte non cliquable.
function lienSite(valeur, contenu) {
  const href = lienWeb(valeur);
  return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${contenu}</a>` : contenu;
}
