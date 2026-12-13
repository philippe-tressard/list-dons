'use strict';
/**
 * Contraste des couples texte/fond de public/styles.css, dans les deux thèmes (ticket #52) :
 * WCAG 2.2 AA, 4,5:1 pour le texte (specs/web/exigences-non-fonctionnelles.md).
 * Chaque règle qui pose une couleur de texte est mesurée contre son propre fond, ou, sans fond,
 * contre les deux fonds de page (--bg et --surface). Un fond hérité d'un ancêtre se déclare
 * ci-dessous, et une déclaration qui ne sert plus fait échouer le test.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SEUIL = 4.5;
// Sélecteur → fond de l'ancêtre qui le porte (la règle ne déclare pas de fond).
const FOND_HERITE = {
  'header.topbar h1': 'var(--primary)',
  'header.topbar .year-pick': 'var(--primary)',
};

/** Blocs { media, sel, decls } d'une feuille simple (pas de @media imbriqués). */
function blocs(css) {
  const sortie = []; const pile = [];
  for (const t of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}|(@media[^{]*)\{|\}/g)) {
    if (t[3]) { pile.push(t[3].trim()); continue; }
    if (t[0] === '}') { pile.pop(); continue; }
    const decls = Object.fromEntries(t[2].split(';').map((d) => d.split(':')).filter((p) => p.length >= 2).map(([k, ...v]) => [k.trim(), v.join(':').trim()]));
    sortie.push({ media: pile.at(-1) || null, sel: t[1].trim(), decls });
  }
  return sortie;
}
const hex = (c) => { c = c.slice(1); if (c.length === 3) c = [...c].map((x) => x + x).join(''); return [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16)); };
const lum = (c) => { const [r, g, b] = hex(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/** Couples sous le seuil, pour les deux thèmes, et sélecteurs de FOND_HERITE employés. */
function couplesFaibles(css, fondHerite = {}) {
  const tous = blocs(css);
  const sombre = (b) => /prefers-color-scheme:\s*dark/.test(b.media || '');
  const faibles = []; const herites = new Set(); let mesures = 0;
  for (const theme of ['clair', 'sombre']) {
    const v = {};
    for (const b of tous) if (b.sel === ':root' && (!b.media || (theme === 'sombre' && sombre(b)))) Object.assign(v, b.decls);
    const couleur = (c) => { for (let k = 0; k < 5 && c; k++) { const m = /^var\((--[\w-]+)\)$/.exec(c); if (!m) break; c = v[m[1]]; } return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c || '') ? c : null; };
    for (const b of tous.filter((x) => x.sel !== ':root' && (!sombre(x) || theme === 'sombre'))) {
      const texte = b.decls.color && couleur(b.decls.color);
      if (!texte) continue;
      if (fondHerite[b.sel]) herites.add(b.sel);
      const propre = b.decls.background || b.decls['background-color'] || fondHerite[b.sel];
      const fond = propre && couleur(propre.split(' ')[0]);
      for (const f of fond ? [fond] : [couleur('var(--bg)'), couleur('var(--surface)')]) {
        mesures++;
        const r = ratio(texte, f);
        if (r < SEUIL) faibles.push(`${theme} ${b.sel} : ${b.decls.color} sur ${f} = ${r.toFixed(2)}:1`);
      }
    }
  }
  return { faibles, herites, mesures };
}

test('le contrôle refuse un texte peu contrasté (cas fabriqué)', () => {
  const css = ':root{--bg:#fff;--surface:#fff;--p:#777}@media (prefers-color-scheme: dark){:root{--bg:#000;--surface:#000}}a{color:var(--p)}h1{color:#000}';
  const { faibles } = couplesFaibles(css);
  assert.ok(faibles.some((f) => f.startsWith('clair a')), faibles.join('\n'));
  assert.ok(faibles.some((f) => f.startsWith('sombre h1')), 'h1 noir sur fond sombre');
});

test('tout couple texte/fond de styles.css atteint 4,5:1 dans les deux thèmes', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf-8');
  const { faibles, herites, mesures } = couplesFaibles(css, FOND_HERITE);
  assert.ok(mesures > 60, `portée du contrôle trop faible : ${mesures} couples`);
  assert.deepStrictEqual(faibles, []);
  assert.deepStrictEqual([...herites].sort(), Object.keys(FOND_HERITE).sort(), 'fond hérité déclaré mais plus employé');
});

test('aucun fond ni couleur de texte écrit en dur dans le HTML produit par le JS', () => {
  // Un style en ligne échappe à la mesure ci-dessus : une couleur se pose par une classe de styles.css.
  const dossier = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(dossier).filter((x) => /\.(js|html)$/.test(x))) {
    const lignes = fs.readFileSync(path.join(dossier, f), 'utf-8').split('\n');
    const i = lignes.findIndex((l) => /style="(?:[^"]*[;\s])?(?:color|background)\s*:\s*#/.test(l));
    assert.strictEqual(i, -1, `${f}:${i + 1} : couleur en ligne`);
  }
});
