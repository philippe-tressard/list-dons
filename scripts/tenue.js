#!/usr/bin/env node
'use strict';
/**
 * Tenue du dépôt (ticket #40) : les règles écrites et mécanisables ont un contrôle.
 *
 *  1. Taille : aucun fichier de code au-delà de 500 lignes (standards/02 §6). L'existant qui
 *     dépasse se déclare dans PLAFONDS, à sa taille actuelle : le plafond ne monte jamais, il
 *     se baisse dès que le fichier maigrit, et l'exception disparaît sous 500 lignes.
 *  2. Motifs interdits : `parseFloat` dans le code de l'application (montants en centimes,
 *     CLAUDE.md) ; un taux fiscal écrit en dur (66 %, 75 %, 20 %, 66 / 100, 0.66, 0,75…) hors du moteur
 *     `lib/fiscal.js` (il se lit dans le barème de l'année, CLAUDE.md : moteur fiscal) ; `docker … prune` sans filtre de projet dans deploy/ et scripts/
 *     (CLAUDE.md : le voisin 5Hostachy est prioritaire).
 *  3. Routes : chaque route du serveur est appelée par au moins un test, avec sa méthode.
 *     Une route sans test se déclare dans SANS_TEST, avec sa raison ; une exception qui ne
 *     sert plus (route testée ou retirée) fait échouer.
 *  4. Duplication (standards/02, principes-code.md §6) : aucune suite de FENETRE lignes
 *     significatives identiques à deux endroits du code (.js, .sh), tests compris. Ne
 *     comptent ni les lignes vides, ni les commentaires, ni les imports (`require`), ni les
 *     lignes de seule ponctuation fermante. Aucune exception aujourd'hui : un bloc écrit
 *     deux fois se factorise (prototype/test/aide-serveur.js : foyerDeTest, ticket #40).
 *  Le lint JS (noms non définis, variables inutilisées…) est l'affaire de scripts/lint.js,
 *  qui demande ESLint ; les modes (shebang ⇔ 100755), de scripts/tester-outillage.sh.
 *
 *   node scripts/tenue.js             contrôle du dépôt
 *   node scripts/tenue.js --autotest  prouve que chaque règle mord, sur des cas fabriqués
 *
 * Sortie 0 = conforme ; 1 = écart ; 2 = contrôle impossible (INCONNU, donc échec : standards/04 §1).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const RACINE = path.join(__dirname, '..');
const LIMITE = 500;
// Fichier → plafond (sa taille le jour où il a été déclaré). Ne monte jamais.
// Vide depuis le 13/12/2026 : app.js est passé sous 500 lignes (ticket #33). Un fichier qui
// dépasse se découpe ; le déclarer ici demande une décision écrite dans la PR.
const PLAFONDS = {};
// Route « MÉTHODE /chemin » → raison. Vérifiée dans les deux sens.
const SANS_TEST = {};
const CODE = /\.(js|sh|css|html)$/;
// Longueur, en lignes significatives, d'un bloc dupliqué qui fait échouer. Mesurée le
// 15/12/2026 : à 6, seul le foyer de test recopié dans trois tests ressortait (factorisé) ;
// à 4, des en-têtes `'use strict'` + `const x = require(…)` qui ne sont pas des règles.
const FENETRE = 6;

// ---- Règles : fonctions pures sur des textes, pour que l'autotest les fasse mordre ----

function ecartsTaille(fichiers, plafonds) {
  const ecarts = [];
  for (const [f, texte] of Object.entries(fichiers)) {
    const n = texte.split('\n').length - (texte.endsWith('\n') ? 1 : 0);
    const plafond = plafonds[f];
    if (plafond === undefined && n > LIMITE) ecarts.push(`${f} : ${n} lignes (> ${LIMITE}) — découper, sans le déclarer`);
    if (plafond !== undefined && n > plafond) ecarts.push(`${f} : ${n} lignes, au-delà de son plafond ${plafond} — il ne grossit pas`);
    if (plafond !== undefined && n < plafond) ecarts.push(`${f} : ${n} lignes, plafond ${plafond} à baisser à ${n}`);
    if (plafond !== undefined && n <= LIMITE) ecarts.push(`${f} : ${n} lignes, sous ${LIMITE} — retirer son plafond`);
  }
  for (const f of Object.keys(plafonds)) if (!(f in fichiers)) ecarts.push(`${f} : plafond déclaré, fichier absent — le retirer`);
  return ecarts;
}

function ecartsMotifs(fichiers) {
  const ecarts = [];
  for (const [f, texte] of Object.entries(fichiers)) {
    texte.split('\n').forEach((l, i) => {
      if (/^prototype\/(?!test\/|node_modules\/)/.test(f) && /\bparseFloat\s*\(/.test(l)) ecarts.push(`${f}:${i + 1} : parseFloat — un montant se lit en centimes entiers (lib/validation.js)`);
      if (/^prototype\/(?!test\/|node_modules\/|lib\/fiscal(\.selftest)?\.js$).*\.(js|html)$/.test(f) && /\b(?:66|75|20)\s*(?:%|\/\s*100\b)|\b0[.,](?:66|75)\b/.test(l)) {
        ecarts.push(`${f}:${i + 1} : taux fiscal écrit en dur — il se lit dans le barème (lib/fiscal.js)`);
      }
      if (/^(deploy|scripts)\//.test(f) && /\bdocker\s+(system|volume|image|container|network|builder)\s+prune\b/.test(l) && !/--filter\s+["']?label=com\.docker\.compose\.project=listdons/.test(l)) {
        ecarts.push(`${f}:${i + 1} : docker … prune sans filtre de projet listdons`);
      }
    });
  }
  return ecarts;
}

/** Lignes qui portent du code : ni vide, ni commentaire, ni import, ni ponctuation fermante seule. */
function significatives(texte) {
  return texte.split('\n').map((l, i) => [l.trim(), i + 1])
    .filter(([l]) => l && !/^(\/\/|#|\*|\/\*)/.test(l) && !/^[\])};,]+$/.test(l) && !/\brequire\(|^'use strict'/.test(l));
}

/** Blocs de `fenetre` lignes significatives identiques à deux endroits ; un écart par bloc (début de la suite). */
function ecartsDuplication(fichiers, fenetre = FENETRE) {
  const vus = new Map();
  for (const [f, texte] of Object.entries(fichiers)) {
    if (!/\.(js|sh)$/.test(f)) continue;
    const lignes = significatives(texte);
    for (let i = 0; i + fenetre <= lignes.length; i++) {
      const cle = lignes.slice(i, i + fenetre).map(([l]) => l).join('\n');
      vus.set(cle, [...(vus.get(cle) || []), { f, i, ligne: lignes[i][1] }]);
    }
  }
  const ecarts = [];
  const dejaDit = new Set();
  for (const lieux of vus.values()) {
    if (lieux.length < 2) continue;
    // Une suite plus longue que la fenêtre se signale une fois : à sa première fenêtre.
    const cle = lieux.map(({ f, i }) => `${f}#${i}`).join('|');
    const precedente = lieux.map(({ f, i }) => `${f}#${i - 1}`).join('|');
    dejaDit.add(cle);
    if (dejaDit.has(precedente)) continue;
    ecarts.push(`${lieux.map(({ f, ligne }) => `${f}:${ligne}`).join(' et ')} : ${fenetre} lignes ou plus identiques — factoriser`);
  }
  return ecarts;
}

/** Routes déclarées : « MÉTHODE /chemin » (le routeur `api` et celui de l'authentification sont montés sous /api). */
function routesDe(sources) {
  return [...sources.matchAll(/\b(api|routeur|app)\.(get|post|put|patch|delete)\('(\/[^']*)'/g)]
    .map((m) => `${m[2].toUpperCase()} ${m[1] === 'app' ? '' : '/api'}${m[3]}`);
}

/** Méthode de chaque appel d'un test vers `chemin` : fetch(…, { method }) ou poster(…) (POST). */
function routesTestees(tests) {
  // Une valeur calculée dans l'URL (`${id}`, `' + id`) devient un segment quelconque.
  const t = tests.replace(/\$\{[^}]+\}/g, ':p').replace(/'\s*\+\s*[\w.[\]()]+/g, ':p');
  return (route) => {
    const [methode, chemin] = route.split(' ');
    const re = new RegExp(`(?:['\`]|:p)${chemin.replace(/:\w+/g, "[^/'\"`\\s?]+")}(?![\\w/-])`, 'g');
    for (const m of t.matchAll(re)) {
      const avant = t.slice(Math.max(0, m.index - 40), m.index);
      const apres = t.slice(m.index, m.index + 300).split(/\n\s*\n|;\n/)[0];
      const explicite = /method:\s*'(\w+)'/.exec(apres)?.[1];
      const trouvee = explicite || (/poster\([^,]*,\s*$/.test(avant) ? 'POST' : 'GET');
      if (trouvee === methode) return true;
    }
    // Table de cas d'un test : ['PATCH', '/dons/d1', …], chemin relatif à /api.
    const relatif = chemin.replace(/^\/api(?=\/)/, '').replace(/:\w+/g, "[^/'\"`\\s?]+");
    return new RegExp(`'${methode}',\\s*(?:['\`]|:p)${relatif}(?![\\w/-])`).test(t);
  };
}

function ecartsRoutes(sources, tests, sansTest) {
  const routes = routesDe(sources);
  const testee = routesTestees(tests);
  const ecarts = [];
  if (routes.length < 25) ecarts.push(`relevé des routes trop court (${routes.length}) : contrôle INCONNU`);
  for (const r of routes) {
    const ok = testee(r);
    if (!ok && !sansTest[r]) ecarts.push(`${r} : appelée par aucun test`);
    if (ok && sansTest[r]) ecarts.push(`${r} : testée, retirer son exception`);
  }
  for (const r of Object.keys(sansTest)) if (!routes.includes(r)) ecarts.push(`${r} : exception d'une route qui n'existe plus`);
  return ecarts;
}

// ---- Dépôt ----

function depot() {
  const suivis = execFileSync('git', ['ls-files'], { cwd: RACINE, encoding: 'utf-8' }).split('\n').filter((f) => CODE.test(f) && !f.includes('node_modules/'));
  if (suivis.length < 20) throw new Error(`git ls-files ne rend que ${suivis.length} fichiers`);
  const fichiers = Object.fromEntries(suivis.filter((f) => fs.existsSync(path.join(RACINE, f))).map((f) => [f, fs.readFileSync(path.join(RACINE, f), 'utf-8')]));
  const lire = (f) => fichiers[f] ?? (() => { throw new Error(`${f} introuvable`); })();
  const tests = Object.entries(fichiers).filter(([f]) => /^prototype\/test\/.*\.js$/.test(f)).map(([, t]) => t).join('\n');
  return [
    ...ecartsTaille(fichiers, PLAFONDS),
    ...ecartsMotifs(fichiers),
    ...ecartsDuplication(fichiers),
    ...ecartsRoutes(lire('prototype/server.js') + lire('prototype/lib/auth.js'), tests, SANS_TEST),
  ];
}

function autotest() {
  const cas = [
    ['taille au-delà de 500', ecartsTaille({ 'a.js': 'x\n'.repeat(501) }, {}).length === 1],
    ['plafond dépassé', ecartsTaille({ 'a.js': 'x\n'.repeat(602) }, { 'a.js': 600 }).length === 1],
    ['plafond à baisser', ecartsTaille({ 'a.js': 'x\n'.repeat(590) }, { 'a.js': 600 }).length === 1],
    ['plafond inutile', ecartsTaille({ 'a.js': 'x\n'.repeat(400) }, { 'a.js': 400 }).length === 1],
    ['plafond tenu', ecartsTaille({ 'a.js': 'x\n'.repeat(600) }, { 'a.js': 600 }).length === 0],
    ['parseFloat', ecartsMotifs({ 'prototype/lib/x.js': 'const m = parseFloat(v);' }).length === 1],
    ['parseFloat en test permis', ecartsMotifs({ 'prototype/test/x.js': 'parseFloat(v)' }).length === 0],
    ['taux en dur hors du moteur', ecartsMotifs({ 'prototype/public/x.js': "libelle: 'Coluche (75 %)'" }).length === 1],
    ['taux décimal hors du moteur', ecartsMotifs({ 'prototype/lib/pdf.js': 'const t = 0.66;' }).length === 1],
    ['taux en fraction hors du moteur', ecartsMotifs({ 'prototype/lib/dons.js': 'const r = m * 66 / 100;' }).length === 1],
    ['taux à virgule hors du moteur', ecartsMotifs({ 'prototype/public/x.js': "aide: 'taux de 0,75'" }).length === 1],
    ['pourcentage CSS permis', ecartsMotifs({ 'prototype/public/styles.css': 'width: 20%;' }).length === 0],
    ['taux dans le moteur permis', ecartsMotifs({ 'prototype/lib/fiscal.js': 'taux: 0.66' }).length === 0],
    // Le cas se fabrique par morceaux : écrit d'un tenant, ce fichier tomberait sous sa propre règle.
    ['prune sans filtre', ecartsMotifs({ 'deploy/x.sh': 'docker image ' + 'prune -f' }).length === 1],
    ['prune filtré permis', ecartsMotifs({ 'deploy/x.sh': 'docker image ' + 'prune -f --filter label=com.docker.compose.project=listdons' }).length === 0],
  ];
  const bloc = Array.from({ length: 6 }, (_, i) => `const v${i} = calcul(${i});`).join('\n');
  cas.push(['bloc recopié dans deux fichiers', ecartsDuplication({ 'a.js': bloc, 'b.js': `// autre\n${bloc}\n` }).length === 1]);
  cas.push(['bloc recopié dans un même fichier', ecartsDuplication({ 'a.js': `${bloc}\nautre();\n${bloc}` }).length === 1]);
  cas.push(['suite longue signalée une fois', ecartsDuplication({ 'a.js': `${bloc}\nfin();`, 'b.js': `${bloc}\nfin();` }).length === 1]);
  cas.push(['cinq lignes permises', ecartsDuplication({ 'a.js': bloc.split('\n').slice(1).join('\n'), 'b.js': bloc.split('\n').slice(1).join('\n') }).length === 0]);
  const entete = "'use strict';\n// x\nconst a = require('a');\nconst b = require('b');\nconst c = require('c');\nconst d = require('d');\nconst e = require('e');\nconst f = require('f');\n});\n";
  cas.push(['imports et commentaires ne comptent pas', ecartsDuplication({ 'a.js': entete, 'b.js': entete }).length === 0]);
  cas.push(['duplication dans un script shell', ecartsDuplication({ 'deploy/a.sh': bloc, 'deploy/b.sh': bloc }).length === 1]);
  const src = Array.from({ length: 24 }, (_, i) => `api.get('/r${i}', f);`).join('\n') + "\napi.patch('/dons/:id', f);";
  const tests = Array.from({ length: 24 }, (_, i) => `fetch(u + '/api/r${i}');`).join('\n');
  cas.push(['route sans test', ecartsRoutes(src, tests, {}).length === 1]);
  cas.push(['méthode distinguée', ecartsRoutes(src, tests + "\nfetch(u + '/api/dons/' + id);", {}).length === 1]);
  cas.push(['route testée par sa méthode', ecartsRoutes(src, tests + "\nfetch(u + '/api/dons/' + id, { method: 'PATCH' });", {}).length === 0]);
  cas.push(['exception devenue inutile', ecartsRoutes(src, tests + "\nfetch(`${u}/api/dons/${id}`, { method: 'PATCH' });", { 'PATCH /api/dons/:id': 'x' }).length === 1]);
  cas.push(['table de cas d’un test', ecartsRoutes(src, tests + "\n['PATCH', '/dons/d1', {}],", {}).length === 0]);
  cas.push(['exception déclarée', ecartsRoutes(src, tests, { 'PATCH /api/dons/:id': 'x' }).length === 0]);
  const rates = cas.filter(([, ok]) => !ok).map(([nom]) => nom);
  if (rates.length) { console.error('Autotest : règle qui ne mord pas — ' + rates.join(', ')); process.exit(1); }
  console.log(`Autotest : ${cas.length} cas, chaque règle mord.`);
}

if (process.argv.includes('--autotest')) autotest();
else {
  let ecarts;
  try { ecarts = depot(); } catch (e) { console.error('Contrôle impossible (INCONNU) : ' + e.message); process.exit(2); }
  if (ecarts.length) { console.error('Tenue :\n  ' + ecarts.join('\n  ')); process.exit(1); }
  console.log('Tenue : taille, motifs interdits, duplication et routes testées conformes.');
}
