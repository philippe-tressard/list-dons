'use strict';
/**
 * Transport (ticket #48, claude-config#778) : List-dons est servi en HTTPS par un Caddy
 * `tls internal` posé devant lui, ET toujours en HTTP sur le port LAN tant que l'autorité de
 * Caddy n'est pas installée sur les appareils du foyer.
 *
 * - Seul le proxy désigné (LISTDONS_PROXY) est cru sur X-Forwarded-For / -Proto : un client
 *   direct qui les forge ne change ni l'IP vue par la limitation de débit, ni le schéma.
 * - Sur le chemin HTTPS, le cookie de session est `Secure` et porte un autre nom
 *   (`__Host-ld_session`) : un passage par HTTPS n'empêche pas la connexion en HTTP.
 * - HSTS n'est envoyé qu'en HTTPS, et seulement si LISTDONS_HSTS=1.
 */
const test = require('node:test');
const assert = require('node:assert');
const { demarrer, foyerDeTest, COMPTE } = require('./aide-serveur');
const { confianceProxy, normaliser } = require('../lib/transport');

const VIA_PROXY = { LISTDONS_PROXY: '127.0.0.1' };
const connexion = (srv, entetes = {}, motDePasse = COMPTE.motDePasse) => fetch(srv.url + '/api/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...entetes },
  body: JSON.stringify({ identifiant: COMPTE.identifiant, password: motDePasse }),
});
const cookieDe = (r) => r.headers.getSetCookie().find((c) => /ld_session=/.test(c)) || '';

async function avecServeur(env, fn) {
  const srv = await demarrer(foyerDeTest(), {}, null, { env });
  try { await fn(srv); } finally { srv.arreter(); }
}

test('client direct : un X-Forwarded-Proto forgé ne rend ni Secure ni HSTS', () => avecServeur({ LISTDONS_HSTS: '1' }, async (srv) => {
  const r = await connexion(srv, { 'X-Forwarded-Proto': 'https' });
  assert.strictEqual(r.status, 200);
  const c = cookieDe(r);
  assert.match(c, /^ld_session=/);
  assert.doesNotMatch(c, /;\s*Secure/i);
  assert.strictEqual(r.headers.get('strict-transport-security'), null);
}));

test('client direct : un X-Forwarded-For forgé ne contourne pas la limitation de débit', () => avecServeur({}, async (srv) => {
  const statuts = [];
  for (let i = 0; i < 10; i++) statuts.push((await connexion(srv, { 'X-Forwarded-For': `203.0.113.${i}` }, 'faux')).status);
  assert.ok(statuts.includes(429), `jamais limité malgré l'en-tête forgé : ${statuts}`);
}));

test('via le proxy en HTTPS : cookie __Host- Secure, et la session tient', () => avecServeur(VIA_PROXY, async (srv) => {
  const r = await connexion(srv, { 'X-Forwarded-Proto': 'https' });
  const c = cookieDe(r);
  assert.match(c, /^__Host-ld_session=/);
  assert.match(c, /;\s*Secure/i);
  assert.match(c, /;\s*HttpOnly/i);
  assert.match(c, /;\s*Path=\//i);
  const jeton = c.split(';')[0];
  const s = await (await fetch(srv.url + '/api/session', { headers: { cookie: jeton, 'X-Forwarded-Proto': 'https' } })).json();
  assert.strictEqual(s.authenticated, true);
  // Le même jeton présenté en HTTP n'est pas lu : un navigateur ne l'enverrait pas.
  const h = await (await fetch(srv.url + '/api/session', { headers: { cookie: jeton } })).json();
  assert.strictEqual(h.authenticated, false);
}));

test('un passage par HTTPS n’empêche pas la connexion en HTTP (noms de cookie distincts)', () => avecServeur(VIA_PROXY, async (srv) => {
  const https = cookieDe(await connexion(srv, { 'X-Forwarded-Proto': 'https' })).split(';')[0];
  const r = await connexion(srv, { cookie: https });
  const c = cookieDe(r);
  assert.match(c, /^ld_session=/);
  assert.doesNotMatch(c, /;\s*Secure/i);
  const s = await (await fetch(srv.url + '/api/session', { headers: { cookie: c.split(';')[0] } })).json();
  assert.strictEqual(s.authenticated, true);
}));

test('via le proxy : la déconnexion HTTPS révoque et efface le cookie __Host-', () => avecServeur(VIA_PROXY, async (srv) => {
  const jeton = cookieDe(await connexion(srv, { 'X-Forwarded-Proto': 'https' })).split(';')[0];
  const entetes = { cookie: jeton, 'X-Forwarded-Proto': 'https' };
  const r = await fetch(srv.url + '/api/logout', { method: 'POST', headers: entetes });
  assert.match(cookieDe(r), /^__Host-ld_session=;/);
  assert.match(cookieDe(r), /;\s*Secure/i);
  const s = await (await fetch(srv.url + '/api/session', { headers: entetes })).json();
  assert.strictEqual(s.authenticated, false);
}));

test('via le proxy : l’IP limitée est celle du client, pas celle du proxy', () => avecServeur(VIA_PROXY, async (srv) => {
  for (let i = 0; i < 8; i++) await connexion(srv, { 'X-Forwarded-For': '203.0.113.1' }, 'faux');
  assert.strictEqual((await connexion(srv, { 'X-Forwarded-For': '203.0.113.1' }, 'faux')).status, 429);
  // Un autre appareil du foyer, derrière le même proxy, n'est pas bloqué par le premier.
  assert.strictEqual((await connexion(srv, { 'X-Forwarded-For': '203.0.113.2' })).status, 200);
}));

test('HSTS : en HTTPS seulement, et seulement si LISTDONS_HSTS=1', async () => {
  await avecServeur({ ...VIA_PROXY, LISTDONS_HSTS: '1' }, async (srv) => {
    const https = await fetch(srv.url + '/api/session', { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.match(https.headers.get('strict-transport-security') || '', /^max-age=\d+$/);
    const http = await fetch(srv.url + '/api/session');
    assert.strictEqual(http.headers.get('strict-transport-security'), null);
  });
  await avecServeur(VIA_PROXY, async (srv) => {
    const https = await fetch(srv.url + '/api/session', { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.strictEqual(https.headers.get('strict-transport-security'), null);
  });
});

test('confianceProxy : seule l’adresse résolue du proxy est crue, jamais sans proxy désigné', async () => {
  const sans = confianceProxy('');
  assert.strictEqual(sans.confiance('127.0.0.1'), false);
  const resolutions = [['198.51.100.3'], ['198.51.100.4']];
  const p = confianceProxy('caddy', { resoudre: async () => resolutions.shift(), intervalleMs: 0 });
  await p.actualiser();
  assert.strictEqual(p.confiance('198.51.100.3'), true);
  assert.strictEqual(p.confiance('::ffff:198.51.100.3'), true);
  assert.strictEqual(p.confiance('198.51.100.1'), false, 'la passerelle du réseau (client direct) est crue');
  await p.actualiser();
  assert.strictEqual(p.confiance('198.51.100.3'), false, 'une ancienne adresse du proxy reste crue');
  assert.strictEqual(p.confiance('198.51.100.4'), true);
  const panne = confianceProxy('caddy', { resoudre: async () => { throw new Error('ENOTFOUND'); }, intervalleMs: 0 });
  await panne.actualiser();
  assert.strictEqual(panne.confiance('198.51.100.3'), false);
  assert.strictEqual(normaliser('::ffff:203.0.113.1'), '203.0.113.1');
});
