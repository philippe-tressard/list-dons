'use strict';
/**
 * Accessibilité de l'écran (ticket #42, WCAG 2.2 AA : specs/web/exigences-non-fonctionnelles.md).
 * Les gabarits sont des chaînes dans public/*.js : on lit la source. Le comportement au clavier
 * (Échap, retour du focus, Entrée sur une ligne) se vérifie en navigateur, décrit dans la PR.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const dossier = path.join(__dirname, '..', 'public');
const sources = Object.fromEntries(fs.readdirSync(dossier).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(dossier, f), 'utf-8')]));
const gabarits = sources['gabarits.js'];
const ligne = (s, i) => s.slice(0, i).split('\n').length;

test('tout libellé désigne son champ (for= vers un id existant, ou champ imbriqué)', () => {
  let vus = 0;
  for (const [f, s] of Object.entries(sources)) {
    for (const m of s.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)) {
      vus++;
      const cible = /\bfor="([^"]+)"/.exec(m[1]);
      if (cible) assert.ok(s.includes(`id="${cible[1]}"`), `${f}:${ligne(s, m.index)} : for="${cible[1]}" sans champ`);
      else assert.match(m[2], /<(input|select|textarea)\b/, `${f}:${ligne(s, m.index)} : libellé sans champ associé`);
    }
  }
  assert.ok(vus > 25, `portée du contrôle trop faible : ${vus} libellés`);
});

test('une erreur s’annonce (role="alert"), par un seul gabarit', () => {
  assert.match(gabarits, /const erreurHtml = [^\n]*class="alert alert-error" role="alert"/);
  for (const [f, s] of Object.entries(sources)) {
    if (f === 'gabarits.js' || f === 'sauvegarde.js') continue; // le bandeau de sauvegarde est un état (role="status")
    assert.doesNotMatch(s, /alert alert-error/, `${f} : erreur écrite hors d'erreurHtml`);
  }
});

test('la modale est un dialogue : rôle, titre, Échap, focus gardé puis rendu', () => {
  const modale = /function openModal[\s\S]*?\n}\n/.exec(gabarits)?.[0] || '';
  assert.match(modale, /role="dialog" aria-modal="true" aria-labelledby=/);
  assert.match(modale, /'Escape'/);
  assert.match(modale, /'Tab'/, 'le focus reste dans la modale');
  assert.match(gabarits, /function closeModal[\s\S]*?\.focus\(/, 'le focus revient à l’élément qui a ouvert la modale');
});

test('une ligne cliquable s’ouvre aussi au clavier', () => {
  const lignes = /function lignesCliquables[\s\S]*?\n}\n/.exec(gabarits)?.[0] || '';
  assert.match(lignes, /tabIndex = 0/);
  assert.match(lignes, /'Enter'/);
  for (const [f, s] of Object.entries(sources)) {
    if (f === 'gabarits.js') continue;
    assert.doesNotMatch(s, /querySelectorAll\([^)]*tr\[data-/, `${f} : ligne cliquable câblée hors de lignesCliquables`);
  }
});
