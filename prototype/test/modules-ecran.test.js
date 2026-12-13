'use strict';
/**
 * Les modules de l'écran (ticket #33) : app.js se découpe en fichiers chargés par index.html,
 * dans le même espace global. Un module oublié dans index.html casse l'écran sans erreur de
 * test ; un module chargé après app.js n'existe pas encore quand app.js lance render().
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const index = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf-8');
const charges = [...index.matchAll(/<script src="\/([^"]+)"><\/script>/g)].map((m) => m[1]);
const modules = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.js'));

test('index.html charge chaque module de public/, et rien d’autre', () => {
  assert.ok(modules.length >= 5, 'portée du contrôle');
  assert.deepStrictEqual([...charges].sort(), [...modules].sort());
});

test('app.js est chargé en dernier : il lance render()', () => {
  assert.strictEqual(charges[charges.length - 1], 'app.js');
  assert.match(fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf-8'), /^render\(\)/m);
});

test('chaque fonction appelée par un gestionnaire d’onglet est définie une seule fois', () => {
  const sources = modules.map((f) => fs.readFileSync(path.join(PUBLIC, f), 'utf-8')).join('\n');
  for (const nom of ['tabDashboard', 'tabBenef', 'tabParams', 'benefModal', 'benefDetail', 'donModal', 'donDetail', 'suiviBadge']) {
    assert.strictEqual((sources.match(new RegExp(`^(async )?function ${nom}\\(`, 'gm')) || []).length, 1, nom);
  }
});
