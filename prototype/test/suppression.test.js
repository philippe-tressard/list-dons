'use strict';
/**
 * Suppression : un don supprimé emporte ses reçus, un envoi refusé ne laisse rien sur le disque,
 * et les reçus déjà orphelins sont relevés au démarrage sans être effacés (ticket #35,
 * specs/web/exigences-non-fonctionnelles.md : suppression complète).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { demarrer, connecter, utilisateurDeTest } = require('./aide-serveur');

const PDF = Buffer.from('%PDF-1.4\n% reçu fictif de test\n%%EOF\n', 'latin1');
const don = (id, justificatifs) => ({ id, annee: 2025, beneficiaireId: 'b1', date: '2025-03-01', montant: 5000, moyen: 'CB', numeroRecu: '', note: '', recurrentId: null, justificatifs });

let srv, cookie;
test.before(async () => {
  srv = await demarrer({
    utilisateur: utilisateurDeTest(),
    exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }],
    beneficiaires: [{ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false }],
    appreciations: [],
    dons: [
      don('d-supprime', [{ id: 'j1', nom: 'recu.pdf', fichier: 'f-1', type: 'application/pdf' }, { id: 'j2', nom: 'ancien.pdf', fichier: 'f-2', type: 'application/pdf' }]),
      don('d-garde', [{ id: 'j3', nom: 'recu.pdf', fichier: 'f-3', type: 'application/pdf' }]),
    ],
    recurrents: [],
  }, { 'f-1': PDF, 'f-2': PDF, 'f-3': PDF, 'f-orphelin': PDF });
  cookie = await connecter(srv);
});
test.after(() => srv?.arreter());
const stockes = () => fs.readdirSync(path.join(srv.dossier, 'uploads')).sort();

test('au démarrage, les reçus orphelins sont comptés dans le journal, et laissés en place', () => {
  assert.match(srv.journal(), /Reçus orphelins : 1\b/);
  assert.ok(stockes().includes('f-orphelin'), 'aucun fichier effacé sans décision');
});

test('supprimer un don efface ses reçus, et seulement les siens', async () => {
  const r = await fetch(srv.url + '/api/dons/d-supprime', { method: 'DELETE', headers: { cookie } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(stockes(), ['f-3', 'f-orphelin']);
});

test('un reçu envoyé vers un don inexistant est refusé (404) sans rester sur le disque', async () => {
  const avant = stockes();
  const form = new FormData();
  form.append('fichier', new Blob([PDF], { type: 'application/pdf' }), 'recu.pdf');
  const r = await fetch(srv.url + '/api/dons/inexistant/justificatifs', { method: 'POST', body: form, headers: { cookie } });
  assert.strictEqual(r.status, 404);
  assert.deepStrictEqual(stockes(), avant);
});

test('retirer une pièce efface son fichier et la retire du don, qui reste', async () => {
  const r = await fetch(srv.url + '/api/dons/d-garde/justificatifs/j3', { method: 'DELETE', headers: { cookie } });
  assert.strictEqual(r.status, 200);
  assert.ok(!stockes().includes('f-3'), 'fichier de la pièce effacé');
  const dons = await (await fetch(srv.url + '/api/dons', { headers: { cookie } })).json();
  assert.deepStrictEqual(dons.find((d) => d.id === 'd-garde')?.justificatifs, []);
  const inconnue = await fetch(srv.url + '/api/dons/d-garde/justificatifs/j3', { method: 'DELETE', headers: { cookie } });
  assert.strictEqual(inconnue.status, 404);
});
