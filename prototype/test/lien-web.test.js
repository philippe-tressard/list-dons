'use strict';
/**
 * Site web d'un bénéficiaire : seuls http et https deviennent un lien. Le serveur refuse tout
 * autre schéma (lib/validation.js, par partage.lienWeb) ; l'écran ne rend un lien que pour une
 * adresse que lienWeb accepte, et affiche toute autre valeur déjà enregistrée en texte brut.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { lienWeb } = require('../public/partage');
const { demarrer, connecter, utilisateurDeTest } = require('./aide-serveur');

// Schémas exécutables ou opaques, en casse mêlée et précédés d'espaces ou de contrôles.
const REFUSES = ['javascript:alert(1)', 'JavaScript:alert(1)', '  javascript:alert(1)', '\tjavascript:alert(1)',
  'data:text/html,x', ' DATA:text/html,x', 'vbscript:msgbox(1)', '  VBScript:msgbox(1)', 'file:///etc/hosts', 'ftp://exemple.org', 'https://', 'http:exemple'];

test('lienWeb : http et https seulement ; une adresse sans schéma devient https', () => {
  for (const v of REFUSES) assert.strictEqual(lienWeb(v), null, JSON.stringify(v));
  assert.strictEqual(lienWeb('https://exemple.org'), 'https://exemple.org');
  assert.strictEqual(lienWeb(' http://exemple.org/a?b=1 '), 'http://exemple.org/a?b=1');
  assert.strictEqual(lienWeb('www.exemple.org'), 'https://www.exemple.org');
  for (const v of ['', '   ', null, undefined, 42]) assert.strictEqual(lienWeb(v), null);
});

const BENEF = { id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, adresse: '', telephone: '', siteWeb: '', email: '', notes: '', indicateurSuivi: 'neutre', archive: false };
let srv, cookie;
test.before(async () => {
  srv = await demarrer({ utilisateur: utilisateurDeTest(), exercices: [], beneficiaires: [BENEF], appreciations: [], dons: [], recurrents: [] });
  cookie = await connecter(srv);
});
test.after(() => srv?.arreter());
const ecrire = (methode, route, corps) => fetch(srv.url + '/api' + route, { method: methode, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(corps) });

test('le serveur refuse un site web hors http(s), à la création comme à l’édition', async () => {
  for (const siteWeb of REFUSES) {
    assert.strictEqual((await ecrire('POST', '/beneficiaires', { nom: 'Association Bêta', categorie: 'ir_general', siteWeb })).status, 400, `POST ${JSON.stringify(siteWeb)}`);
    assert.strictEqual((await ecrire('PATCH', '/beneficiaires/b1', { siteWeb })).status, 400, `PATCH ${JSON.stringify(siteWeb)}`);
  }
});

test('le serveur garde une adresse http(s), complète une adresse sans schéma, et admet le vide', async () => {
  const cas = [['https://exemple.org', 'https://exemple.org'], ['  www.exemple.org ', 'https://www.exemple.org'], ['', '']];
  for (const [envoye, garde] of cas) {
    const r = await ecrire('PATCH', '/beneficiaires/b1', { siteWeb: envoye });
    assert.strictEqual(r.status, 200, JSON.stringify(envoye));
    assert.strictEqual((await r.json()).siteWeb, garde);
  }
});

test('l’écran ne construit un lien de site web que par lienSite, qui passe par lienWeb', () => {
  const dossier = path.join(__dirname, '..', 'public');
  const sources = Object.fromEntries(fs.readdirSync(dossier).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(dossier, f), 'utf-8')]));
  assert.ok(Object.keys(sources).length >= 4, 'portée du contrôle vide');
  // Un href fait d'une valeur (href="${…}") n'existe qu'une fois : dans lienSite.
  const hrefs = Object.entries(sources).flatMap(([f, s]) => (s.match(/href="\$\{/g) || []).map(() => f));
  assert.deepStrictEqual(hrefs, ['gabarits.js']);
  const corps = /function lienSite\([^)]*\)\s*\{([\s\S]*?)\n\}/.exec(sources['gabarits.js'])?.[1] || '';
  assert.match(corps, /lienWeb\(/, 'lienSite passe par lienWeb');
  for (const [f, s] of Object.entries(sources)) assert.doesNotMatch(s, /siteWeb[^\n]*href=|href=[^\n]*siteWeb/, `${f} ne fait pas de lien de site web lui-même`);
});
