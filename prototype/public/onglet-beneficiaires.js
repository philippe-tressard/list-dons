'use strict';
// List-dons — onglet Bénéficiaires : référentiel, fiche (lecture seule) et formulaire
// (création ET édition). Sorti de app.js pour le ramener sous 500 lignes (ticket #33).
// S'appuie sur ce que app.js pose en global ($, api, state, cardHead, getDemoMap,
// anonymiserBeneficiaire, oublierDemo, refreshCurrent) et sur gabarits.js.

async function tabBenef() {
  const c = $('#content');
  const benefsR = await api('GET', '/beneficiaires?all=1');
  const demoMap = state.demo ? await getDemoMap() : null;
  const benefs = state.demo ? benefsR.map((b) => anonymiserBeneficiaire(b, demoMap)) : benefsR;
  const addBtn = state.demo ? '' : '<button class="btn btn-sm btn-primary" id="addbenef">＋ Ajouter un bénéficiaire</button>';
  c.innerHTML = `
    <div class="card">
      ${cardHead(`Référentiel <span class="muted">(${benefs.length})</span>`, addBtn)}
      ${benefs.length ? `<table class="responsive rows"><thead><tr><th>Nom</th><th>Catégorie</th><th>SIREN/RNA</th><th>Contact</th><th>Suivi</th></tr></thead><tbody>
        ${benefs.map((b) => `<tr class="${state.demo ? '' : 'clickable-row'}" data-benef="${b.id}">
          <td data-label="Nom">${esc(b.nom)}${b.archive ? ' <span class="muted">(archivé)</span>' : ''}</td>
          <td data-label="Catégorie">${esc(catLabel(b.categorie))}</td>
          <td data-label="SIREN/RNA">${ouVide(b.identifiant)}</td>
          <td data-label="Contact">${contactCell(b)}</td>
          <td data-label="Suivi">${suiviBadge(b.indicateurSuivi)}</td>
        </tr>`).join('')}
      </tbody></table>${state.demo ? '' : '<p class="muted hint-click">Touchez un bénéficiaire pour voir sa fiche complète et la modifier.</p>'}` : '<p class="muted">Aucun bénéficiaire. Utilisez « ＋ Ajouter un bénéficiaire ».</p>'}
    </div>`;
  if (!state.demo) {
    $('#addbenef').onclick = () => benefModal(null);
    lignesCliquables(c, 'benef', benefs, benefDetail);
  }
}
function contactCell(b) {
  const parts = [];
  if (b.siteWeb) parts.push(lienSite(b.siteWeb, `<span title="${esc(b.siteWeb)}">🌐</span>`));
  if (b.email) parts.push(`<a href="mailto:${esc(b.email)}">✉️</a>`);
  if (b.telephone) parts.push(`<span title="${esc(b.telephone)}">📞</span>`);
  if (b.adresse) parts.push(`<span title="${esc(b.adresse)}">📍</span>`);
  return parts.join(' ') || VIDE;
}

// ---------- Détail d'un bénéficiaire (lecture seule + action Éditer) ----------
function benefDetail(b) {
  const lignes = [
    ['Catégorie fiscale', `${esc(catLabel(b.categorie))} ${caseBadge(b.categorie)}`],
    ['SIREN / RNA', ouVide(b.identifiant)],
    ['Habilité à délivrer des reçus', b.habiliteRecu ? 'Oui' : 'Non'],
    ['Adresse', ouVide(b.adresse)],
    ['Téléphone', ouVide(b.telephone, (t) => `<a href="tel:${esc(t)}">${esc(t)}</a>`)],
    ['Site web', ouVide(b.siteWeb, (u) => lienSite(u, esc(u)))],
    ['Email', ouVide(b.email, (m) => `<a href="mailto:${esc(m)}">${esc(m)}</a>`)],
    ['Notes', ouVide(b.notes)],
    ['Statut', b.archive ? 'Archivé' : 'Actif'],
  ];
  const m = openModal(b.nom, `
    <div class="detail-suivi">${suiviBadge(b.indicateurSuivi)}</div>
    ${listeDetail(lignes)}
    <div class="form-actions"><button class="btn btn-sm btn-primary" id="bd_edit">✏️ Éditer</button></div>`);
  m.querySelector('#bd_edit').onclick = () => benefModal(b);
}

