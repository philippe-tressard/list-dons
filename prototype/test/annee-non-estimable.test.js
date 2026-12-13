'use strict';
/**
 * Exercice sans barème sourcé (ticket #59) : un don daté d'avant le premier millésime reste
 * accepté (comme en 0.2.0) et crée son exercice ; l'écran l'affiche « non estimable » au lieu
 * d'échouer — onglet Paramètres et tableau de bord. Aucun chiffre n'est calculé pour lui.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const fiscal = require('../lib/fiscal');
const { demarrer, connecter, poster, utilisateurDeTest } = require('./aide-serveur');

const AVANT = fiscal.PREMIER_MILLESIME - 1;
const PUBLIC = path.join(__dirname, '..', 'public');
const lire = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf-8');

test(`un don de ${AVANT} est accepté, crée son exercice, et son barème se refuse en 422`, async (t) => {
  const srv = await demarrer({ utilisateur: utilisateurDeTest(), exercices: [], beneficiaires: [{ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false }], dons: [] });
  t.after(() => srv.arreter());
  const cookie = await connecter(srv);
  assert.strictEqual((await poster(srv, '/api/dons', { beneficiaireId: 'b1', date: `${AVANT}-05-01`, montant: '10' }, cookie)).status, 200);
  const ex = await (await fetch(srv.url + '/api/exercices', { headers: { cookie } })).json();
  assert.ok(ex.some((e) => e.annee === AVANT));
  const b = await fetch(srv.url + '/api/baremes/' + AVANT, { headers: { cookie } });
  assert.strictEqual(b.status, 422);
  assert.match((await b.json()).error, /pas d'estimation/);
});

/** Exécute gabarits.js + onglet-parametres.js comme le navigateur, avec une API simulée. */
async function rendreParametres(exercices) {
  const contenu = {};
  const api = async (m, route) => {
    if (route === '/exercices') return exercices.map((annee) => ({ annee }));
    const an = Number(route.split('/').pop());
    const refus = fiscal.refusEstimation(an);
    if (refus) throw new Error(refus.message);
    const b = fiscal.baremePour(an);
    return { annee: an, source: fiscal.anneeSourceBareme(an), premierMillesime: fiscal.PREMIER_MILLESIME, regimes: b.regimes, reportAnnees: b.report_annees };
  };
  const ctx = vm.createContext({ window: { partage: require('../public/partage') }, document: {}, $: () => contenu, api, state: { year: exercices[0] }, etatSauvegarde: async () => ({}), carteSauvegarde: () => '' });
  for (const f of ['gabarits.js', 'onglet-parametres.js']) vm.runInContext(lire(f), ctx, { filename: f });
  await vm.runInContext('tabParams()', ctx);
  return contenu.innerHTML;
}

test(`onglet Paramètres : un exercice ${AVANT} s'affiche « non estimable », les autres gardent leur barème`, async () => {
  const html = await rendreParametres([2025, AVANT]);
  assert.match(html, new RegExp(`${AVANT}[^<]*<span class="muted">\\(non estimable\\)`));
  assert.match(html, /Aucun barème fiscal sourcé/);
  assert.match(html, /2025 <span class="muted">/, 'les autres exercices restent rendus');
});

test("onglet Paramètres : une session expirée reste une erreur (jamais « non estimable »)", async () => {
  const ctx = vm.createContext({ window: { partage: require('../public/partage') }, document: {} });
  vm.runInContext(lire('gabarits.js'), ctx);
  assert.throws(() => vm.runInContext("nonEstimable(new Error('auth'))", ctx), /auth/);
  assert.deepStrictEqual({ ...vm.runInContext("nonEstimable(new Error('x'))", ctx) }, { refus: 'x' });
});

test("tableau de bord : l'estimation refusée devient « non estimable », sans bouton PDF ni chiffre", () => {
  const app = lire('app.js');
  assert.match(app, /api\('GET', '\/estimation\?annee=' \+ state\.year\)\.catch\(nonEstimable\)/);
  assert.match(app, /est\.refus \?/, 'rendu propre à l’exercice non estimable');
});
