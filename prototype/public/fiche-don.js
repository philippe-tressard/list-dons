'use strict';
// List-dons — fiche d'un don : détail (lecture seule + actions), formulaire (création ET
// édition, don unique ou récurrent) et pièces jointes. Sorti de app.js pour le ramener sous
// 500 lignes (ticket #33). S'appuie sur ce que app.js pose en global ($, api, state,
// oublierDemo, tabDashboard) et sur gabarits.js (openModal, closeModal, erreurHtml…).

// ---------- Détail d'un don (lecture seule + actions) ----------
function donDetail(don, benefs, montantN1) {
  const b = don.beneficiaire || {};
  const lignes = [
    ['Bénéficiaire', esc(b.nom || '?') + (don.recurrentId ? ' 🔁 <span class="muted">(don récurrent)</span>' : '')],
    ['Catégorie fiscale', `${esc(catLabel(b.categorie))} ${caseBadge(b.categorie)}`],
    ['Montant', fmtEuros(don.montant)],
    ['Date de versement', esc(don.date)],
    ['Moyen de paiement', esc(don.moyen || '—')],
    ['N° de reçu fiscal', ouVide(don.numeroRecu)],
    montantN1 ? [`Versé à ce bénéficiaire en ${state.year - 1}`, fmtEuros(montantN1)] : null,
    ['Note / raison', ouVide(don.note)],
  ].filter(Boolean);
  const attach = listePieces(don, { prefixe: '📎 ' });
  const m = openModal('Détail du don', `
    ${listeDetail(lignes)}
    <h3 class="detail-h3">Reçu fiscal / pièces jointes</h3>${attach}
    <div class="form-actions">
      <button class="btn btn-sm btn-danger-outline" id="dd_del">🗑️ Supprimer</button>
      <button class="btn btn-sm btn-primary" id="dd_edit">✏️ Éditer</button>
    </div>`);
  m.querySelector('#dd_edit').onclick = () => donModal(don, benefs);
  m.querySelector('#dd_del').onclick = async () => {
    const n = (don.justificatifs || []).length; // les reçus partent avec le don (ticket #35)
    if (!confirm(n ? `Supprimer ce don et ${n > 1 ? `ses ${n} reçus` : 'son reçu'} ? ${n > 1 ? 'Ils seront effacés' : 'Il sera effacé'} définitivement : gardez-en une copie pour vos preuves.` : 'Supprimer ce don ?')) return;
    await api('DELETE', '/dons/' + don.id); closeModal(); tabDashboard();
  };
}

