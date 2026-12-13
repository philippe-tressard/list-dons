'use strict';
/**
 * Une erreur ne dit rien de l'installation : ni pile, ni chemin du serveur, ni module.
 * Une entrée mal typée rend 400, pas 500 (gestionnaire d'erreurs final de server.js,
 * typage des entrées dans lib/auth.js).
 */
const test = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');
const { demarrer } = require('./aide-serveur');

const COMPTE = { identifiant: 'demo@list-dons.fr', motDePasse: 'mot-de-passe-de-test' };
const vide = { exercices: [], beneficiaires: [], appreciations: [], dons: [], recurrents: [] };
let srv, srvSansCompte;
test.before(async () => {
  srv = await demarrer({ ...vide, utilisateur: { identifiant: COMPTE.identifiant, hash: bcrypt.hashSync(COMPTE.motDePasse, 4) } });
  srvSansCompte = await demarrer({ ...vide, utilisateur: null });
});
test.after(() => { srv?.arreter(); srvSansCompte?.arreter(); });

const envoyer = (s, route, corps) => fetch(s.url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: corps });

// Rien de l'installation dans le corps : pile (« at … (fichier:ligne) »), chemin, module.
function sansDetail(corps) {
  assert.ok(!/\bat .+[:(]\d+/.test(corps), `pile dans la réponse : ${corps}`);
  assert.ok(!corps.includes('node_modules'), `module dans la réponse : ${corps}`);
  assert.ok(!corps.includes(__dirname.split('/test')[0]), `chemin du serveur dans la réponse : ${corps}`);
  assert.ok(!/<pre>|<!DOCTYPE/i.test(corps), `page d’erreur HTML : ${corps}`);
}

test('un JSON tronqué rend 400 en JSON, sans pile ni chemin', async () => {
  const r = await envoyer(srv, '/api/login', '{"identifiant": "x", "pass');
  assert.strictEqual(r.status, 400);
  const corps = await r.text();
  sansDetail(corps);
  assert.ok(JSON.parse(corps).error, corps);
});

for (const [nom, s, route, corps] of [
  ['/api/login', () => srv, '/api/login', { identifiant: COMPTE.identifiant, password: 123 }],
  ['/api/login (identifiant objet)', () => srv, '/api/login', { identifiant: { a: 1 }, password: 'x' }],
  ['/api/reset', () => srv, '/api/reset', { identifiant: COMPTE.identifiant, code: ['A'], password: 'nouveau-mot-de-passe' }],
  ['/api/forgot', () => srv, '/api/forgot', { identifiant: 42 }],
  ['/api/setup', () => srvSansCompte, '/api/setup', { identifiant: 'demo@list-dons.fr', password: 1234567 }],
]) {
  test(`${nom} : une valeur non textuelle rend 400, sans pile`, async () => {
    const r = await envoyer(s(), route, JSON.stringify(corps));
    assert.strictEqual(r.status, 400, await r.clone().text());
    sansDetail(await r.text());
  });
}

test('le compte n’a pas été créé par un mot de passe non textuel', async () => {
  const st = await (await fetch(srvSansCompte.url + '/api/session')).json();
  assert.strictEqual(st.hasAccount, false);
});

test('la connexion marche toujours avec des valeurs textuelles', async () => {
  const r = await envoyer(srv, '/api/login', JSON.stringify({ identifiant: COMPTE.identifiant, password: COMPTE.motDePasse }));
  assert.strictEqual(r.status, 200);
});
