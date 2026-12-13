'use strict';
/**
 * Une donnée se lit une fois par rendu, et jamais par une recherche dans une boucle (ticket #41).
 * - Écran : la liste des exercices est lue une fois par renderMain, puis partagée (state) ;
 *   les dons de l'année se dérivent de la liste complète ; une pièce jointe ajoutée ou retirée
 *   met à jour le don sans relire tous les dons de l'année.
 * - Serveur : un bénéficiaire se trouve par index, pas par une recherche par don ; la liste des
 *   dons à estimer d'une année s'écrit une fois (estimation et PDF).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const RACINE = path.join(__dirname, '..');
const lire = (f) => fs.readFileSync(path.join(RACINE, f), 'utf-8');
const compte = (texte, motif) => (texte.match(motif) || []).length;

test('écran : /exercices lu une fois (renderMain), aucun /dons?annee=', () => {
  const ecran = fs.readdirSync(path.join(RACINE, 'public')).filter((f) => f.endsWith('.js')).map((f) => lire('public/' + f)).join('\n');
  assert.ok(ecran.length > 10000, 'portée du contrôle');
  assert.strictEqual(compte(ecran, /api\('GET', '\/exercices'\)/g), 1, '/exercices relu ailleurs que dans renderMain');
  assert.strictEqual(compte(ecran, /\/dons\?annee=/g), 0, 'dons de l’année relus au lieu d’être dérivés');
});

test('serveur : aucune recherche de bénéficiaire par don, liste à estimer écrite une fois', () => {
  const s = lire('server.js');
  assert.doesNotMatch(s, /\.(map|filter|forEach|some|find)\([^\n]*\b(benefDe|catDe)\(db/, 'recherche dans une boucle');
  assert.strictEqual(compte(s, /montant: d\.montant, categorie:/g), 1, 'liste à estimer recopiée');
});
