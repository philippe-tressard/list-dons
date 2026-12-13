'use strict';
/**
 * Routes de l'API : une recherche, un refus, un message et une forme de don s'écrivent une fois
 * (ticket #37, standards/02 §1). Les plafonds ne montent jamais : on les baisse quand on factorise.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const racine = path.join(__dirname, '..');
const lire = (f) => fs.readFileSync(path.join(racine, f), 'utf-8');
const compte = (source, motif) => (source.match(motif) || []).length;
const serveur = lire('server.js');

test('une recherche par identifiant ou par année s’écrit une fois', () => {
  assert.strictEqual(compte(serveur, /\.find\(\(\w+\) => \w+\.id === /g), 1, 'recherche par id hors de parId');
  assert.strictEqual(compte(serveur, /exercices\.find\(/g), 1, 'recherche d’exercice hors de exerciceDe');
});

test('un refus passe par refuser(), un message est écrit une fois', () => {
  // Restent hors de l'aide : le gestionnaire d'erreurs final (413, 400) et le 404 sans corps d'un reçu.
  assert.ok(compte(serveur, /res\.status\(4/g) <= 3, `res.status(4… hors de refuser : ${compte(serveur, /res\.status\(4/g)}`);
  const sources = serveur + lire('lib/validation.js');
  for (const message of ['Introuvable', 'Bénéficiaire inconnu', 'Don introuvable']) {
    assert.strictEqual(compte(sources, new RegExp(`'${message}'`, 'g')), 1, message);
  }
});

test('la forme d’un don se déclare une fois (lib/dons.js)', () => {
  for (const f of ['server.js', 'seed.js']) assert.strictEqual(compte(lire(f), /justificatifs: \[\]/g), 0, f);
  assert.strictEqual(compte(lire('lib/dons.js'), /justificatifs: \[\]/g), 1);
});
