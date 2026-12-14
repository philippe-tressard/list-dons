'use strict';
/**
 * Essai de restauration (ticket #43) : une archive se restaure si sa base se lit en
 * entier, porte le compte du foyer et chaque collection, et si chaque reçu qu'elle
 * désigne est présent. Jusqu'au 14/12/2026 aucune archive n'avait jamais été rouverte.
 *
 * L'essai tourne chaque nuit dans `deploy/backup-listdons.sh`, sur un dossier jetable
 * extrait de l'archive : une archive qui échoue est écartée, jamais gardée.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { examiner } = require('../lib/restauration');
const store = require('../lib/store');

const SCRIPT = path.join(__dirname, '..', 'lib', 'restauration.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-restauration-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;

// Une base complète et fictive, avec un reçu sur disque.
function baseSaine() {
  return {
    utilisateur: { identifiant: 'foyer', hash: 'x' },
    exercices: [{ annee: 2025, revenuImposable: null }],
    beneficiaires: [{ id: 'b1', nom: 'Association Alpha' }],
    dons: [{ id: 'd1', annee: 2025, beneficiaireId: 'b1', montant: 5000, justificatifs: [{ id: 'j1', nom: 'recu.pdf', fichier: 'r1.pdf' }] }],
  };
}
// poser(base, { texte, recus }) → dossier restauré jetable
function poser(base, { texte, recus = ['r1.pdf'] } = {}) {
  const d = path.join(tmp, 'cas-' + (++n));
  fs.mkdirSync(path.join(d, store.DOSSIER_RECUS), { recursive: true });
  fs.writeFileSync(path.join(d, store.FICHIER_BASE), texte !== undefined ? texte : JSON.stringify(base));
  for (const r of recus) fs.writeFileSync(path.join(d, store.DOSSIER_RECUS, r), '%PDF-1.4');
  return d;
}

test('une archive saine se restaure, et l’essai dit ce qu’il a lu', () => {
  const r = examiner(poser(baseSaine()));
  assert.strictEqual(r.ok, true, r.raison);
  assert.deepStrictEqual({ dons: r.dons, recus: r.recus }, { dons: 1, recus: 1 });
});

test('une base illisible, absente ou tronquée ne se restaure pas', () => {
  assert.match(examiner(poser(null, { texte: '{"dons": [' })).raison, /JSON/);
  assert.match(examiner(poser(null, { texte: '' })).raison, /JSON/);
  const sansBase = poser(baseSaine()); fs.rmSync(path.join(sansBase, store.FICHIER_BASE));
  assert.match(examiner(sansBase).raison, /absente/);
  assert.match(examiner(path.join(tmp, 'absent')).raison, /absente/);
});

test('une base sans compte du foyer ou sans une collection ne se restaure pas', () => {
  const sansCompte = baseSaine(); sansCompte.utilisateur = null;
  assert.match(examiner(poser(sansCompte)).raison, /compte/);
  for (const k of Object.keys(store.BASE_VIDE).filter((c) => Array.isArray(store.BASE_VIDE[c]))) {
    const b = baseSaine(); delete b[k];
    assert.match(examiner(poser(b)).raison, new RegExp(k), k);
    b[k] = {};
    assert.match(examiner(poser(b)).raison, new RegExp(k), k + ' qui n’est pas une liste');
  }
  for (const texte of ['[]', 'null', '"base"']) assert.strictEqual(examiner(poser(null, { texte })).ok, false, texte);
});

test('un reçu désigné mais absent fait échouer l’essai', () => {
  const r = examiner(poser(baseSaine(), { recus: [] }));
  assert.strictEqual(r.ok, false);
  assert.match(r.raison, /1 reçu/);
});

test('un nom de reçu qui sort du dossier ne se lit pas ailleurs', () => {
  // Le reçu « ../db.json » existe hors du dossier des reçus : il ne compte pas.
  const b = baseSaine(); b.dons[0].justificatifs[0].fichier = '../' + store.FICHIER_BASE;
  assert.strictEqual(examiner(poser(b, { recus: [] })).ok, false);
});

test('la base vide du stockage est figée, et porte les collections que l’essai exige', () => {
  // Que l'essai exige CHACUNE des collections de BASE_VIDE, c'est la boucle du test
  // « sans compte ou sans une collection » qui le prouve ; ici, sa portée.
  assert.ok(Object.keys(store.BASE_VIDE).includes('dons'));
  assert.ok(Object.isFrozen(store.BASE_VIDE), 'BASE_VIDE se lit, elle ne se modifie pas');
});

test('en ligne de commande : code 0, 1, ou 2 sans dossier', () => {
  const lancer = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf-8' });
  const bon = lancer(poser(baseSaine()));
  assert.strictEqual(bon.status, 0, bon.stdout + bon.stderr);
  assert.match(bon.stdout, /^restauration OK/);
  const mauvais = lancer(poser(baseSaine(), { recus: [] }));
  assert.strictEqual(mauvais.status, 1);
  assert.match(mauvais.stdout, /^restauration KO/);
  assert.strictEqual(lancer().status, 2);
});
