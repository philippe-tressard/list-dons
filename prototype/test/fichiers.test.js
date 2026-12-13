'use strict';
/**
 * Fichiers de données lisibles de leur seul propriétaire (secret de session, base) et cookie
 * de session : en HTTP sur le réseau local, il reste utilisable (pas de `Secure`, que le
 * navigateur refuserait de renvoyer). claude-config#778.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { demarrer } = require('./aide-serveur');

const COMPTE = { identifiant: 'demo@list-dons.fr', motDePasse: 'mot-de-passe-de-test' };
const vide = { exercices: [], beneficiaires: [], appreciations: [], dons: [], recurrents: [] };
const mode = (f) => fs.statSync(f).mode & 0o777;
const poster = (srv, route, corps) => fetch(srv.url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });

test('le secret de session et la base ne sont lisibles que de leur propriétaire', async () => {
  const srv = await demarrer({ ...vide, utilisateur: null });
  try {
    assert.strictEqual(mode(path.join(srv.dossier, 'secret.txt')).toString(8), '600');
    assert.strictEqual((await poster(srv, '/api/setup', { identifiant: COMPTE.identifiant, password: COMPTE.motDePasse })).status, 200);
    assert.strictEqual(mode(path.join(srv.dossier, 'db.json')).toString(8), '600', 'base réécrite');
  } finally { srv.arreter(); }
});

test('un secret existant en 644 est ramené à 600 au démarrage, et reste le même', async () => {
  const srv = await demarrer({ ...vide, utilisateur: null });
  const secret = path.join(srv.dossier, 'secret.txt');
  const avant = fs.readFileSync(secret, 'utf-8');
  srv.arreter({ garderDossier: true });
  fs.chmodSync(secret, 0o644);
  const srv2 = await demarrer(null, {}, srv.dossier);
  try {
    assert.strictEqual(mode(secret).toString(8), '600');
    assert.strictEqual(fs.readFileSync(secret, 'utf-8'), avant, 'secret régénéré : les sessions seraient perdues');
  } finally { srv2.arreter(); }
});

test('en HTTP, le cookie de session est HttpOnly et SameSite=Strict, sans Secure : la connexion marche sur le réseau local', async () => {
  const srv = await demarrer({ ...vide, utilisateur: { identifiant: COMPTE.identifiant, hash: bcrypt.hashSync(COMPTE.motDePasse, 4) } });
  try {
    const r = await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: COMPTE.motDePasse });
    assert.strictEqual(r.status, 200);
    const c = r.headers.get('set-cookie');
    assert.match(c, /HttpOnly/i); assert.match(c, /SameSite=Strict/i);
    assert.doesNotMatch(c, /;\s*Secure/i);
    assert.strictEqual((await fetch(srv.url + '/api/exercices', { headers: { cookie: c.split(';')[0] } })).status, 200);
  } finally { srv.arreter(); }
});
