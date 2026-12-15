#!/usr/bin/env node
'use strict';
/**
 * Lint JS du dépôt (ticket #40, specs/architecture/principes-code.md §6) : les pièges que la
 * relecture laisse passer — nom non défini (faute de frappe), variable inutilisée, `==`,
 * code inatteignable, clé en double, `var`.
 *
 * ESLint est une dépendance de DÉVELOPPEMENT épinglée de `prototype/` (jamais dans l'image :
 * `npm ci --omit=dev`), la configuration est ici et nulle part ailleurs. Règles choisies une à
 * une parmi celles du noyau d'ESLint : chacune signale un défaut, aucune ne juge le style.
 *
 * Les écrans (`prototype/public/`) sont des scripts classiques chargés l'un après l'autre par
 * index.html : ils se partagent leurs déclarations de premier niveau. Ces noms sont relevés
 * dans les fichiers eux-mêmes (analyse par espree, l'analyseur d'ESLint), jamais recopiés à
 * la main : un nom déclaré dans aucun fichier reste une faute.
 *
 *   node scripts/lint.js             lint du dépôt
 *   node scripts/lint.js --autotest  prouve que chaque règle mord, sur des cas fabriqués
 *
 * Prérequis : `npm ci` dans prototype/. Sortie 0 = conforme ; 1 = écart ; 2 = contrôle
 * impossible (INCONNU, donc échec : standards/04 §1).
 */
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const RACINE = path.join(__dirname, '..');
const ECRANS = path.join(RACINE, 'prototype', 'public');
const CIBLES = ['prototype/**/*.js', 'scripts/**/*.js'];
const IGNORES = ['prototype/node_modules/**'];
// En dessous, le relevé n'a pas vu le dépôt : INCONNU, pas un vert.
const MINIMUM_FICHIERS = 40;

function outils() {
  const exiger = createRequire(path.join(RACINE, 'prototype', 'package.json'));
  try {
    return { ESLint: exiger('eslint').ESLint, espree: exiger('espree'), globals: exiger('globals') };
  } catch (e) {
    console.error(`Contrôle impossible (INCONNU) : ${e.message} — lancer \`npm ci\` dans prototype/.`);
    process.exit(2);
  }
}

const REGLES = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
  eqeqeq: ['error', 'smart'],
  'no-var': 'error',
  'prefer-const': 'error',
  'no-redeclare': 'error',
  'no-const-assign': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-duplicate-case': 'error',
  'no-dupe-else-if': 'error',
  'no-unreachable': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-negation': 'error',
  'no-self-assign': 'error',
  'no-cond-assign': 'error',
  'no-fallthrough': 'error',
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-unused-expressions': 'error',
  'no-useless-escape': 'error',
  'no-useless-catch': 'error',
  'no-sparse-arrays': 'error',
  'no-loss-of-precision': 'error',
  'no-async-promise-executor': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
};

/** Noms déclarés au premier niveau d'un script d'écran (fonctions, classes, const/let/var, déstructuration comprise). */
function declarationsDe(espree, source) {
  const noms = new Set();
  const motif = (p) => {
    if (!p) return;
    if (p.type === 'Identifier') noms.add(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((q) => motif(q.type === 'RestElement' ? q.argument : q.value));
    else if (p.type === 'ArrayPattern') p.elements.forEach(motif);
    else if (p.type === 'AssignmentPattern') motif(p.left);
    else if (p.type === 'RestElement') motif(p.argument);
  };
  for (const n of espree.parse(source, { ecmaVersion: 'latest', sourceType: 'script' }).body) {
    if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) noms.add(n.id.name);
    if (n.type === 'VariableDeclaration') n.declarations.forEach((d) => motif(d.id));
  }
  return noms;
}

/**
 * Un nom déclaré au premier niveau de deux scripts d'écran : `const`/`let` → SyntaxError au
 * chargement du second, `function` → le second remplace le premier sans un mot.
 */
function doublonsEntreEcrans(parFichier) {
  const vus = new Map();
  for (const [f, noms] of Object.entries(parFichier)) for (const n of noms) vus.set(n, [...(vus.get(n) || []), f]);
  return [...vus].filter(([, fs]) => fs.length > 1).map(([n, fs]) => `${n} : déclaré au premier niveau de ${fs.join(' et ')} — un seul script le déclare`);
}

/** Configuration ESLint ; `partages` : les noms que les scripts d'écran se partagent. */
function configuration(globals, partages) {
  const communs = Object.fromEntries([...partages].map((n) => [n, 'writable']));
  return [
    { ignores: IGNORES },
    {
      files: ['**/*.js'],
      ignores: ['prototype/public/**'],
      languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs', globals: { ...globals.node } },
      rules: REGLES,
    },
    {
      files: ['prototype/public/**/*.js'],
      languageOptions: { ecmaVersion: 'latest', sourceType: 'script', globals: { ...globals.browser, ...communs, module: 'readonly' } },
      rules: {
        ...REGLES,
        // Un nom de premier niveau sert aux autres scripts : seules les variables locales se jugent.
        'no-unused-vars': ['error', { vars: 'local', args: 'none', caughtErrors: 'none' }],
        // Un `let` de premier niveau peut être réaffecté par un autre script : ESLint ne lit qu'un fichier.
        'prefer-const': 'off',
        // Les noms partagés sont déclarés comme globaux pour no-undef ; le même nom déclaré dans
        // deux scripts se juge par doublonsEntreEcrans(), qui voit tous les fichiers à la fois.
        'no-redeclare': ['error', { builtinGlobals: false }],
      },
    },
  ];
}