// ---------- Formulaire bénéficiaire (création ET édition, factorisé) ----------
function benefModal(benef) {
  const isEdit = !!benef;
  const b = benef || {};
  const optCat = optionsCat(b.categorie);
  const optSuivi = Object.entries(SUIVI).map(([code, s]) => `<option value="${code}" ${(b.indicateurSuivi || 'neutre') === code ? 'selected' : ''}>${s.icon} ${s.label}</option>`).join('');
  const body = `
    <div id="beneferr"></div>
    <form id="bform">
      <div class="row">
        <div><label for="b_nom">Nom *</label><input id="b_nom" value="${esc(b.nom)}" required /></div>
        <div><label for="b_cat">Catégorie fiscale *</label><select id="b_cat">${optCat}</select></div>
      </div>
      <div class="row">
        <div><label for="b_id">SIREN / RNA (facultatif)</label><input id="b_id" value="${esc(b.identifiant)}" /></div>
        <div><label for="b_hab">Habilité à délivrer des reçus</label><select id="b_hab"><option value="true" ${b.habiliteRecu ? 'selected' : ''}>Oui</option><option value="false" ${isEdit && !b.habiliteRecu ? 'selected' : ''}>Non</option></select></div>
      </div>
      <div class="row">
        <div><label for="b_adr">Adresse (facultatif)</label><input id="b_adr" value="${esc(b.adresse)}" /></div>
        <div><label for="b_tel">Téléphone (facultatif)</label><input id="b_tel" type="tel" value="${esc(b.telephone)}" /></div>
      </div>
      <div class="row">
        <div><label for="b_web">Site web (facultatif)</label><input id="b_web" type="url" value="${esc(b.siteWeb)}" placeholder="https://…" /></div>
        <div><label for="b_email">Email (facultatif)</label><input id="b_email" type="email" value="${esc(b.email)}" /></div>
      </div>
      <div class="row">
        <div><label for="b_suivi">Suivi</label><select id="b_suivi">${optSuivi}</select></div>
        <div><label for="b_notes">Notes (facultatif)</label><input id="b_notes" value="${esc(b.notes)}" /></div>
      </div>
      ${isEdit ? `<div class="row" style="margin-top:.5rem;align-items:center">
        <label style="margin:0"><input type="checkbox" id="b_arch" ${b.archive ? 'checked' : ''} style="width:auto"> Archivé</label>
      </div>` : ''}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Enregistrer</button></div>
    </form>`;
  const m = openModal(isEdit ? 'Éditer le bénéficiaire' : 'Ajouter un bénéficiaire', body);
  m.querySelector('#bform').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        nom: m.querySelector('#b_nom').value, categorie: m.querySelector('#b_cat').value,
        identifiant: m.querySelector('#b_id').value, habiliteRecu: m.querySelector('#b_hab').value === 'true',
        adresse: m.querySelector('#b_adr').value, telephone: m.querySelector('#b_tel').value,
        siteWeb: m.querySelector('#b_web').value, email: m.querySelector('#b_email').value,
        notes: m.querySelector('#b_notes').value, indicateurSuivi: m.querySelector('#b_suivi').value,
      };
      if (isEdit) { payload.archive = m.querySelector('#b_arch').checked; await api('PATCH', '/beneficiaires/' + benef.id, payload); }
      else await api('POST', '/beneficiaires', payload);
      oublierDemo();
      closeModal(); refreshCurrent();
    } catch (err) { m.querySelector('#beneferr').innerHTML = erreurHtml(err.message); }
  };
}
