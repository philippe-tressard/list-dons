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

/** Message d'erreur annoncé aux lecteurs d'écran (ticket #42). */
const erreurHtml = (message) => `<div class="alert alert-error" role="alert">${esc(message)}</div>`;
// Exercice sans barème sourcé (ticket #59) : la route répond 422, l'écran l'affiche « non
// estimable » au lieu d'échouer. Une session expirée ('auth') reste une erreur.
const nonEstimable = (err) => { if (err.message === 'auth') throw err; return { refus: err.message }; };

/** Une ligne de tableau [data-cle] ouvre sa fiche au clic, sauf sur un contrôle qu'elle contient,
 *  et au clavier : elle prend le focus et s'ouvre par Entrée ou Espace (ticket #42). */
function lignesCliquables(c, cle, liste, ouvrir) {
  c.querySelectorAll(`tr[data-${cle}]`).forEach((tr) => {
    const x = liste.find((o) => o.id === tr.dataset[cle]);
    if (!x) return;
    tr.tabIndex = 0;
    tr.onclick = (e) => { if (!e.target.closest('a,button,select,input,label')) ouvrir(x); };
    tr.onkeydown = (e) => {
      if (e.target !== tr || !['Enter', ' '].includes(e.key)) return;
      e.preventDefault(); ouvrir(x);
    };
  });
}

// Modale réutilisable : openModal(titre, htmlContenu) → renvoie l'élément .modal (avec .close câblé).
// Dialogue (ticket #42) : rôle et titre annoncés, Échap ferme, Tab reste dans la modale, le focus
// revient à l'élément qui l'a ouverte. Le défilement du fond est verrouillé (classe `modal-open`
// sur <html>/<body>) : sans ça, sur mobile la page derrière peut continuer à défiler sous
// l'overlay `position:fixed` (« ghosting » : texte superposé illisible). Aucune animation.
let focusAvantModale = null;
const FOCALISABLES = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]';
function openModal(titre, innerHtml) {
  // Une modale qui en remplace une autre garde l'élément d'origine pour le retour du focus.
  if (!document.querySelector('.modal-backdrop')) focusAvantModale = document.activeElement;
  retirerModale();
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-titre" tabindex="-1"><h2><span id="modal-titre">${esc(titre)}</span><button class="close" type="button" aria-label="Fermer">×</button></h2><div class="modal-body">${innerHtml}</div></div>`;
  document.body.appendChild(back);
  document.documentElement.classList.add('modal-open');
  document.body.classList.add('modal-open');
  const modale = back.querySelector('.modal');
  back.querySelector('.close').onclick = closeModal;
  back.onclick = (e) => { if (e.target === back) closeModal(); };
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
    if (e.key !== 'Tab') return;
    const f = [...modale.querySelectorAll(FOCALISABLES)].filter((el) => el.offsetParent !== null);
    if (!f.length) return;
    const [premier, dernier] = [f[0], f[f.length - 1]];
    if (e.shiftKey && (document.activeElement === premier || document.activeElement === modale)) { e.preventDefault(); dernier.focus(); }
    else if (!e.shiftKey && document.activeElement === dernier) { e.preventDefault(); premier.focus(); }
  });
  modale.focus();
  return modale;
}
function retirerModale() {
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.remove());
  document.documentElement.classList.remove('modal-open');
  document.body.classList.remove('modal-open');
}
function closeModal() {
  retirerModale();
  if (focusAvantModale?.isConnected) focusAvantModale.focus();
  focusAvantModale = null;
}

// Site web d'un bénéficiaire : un lien seulement pour une adresse que partage.lienWeb accepte
// (http ou https) ; toute autre valeur, même déjà enregistrée, reste du texte non cliquable.
function lienSite(valeur, contenu) {
  const href = lienWeb(valeur);
  return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${contenu}</a>` : contenu;
}

// Notation affective du bénéficiaire (indicateurSuivi), rendue en badge plutôt qu'en texte brut
// (tableau de bord, référentiel, fiche).
function suiviBadge(code) {
  const s = SUIVI[code] || SUIVI.neutre;
  return `<span class="pill suivi-badge ${s.cls}">${s.icon} ${s.label}</span>`;
}
