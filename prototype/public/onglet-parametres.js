'use strict';
// List-dons — onglet Paramètres : barèmes appliqués, état de la sauvegarde, à propos.
// Sorti de app.js (plus de 500 lignes) le jour où la carte « Sauvegarde » y est entrée
// (ticket #43). S'appuie sur ce que app.js pose en global ($, api, fmtEuros, state) et sur
// sauvegarde.js (etatSauvegarde, carteSauvegarde).

async function tabParams() {
  const c = $('#content');
  const exercices = state.exercices; // lue par renderMain (ticket #41)
  const annees = [...new Set([...(exercices.length ? exercices.map((e) => e.annee) : []), state.year])].sort((a, b) => a - b);
  const baremes = await Promise.all(annees.map((an) => api('GET', '/baremes/' + an).catch((err) => ({ annee: an, ...nonEstimable(err) }))));
  const ref = baremes.find((b) => !b.refus);
  const sauvegarde = await etatSauvegarde();

  const rows = baremes.map((b) => {
    if (b.refus) return `<tr><td data-label="Exercice">${b.annee} <span class="muted">(non estimable)</span></td><td data-label="Barème" colspan="3">${esc(b.refus)}</td></tr>`;
    const g = b.regimes.ir_general, co = b.regimes.ir_coluche, pa = b.regimes.ir_partis;
    const src = b.source !== b.annee ? `<span class="muted">(hérite de ${b.source})</span>` : '<span class="muted">(propre)</span>';
    return `<tr>
      <td data-label="Exercice">${b.annee} ${src}</td>
      <td data-label="Intérêt général">${Math.round(g.taux * 100)} % · plafond ${Math.round(g.plafond.valeur * 100)} % du revenu</td>
      <td data-label="Coluche">${Math.round(co.taux * 100)} % · plafond ${fmtEuros(co.plafond.valeur)}</td>
      <td data-label="Partis politiques">${Math.round(pa.taux * 100)} % · plafond ${fmtEuros(pa.plafond.valeur)}, dans les ${Math.round(g.plafond.valeur * 100)} % du revenu</td>
    </tr>`;
  }).join('');

  c.innerHTML = `
    <div class="card">
      <h2>Barèmes fiscaux par exercice</h2>
      <p class="muted">Règles réellement appliquées à chacun de vos exercices. Une année sans barème propre hérite automatiquement du plus récent barème antérieur — jamais l'inverse : un changement de règle ne peut pas s'appliquer rétroactivement à un exercice déjà clos. Chaque barème cite sa source officielle ; avant le premier barème sourcé${ref ? ` (${ref.premierMillesime})` : ''}, aucune estimation n'est faite.</p>
      <table class="responsive"><thead><tr><th>Exercice</th><th>Intérêt général</th><th>Coluche</th><th>Partis politiques</th></tr></thead><tbody>${rows}</tbody></table>
      ${ref ? `<p class="muted">Excédent des dons d’intérêt général et aux partis au-delà du plafond du revenu imposable : reportable sur ${ref.reportAnnees} ans sur votre déclaration officielle (non suivi automatiquement dans l'app — voir le tableau de bord de l'exercice concerné).</p>` : ''}
    </div>
    ${carteSauvegarde(sauvegarde)}
    <div class="card">
      <h2>À propos</h2>
      <p class="muted">List-dons. Moteur fiscal art. 200 CGI. Données stockées localement.</p>
    </div>`;
}