// ---------- Formulaire don (création ET édition, factorisé) ----------
// don === null → création (fréquence + création de bénéficiaire en ligne + PJ à la volée).
// don fourni  → édition (+ gestion complète des pièces jointes existantes).
function donModal(don, benefs) {
  const isEdit = !!don;
  const d = don || {};
  const optCat = optionsCat();
  const optMoyen = MOYENS.map((o) => `<option ${o === d.moyen ? 'selected' : ''}>${o}</option>`).join('');
  const body = `
    <div id="donerr"></div>
    <form id="donform">
      <div class="row">
        <div><label for="benefsel">Bénéficiaire *</label>
          <select id="benefsel" required>
            ${isEdit ? '' : '<option value="">— choisir —</option>'}
            ${benefs.map((b) => `<option value="${b.id}" ${b.id === d.beneficiaireId ? 'selected' : ''}>${esc(b.nom)} · ${esc(catLabel(b.categorie))}</option>`).join('')}
            <option value="__new">+ Créer un bénéficiaire…</option>
          </select>
        </div>
        <div><label for="montant">Montant (€) *</label><input id="montant" type="number" step="0.01" min="0" value="${isEdit ? (d.montant / 100).toFixed(2) : ''}" required /></div>
      </div>
      <div id="newbenef" class="hidden card" style="background:var(--bg);margin:.5rem 0">
        <div class="row">
          <div><label for="nb_nom">Nom du bénéficiaire *</label><input id="nb_nom" /></div>
          <div><label for="nb_cat">Catégorie fiscale *</label><select id="nb_cat">${optCat}</select></div>
        </div>
        <div><label for="nb_id">SIREN / RNA (facultatif)</label><input id="nb_id" /></div>
      </div>
      <div class="row">
        <div><label for="date">Date *</label><input id="date" type="date" value="${isEdit ? esc(d.date) : state.year + '-01-01'}" required /></div>
        ${isEdit ? '' : `<div><label for="freq">Fréquence</label>
          <select id="freq"><option value="unique">Unique</option><option value="mensuel">Mensuel</option><option value="trimestriel">Trimestriel</option><option value="annuel">Annuel</option></select>
        </div>`}
        <div><label for="moyen">Moyen de paiement</label><select id="moyen">${optMoyen}</select></div>
      </div>
      <div class="row">
        <div><label for="numeroRecu">N° de reçu fiscal (facultatif)</label><input id="numeroRecu" value="${esc(d.numeroRecu)}" /></div>
        ${isEdit
          ? `<div><label for="note">Note / raison du don (facultatif)</label><input id="note" value="${esc(d.note)}" /></div>`
          : `<div id="pjwrap"><label for="pj">Pièce jointe / reçu (facultatif)</label><input id="pj" type="file" accept=".pdf,.jpg,.jpeg,.png" /></div>`}
      </div>
      ${isEdit ? '' : '<label for="note">Note / raison du don (facultatif)</label><input id="note" />'}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Enregistrer</button></div>
    </form>
    ${isEdit ? `
      <h3 class="detail-h3">Reçu fiscal / pièces jointes</h3>
      <div id="e_attach"></div>
      <label class="btn btn-sm btn-outline" style="cursor:pointer;display:inline-block;margin-top:.4rem">＋ Ajouter une pièce jointe<input type="file" id="e_upl" style="display:none"></label>` : ''}`;
  const m = openModal(isEdit ? 'Éditer le don' : 'Ajouter un don', body);

  m.querySelector('#benefsel').onchange = (e) => m.querySelector('#newbenef').classList.toggle('hidden', e.target.value !== '__new');
  const freqSel = m.querySelector('#freq');
  if (freqSel) freqSel.onchange = (e) => m.querySelector('#pjwrap').classList.toggle('hidden', e.target.value !== 'unique');
  if (isEdit) wireAttachments(m, don);

  m.querySelector('#donform').onsubmit = async (e) => {
    e.preventDefault();
    const errBox = m.querySelector('#donerr');
    try {
      let benefId = m.querySelector('#benefsel').value;
      if (benefId === '__new') {
        if (!m.querySelector('#nb_nom').value) throw new Error('Nom du bénéficiaire requis');
        const nb = await api('POST', '/beneficiaires', { nom: m.querySelector('#nb_nom').value, categorie: m.querySelector('#nb_cat').value, identifiant: m.querySelector('#nb_id').value });
        oublierDemo(); benefId = nb.id;
      }
      if (!benefId) throw new Error('Choisissez un bénéficiaire');
      const commun = {
        beneficiaireId: benefId, date: m.querySelector('#date').value, montant: m.querySelector('#montant').value,
        moyen: m.querySelector('#moyen').value, numeroRecu: m.querySelector('#numeroRecu').value, note: m.querySelector('#note').value,
      };
      if (isEdit) {
        await api('PATCH', '/dons/' + don.id, commun);
      } else {
        const freq = m.querySelector('#freq').value;
        if (freq === 'unique') {
          const created = await api('POST', '/dons', commun);
          const fichier = m.querySelector('#pj').files[0];
          if (fichier) { const fd = new FormData(); fd.append('fichier', fichier); await api('POST', '/dons/' + created.id + '/justificatifs', fd, true).catch((e) => e.message !== 'auth' && alert('Don enregistré, mais le reçu n’a pas été joint : ' + e.message)); }
        } else {
          const r = await api('POST', '/recurrents', { beneficiaireId: benefId, montant: commun.montant, frequence: freq, dateDebut: commun.date, moyen: commun.moyen, note: commun.note, annee: state.year });
          alert(r.versementsGeneres + ' versement(s) généré(s) pour ' + state.year + '.');
        }
      }
      closeModal(); tabDashboard();
    } catch (err) { errBox.innerHTML = erreurHtml(err.message); }
  };
}

// Gestion des pièces jointes d'un don dans une modale d'édition (liste + ajout + suppression).
function wireAttachments(m, don) {
  const attachHtml = () => listePieces(don, { action: (j) => `<button type="button" class="btn-danger" data-rmj="${j.id}">🗑️</button>` });
  // La réponse du serveur suffit : aucune relecture des dons de l'année (ticket #41).
  const refresh = () => { m.querySelector('#e_attach').innerHTML = attachHtml(); wireRm(); };
  const wireRm = () => m.querySelectorAll('[data-rmj]').forEach((b) => b.onclick = async () => {
    if (!confirm('Supprimer cette pièce jointe ?')) return;
    await api('DELETE', '/dons/' + don.id + '/justificatifs/' + b.dataset.rmj);
    don.justificatifs = don.justificatifs.filter((j) => j.id !== b.dataset.rmj); refresh();
  });
  refresh();
  m.querySelector('#e_upl').onchange = async (e) => {
    const fd = new FormData(); fd.append('fichier', e.target.files[0]);
    const j = await api('POST', '/dons/' + don.id + '/justificatifs', fd, true).catch((err) => err.message !== 'auth' && alert(err.message)); e.target.value = '';
    if (j?.id) { don.justificatifs = [...don.justificatifs, j]; refresh(); }
  };
}