function moteur(o, partages) {
  return new o.ESLint({ cwd: RACINE, overrideConfigFile: true, overrideConfig: configuration(o.globals, partages), errorOnUnmatchedPattern: true });
}

const resume = (resultats) => resultats.flatMap((r) => r.messages.map((m) => `${path.relative(RACINE, r.filePath)}:${m.line} : ${m.message} (${m.ruleId || 'analyse'})`));

async function depot(o) {
  const parFichier = {};
  for (const f of fs.readdirSync(ECRANS).filter((f) => f.endsWith('.js'))) {
    parFichier[`prototype/public/${f}`] = declarationsDe(o.espree, fs.readFileSync(path.join(ECRANS, f), 'utf-8'));
  }
  const partages = new Set(Object.values(parFichier).flatMap((s) => [...s]));
  if (partages.size < 20) throw new Error(`seulement ${partages.size} noms partagés relevés dans prototype/public/`);
  const resultats = await moteur(o, partages).lintFiles(CIBLES);
  if (resultats.length < MINIMUM_FICHIERS) throw new Error(`seulement ${resultats.length} fichiers lus (minimum ${MINIMUM_FICHIERS})`);
  return { ecarts: [...doublonsEntreEcrans(parFichier), ...resume(resultats)], lus: resultats.length };
}

async function autotest(o) {
  const partages = declarationsDe(o.espree, "const { MOYENS, fmtEuros } = window.partage;\nfunction api() {}\nlet state = {};");
  const eslint = moteur(o, partages);
  const lint = async (fichier, texte) => resume(await eslint.lintText(texte, { filePath: path.join(RACINE, fichier) })).length;
  const cas = [
    ['nom non défini côté serveur', await lint('prototype/lib/x.js', "'use strict';\nmodule.exports = () => montnt;\n") === 1],
    ['variable inutilisée', await lint('prototype/lib/x.js', "'use strict';\nfunction f() { const inutile = 1; return 2; }\nmodule.exports = f;\n") === 1],
    ['égalité lâche', await lint('scripts/x.js', "'use strict';\nmodule.exports = (a) => a == 2;\n") === 1],
    ['var', await lint('prototype/lib/x.js', "'use strict';\nvar a = 1;\nmodule.exports = a;\n") === 1],
    ['code inatteignable', await lint('prototype/lib/x.js', "'use strict';\nmodule.exports = () => { return 1; console.log(2); };\n") === 1],
    ['clé en double', await lint('prototype/lib/x.js', "'use strict';\nmodule.exports = { a: 1, a: 2 };\n") === 1],
    ['nom partagé entre écrans permis', await lint('prototype/public/x.js', "'use strict';\nfunction g() { return fmtEuros(MOYENS.length) + api(); }\n") === 0],
    ['nom non défini côté écran', await lint('prototype/public/x.js', "'use strict';\nfunction g() { return fmtEuro(1); }\n") === 1],
    ['variable locale inutilisée côté écran', await lint('prototype/public/x.js', "'use strict';\nfunction g() { const inutile = 1; return 2; }\n") === 1],
    ['nom déclaré par deux écrans', doublonsEntreEcrans({ 'a.js': new Set(['api', 'x']), 'b.js': new Set(['api']) }).length === 1],
    ['écrans sans doublon', doublonsEntreEcrans({ 'a.js': new Set(['x']), 'b.js': new Set(['y']) }).length === 0],
    ['code conforme', await lint('prototype/lib/x.js', "'use strict';\nconst fs = require('fs');\nmodule.exports = (a) => a === null || fs.existsSync(a);\n") === 0],
  ];
  const rates = cas.filter(([, ok]) => !ok).map(([nom]) => nom);
  if (rates.length) { console.error('Autotest : règle qui ne mord pas — ' + rates.join(', ')); process.exit(1); }
  console.log(`Autotest : ${cas.length} cas, chaque règle mord.`);
}

(async () => {
  const o = outils();
  if (process.argv.includes('--autotest')) return autotest(o);
  let r;
  try { r = await depot(o); } catch (e) { console.error('Contrôle impossible (INCONNU) : ' + e.message); process.exit(2); }
  if (r.ecarts.length) { console.error('Lint :\n  ' + r.ecarts.join('\n  ')); process.exit(1); }
  console.log(`Lint : ${r.lus} fichiers, aucun écart.`);
})().catch((e) => { console.error('Contrôle impossible (INCONNU) : ' + e.message); process.exit(2); });
