#!/usr/bin/env node
'use strict';
/**
 * Tenue du dépôt (ticket #40) : les règles écrites et mécanisables ont un contrôle.
 *
 *  1. Taille : aucun fichier de code au-delà de 500 lignes (standards/02 §6). L'existant qui
 *     dépasse se déclare dans PLAFONDS, à sa taille actuelle : le plafond ne monte jamais, il
 *     se baisse dès que le fichier maigrit, et l'exception disparaît sous 500 lignes.
 *  2. Motifs interdits : `parseFloat` dans le code de l'application (montants en centimes,
 *     CLAUDE.md) ; un taux fiscal écrit en dur (66 %, 75 %, 20 %, 0.66, 0.75) hors du moteur
 *     `lib/fiscal.js` (il se lit dans le barème de l'année, CLAUDE.md : moteur fiscal) ; `docker … prune` sans filtre de projet dans deploy/ et scripts/
 *     (CLAUDE.md : le voisin 5Hostachy est prioritaire).
 *  3. Routes : chaque route du serveur est appelée par au moins un test, avec sa méthode.
 *     Une route sans test se déclare dans SANS_TEST, avec sa raison ; une exception qui ne
 *     sert plus (route testée ou retirée) fait échouer.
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
const PLAFONDS = {
  'prototype/public/app.js': 664, // découpe au fil des lots (#33)
};
// Route « MÉTHODE /chemin » → raison. Vérifiée dans les deux sens.
const SANS_TEST = {
  'GET /api/beneficiaires/:id/appreciations': 'sans écran : retrait ou écran EF-015, décision de Philippe (#36)',
  'POST /api/beneficiaires/:id/appreciations': 'sans écran : retrait ou écran EF-015, décision de Philippe (#36)',
  'POST /api/recurrents/:id/arreter': 'sans écran : retrait ou écran EF-024, décision de Philippe (#36)',
};
const CODE = /\.(js|sh|css|html)$/;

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
      if (/^prototype\/(?!test\/|node_modules\/|lib\/fiscal(\.selftest)?\.js$).*\.(js|html)$/.test(f) && /\b(?:66|75|20)\s*%|\b0\.(?:66|75)\b/.test(l)) {
        ecarts.push(`${f}:${i + 1} : taux fiscal écrit en dur — il se lit dans le barème (lib/fiscal.js)`);
      }
      if (/^(deploy|scripts)\//.test(f) && /\bdocker\s+(system|volume|image|container|network|builder)\s+prune\b/.test(l) && !/--filter\s+["']?label=com\.docker\.compose\.project=listdons/.test(l)) {
        ecarts.push(`${f}:${i + 1} : docker … prune sans filtre de projet listdons`);
      }
    });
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
    ['pourcentage CSS permis', ecartsMotifs({ 'prototype/public/styles.css': 'width: 20%;' }).length === 0],
    ['taux dans le moteur permis', ecartsMotifs({ 'prototype/lib/fiscal.js': 'taux: 0.66' }).length === 0],
    // Le cas se fabrique par morceaux : écrit d'un tenant, ce fichier tomberait sous sa propre règle.
    ['prune sans filtre', ecartsMotifs({ 'deploy/x.sh': 'docker image ' + 'prune -f' }).length === 1],
    ['prune filtré permis', ecartsMotifs({ 'deploy/x.sh': 'docker image ' + 'prune -f --filter label=com.docker.compose.project=listdons' }).length === 0],
  ];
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
  console.log('Tenue : taille, motifs interdits et routes testées conformes.');
}
