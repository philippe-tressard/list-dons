'use strict';
/**
 * Moteur ⇆ écran ⇆ PDF (ticket #38) : un taux, une case 2042, le formateur de montant et
 * l'avertissement s'écrivent une fois. L'écran et le PDF lisent ce que le moteur rend.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { demarrer, connecter, utilisateurDeTest } = require('./aide-serveur');

const racine = path.join(__dirname, '..');
// Code servi ou exécuté (l'auto-test du moteur, qui cite les valeurs attendues, mis à part).
const tous = ['server.js', ...['lib', 'public'].flatMap((d) => fs.readdirSync(path.join(racine, d)).filter((f) => f.endsWith('.js')).map((f) => path.join(d, f)))]
  .filter((f) => !/selftest/.test(f));
const sources = Object.fromEntries(tous.map((f) => [f, fs.readFileSync(path.join(racine, f), 'utf-8')]));
// Le moteur est le seul endroit où un taux et une case 2042 s'écrivent.
const horsMoteur = tous.filter((f) => f !== path.join('lib', 'fiscal.js'));

test('aucun taux ni case 2042 écrit hors de lib/fiscal.js', () => {
  assert.ok(horsMoteur.length > 10 && sources[path.join('lib', 'fiscal.js')], 'portée du contrôle vide');
  for (const f of horsMoteur) {
    const s = sources[f];
    for (const [motif, quoi] of [[/\d+ %/, 'pourcentage écrit en chiffres'], [/7U[A-Z]/, 'case 2042 écrite en dur']]) {
      const ligne = s.split('\n').findIndex((l) => motif.test(l));
      assert.strictEqual(ligne, -1, `${f}:${ligne + 1} : ${quoi}`);
    }
  }
});

test('formateur de montant et avertissement écrits une fois (public/partage.js)', () => {
  const tout = Object.values(sources).join('\n');
  assert.strictEqual((tout.match(/minimumFractionDigits: 2/g) || []).length, 1, 'formateur de montant');
  assert.strictEqual((tout.match(/Estimation indicative/g) || []).length, 1, 'avertissement');
  assert.match(sources[path.join('public', 'partage.js')], /Estimation indicative/);
});

test('l’API rend la case de chaque catégorie et le rappel N-1 sans champ inutilisé', async (t) => {
  const srv = await demarrer({ utilisateur: utilisateurDeTest(), exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }],
    beneficiaires: [{ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false }],
    appreciations: [], recurrents: [],
    dons: [{ id: 'd1', annee: 2024, beneficiaireId: 'b1', date: '2024-03-01', montant: 5000, moyen: 'CB', numeroRecu: '', note: '', recurrentId: null, justificatifs: [] }] });
  t.after(() => srv.arreter());
  const cookie = await connecter(srv);
  const lire = async (r) => (await fetch(srv.url + r, { headers: { cookie } })).json();
  const cats = await lire('/api/categories?annee=2025');
  assert.ok(cats.length === 3 && cats.every((c) => /^7U[A-Z]$/.test(c.case)), JSON.stringify(cats));
  // Un onglet ouvert avant la mise à jour appelle encore /categories sans année : toujours servi.
  const sansAnnee = await fetch(srv.url + '/api/categories', { headers: { cookie } });
  assert.strictEqual(sansAnnee.status, 200);
  assert.ok((await sansAnnee.json()).every((c) => /^7U[A-Z]$/.test(c.case)));
  assert.deepStrictEqual(await lire('/api/rappel-n1?annee=2025'), [{ beneficiaire: (await lire('/api/beneficiaires'))[0], montantN1: 5000 }]);
  // Champs sans lecteur retirés (ticket #36) : l'écran et le PDF lisent l'avertissement dans partage.js.
  const est = await lire('/api/estimation?annee=2025');
  assert.ok(!('_euros' in est) && !('avertissement' in est), Object.keys(est).join());
});

test('le PDF écrit le taux du plafond que le moteur rend (barème fictif à 10 %)', () => {
  const { lignesEstimation } = require('../lib/pdf');
  const lignes = lignesEstimation({ totalDonne: 10000, reductionTotale: 5000, plafond20: 50000, plafondPct20: 10, baseEligible20: 10000, reportable: 0, reportAnnees: 5 });
  assert.deepStrictEqual(lignes, ['Total donné : 100,00 €', 'Réduction estimée : 50,00 €', 'Plafond 10 % du revenu : 100,00 € / 500,00 €']);
});
