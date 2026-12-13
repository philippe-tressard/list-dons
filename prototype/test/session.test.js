'use strict';
/**
 * Session et authentification : ce que lit un client non connecté, la limitation de débit
 * des routes de compte, la révocation des jetons (lib/auth.js, seul module qui en décide).
 * Chaque scénario a son serveur : le compteur de tentatives vit par instance.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { demarrer } = require('./aide-serveur');

const COMPTE = { identifiant: 'demo@list-dons.fr', motDePasse: 'mot-de-passe-de-test' };
const base = () => ({
  utilisateur: { identifiant: COMPTE.identifiant, hash: bcrypt.hashSync(COMPTE.motDePasse, 4) },
  exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }],
  beneficiaires: [], appreciations: [], dons: [], recurrents: [],
});

function poster(srv, route, corps, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  return fetch(srv.url + route, { method: 'POST', headers, body: JSON.stringify(corps) });
}
const lire = (srv, route, cookie) => fetch(srv.url + route, cookie ? { headers: { cookie } } : {});
const cookieDe = (r) => (r.headers.get('set-cookie') || '').split(';')[0];
async function connecter(srv, motDePasse = COMPTE.motDePasse) {
  const r = await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: motDePasse });
  assert.strictEqual(r.status, 200, srv.journal());
  return cookieDe(r);
}
// Le code est inscrit au journal du serveur : c'est le canal prévu (specs/web/authentification.md).
const dernierCode = (srv) => [...srv.journal().matchAll(/CODE À USAGE UNIQUE : ([0-9A-F]+)/g)].pop()?.[1];

async function avecServeur(fn) {
  const srv = await demarrer(base());
  try { await fn(srv); } finally { srv.arreter(); }
}

// ---- claude-config#775 : rien d'autre que les clés déclarées, sans connexion --------------
test('sans connexion, /api/session ne rend que authenticated, hasAccount et version', () => avecServeur(async (srv) => {
  const s = await (await lire(srv, '/api/session')).json();
  assert.deepStrictEqual(Object.keys(s).sort(), ['authenticated', 'hasAccount', 'version']);
  assert.strictEqual(s.authenticated, false);
  assert.strictEqual(s.hasAccount, true);
  assert.ok(!JSON.stringify(s).includes(COMPTE.identifiant), 'identifiant du compte servi');
}));

test('connecté, /api/session rend les mêmes clés, authenticated vrai', () => avecServeur(async (srv) => {
  const s = await (await lire(srv, '/api/session', await connecter(srv))).json();
  assert.deepStrictEqual(Object.keys(s).sort(), ['authenticated', 'hasAccount', 'version']);
  assert.strictEqual(s.authenticated, true);
}));

// ---- Non-régression : connexion, mot de passe oublié, accès aux données --------------------
test('connexion, mot de passe oublié puis nouvelle connexion : le parcours marche', () => avecServeur(async (srv) => {
  const cookie = await connecter(srv);
  assert.strictEqual((await lire(srv, '/api/dons?annee=2025', cookie)).status, 200);
  assert.strictEqual((await poster(srv, '/api/forgot', { identifiant: COMPTE.identifiant })).status, 200);
  const code = dernierCode(srv);
  assert.ok(code, 'code absent du journal');
  const r = await poster(srv, '/api/reset', { identifiant: COMPTE.identifiant, code, password: 'nouveau-mot-de-passe' });
  assert.strictEqual(r.status, 200, await r.text());
  await connecter(srv, 'nouveau-mot-de-passe');
  assert.strictEqual((await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: COMPTE.motDePasse })).status, 401);
}));

test('quelques échecs de connexion puis un succès : pas de verrouillage', () => avecServeur(async (srv) => {
  for (let i = 0; i < 3; i++) assert.strictEqual((await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: 'faux' })).status, 401);
  await connecter(srv);
}));

// ---- claude-config#776 : limitation effective de /forgot et /reset ------------------------
test('/api/forgot rejoué en boucle finit en 429, et n’inscrit plus de code au journal', () => avecServeur(async (srv) => {
  const statuts = [];
  for (let i = 0; i < 30; i++) statuts.push((await poster(srv, '/api/forgot', { identifiant: COMPTE.identifiant })).status);
  const premier429 = statuts.indexOf(429);
  assert.ok(premier429 > 0 && premier429 <= 10, `statuts : ${statuts.join(' ')}`);
  assert.ok(statuts.slice(premier429).every((s) => s === 429), `statuts : ${statuts.join(' ')}`);
  const codes = [...srv.journal().matchAll(/CODE À USAGE UNIQUE/g)].length;
  assert.strictEqual(codes, premier429, 'un code inscrit par appel accepté, aucun au-delà');
}));

test('des codes faux sur /api/reset finissent en 429, même si /api/forgot est rejoué', () => avecServeur(async (srv) => {
  const statuts = [];
  for (let i = 0; i < 6; i++) {
    statuts.push((await poster(srv, '/api/forgot', { identifiant: COMPTE.identifiant })).status);
    statuts.push((await poster(srv, '/api/reset', { identifiant: COMPTE.identifiant, code: 'FAUX0000', password: 'peu-importe' })).status);
  }
  assert.ok(statuts.includes(429), `statuts : ${statuts.join(' ')}`);
  assert.strictEqual(statuts[statuts.length - 1], 429, `statuts : ${statuts.join(' ')}`);
}));

test('la limitation est commune : des échecs de connexion comptent pour /api/forgot', () => avecServeur(async (srv) => {
  for (let i = 0; i < 8; i++) await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: 'faux' });
  assert.strictEqual((await poster(srv, '/api/forgot', { identifiant: COMPTE.identifiant })).status, 429);
}));

// ---- claude-config#776 : un jeton ne survit ni à la réinitialisation ni à la déconnexion ---
test('un jeton émis avant /api/reset est refusé après', () => avecServeur(async (srv) => {
  const ancien = await connecter(srv);
  await poster(srv, '/api/forgot', { identifiant: COMPTE.identifiant });
  const r = await poster(srv, '/api/reset', { identifiant: COMPTE.identifiant, code: dernierCode(srv), password: 'nouveau-mot-de-passe' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await lire(srv, '/api/exercices', ancien)).status, 401);
  assert.strictEqual((await lire(srv, '/api/exercices', await connecter(srv, 'nouveau-mot-de-passe'))).status, 200);
}));

test('après /api/logout, le même jeton rejoué est refusé ; une autre session reste ouverte', () => avecServeur(async (srv) => {
  const a = await connecter(srv);
  await new Promise((ok) => setTimeout(ok, 1100)); // deux jetons distincts (iat à la seconde)
  const b = await connecter(srv);
  assert.notStrictEqual(a, b);
  assert.strictEqual((await poster(srv, '/api/logout', {}, a)).status, 200);
  assert.strictEqual((await lire(srv, '/api/exercices', a)).status, 401);
  assert.strictEqual((await lire(srv, '/api/exercices', b)).status, 200, 'la déconnexion d’un appareil ferme les autres');
}));

test('un jeton de la version précédente (sans génération) reste accepté : le déploiement ne déconnecte personne', () => avecServeur(async (srv) => {
  const secret = fs.readFileSync(path.join(srv.dossier, 'secret.txt'), 'utf-8').trim();
  const jeton = jwt.sign({ sub: COMPTE.identifiant }, secret, { expiresIn: '30d' });
  assert.strictEqual((await lire(srv, '/api/exercices', `ld_session=${jeton}`)).status, 200);
}));
