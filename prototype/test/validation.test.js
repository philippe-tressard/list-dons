'use strict';
/**
 * Validation des écritures (ticket #34) : un montant se lit strictement, en entiers, jamais par
 * un flottant ; une écriture invalide rend 400 et ne laisse aucune trace, même partielle ; ce que
 * l'écran envoie aujourd'hui passe toujours.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { montantCents } = require('../lib/validation');
const { demarrer, connecter, poster, utilisateurDeTest } = require('./aide-serveur');

test('montant : lecture stricte en centimes', () => {
  const cas = [['10', 1000], ['10,5', 1050], ['10.05', 1005], ['0', 0], [' 42 ', 4200], [12.5, 1250], [50, 5000], ['999999999,99', 99999999999],
    ['1 000,50', null], ['12abc', null], ['1e3', null], ['12345678901234567890', null], ['-5', null], ['', null], ['10,555', null], [1e21, null], [null, null], [[10], null]];
  for (const [entree, attendu] of cas) assert.strictEqual(montantCents(entree), attendu, JSON.stringify(entree));
});

test('aucun parseFloat dans le code servi', () => {
  const racine = path.join(__dirname, '..');
  const fichiers = ['server.js', ...['lib', 'public'].flatMap((d) => fs.readdirSync(path.join(racine, d)).filter((f) => f.endsWith('.js')).map((f) => path.join(d, f)))];
  assert.ok(fichiers.length > 8, 'portée du contrôle vide');
  for (const f of fichiers) assert.doesNotMatch(fs.readFileSync(path.join(racine, f), 'utf-8'), /parseFloat/, f);
});

const BENEF = { id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, adresse: '', telephone: '', siteWeb: '', email: '', notes: '', indicateurSuivi: 'neutre', archive: false };
const DON = { id: 'd1', annee: 2025, beneficiaireId: 'b1', date: '2025-03-01', montant: 5000, moyen: 'CB', numeroRecu: '', note: '', recurrentId: null, justificatifs: [] };
let srv, cookie;
test.before(async () => {
  srv = await demarrer({ utilisateur: utilisateurDeTest(), exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }], beneficiaires: [BENEF], appreciations: [], dons: [DON], recurrents: [] });
  cookie = await connecter(srv);
});
test.after(() => srv?.arreter());
const ecrire = (methode, route, corps) => fetch(srv.url + '/api' + route, { method: methode, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(corps) });
const lire = async (route) => (await fetch(srv.url + '/api' + route, { headers: { cookie } })).json();
const long = (n) => 'x'.repeat(n);
const BLANC = ' '.repeat(3); // nom fait d'espaces seulement
const entoure = (s) => ` ${s} `; // nom à rogner

const REFUS = [
  ['POST', '/dons', { beneficiaireId: 'b1', date: '2025-04-01', montant: '12abc' }],
  ['POST', '/dons', { beneficiaireId: 'b1', date: '2025-04-01', montant: '10', moyen: 'Bitcoin' }],
  ['POST', '/dons', { beneficiaireId: 'b1', date: '2025-04-01', montant: '10', note: long(5001) }],
  ['POST', '/dons', { beneficiaireId: 'b1', date: '2025-04-01', montant: '10', numeroRecu: 42 }],
  ['PATCH', '/dons/d1', { montant: '99', date: '2025-02-30' }],
  ['PATCH', '/dons/d1', { montant: '99', moyen: 'Bitcoin' }],
  ['PATCH', '/beneficiaires/b1', { nom: 'Association Bêta', indicateurSuivi: 'adore' }],
  ['PATCH', '/beneficiaires/b1', { nom: 'Association Bêta', archive: 'oui' }],
  ['PATCH', '/beneficiaires/b1', { nom: 123 }],
  ['PATCH', '/beneficiaires/b1', { nom: BLANC }],
  ['PATCH', '/beneficiaires/b1', { nom: 'Association Bêta', telephone: long(1000) }],
  ['POST', '/beneficiaires', { nom: 'Association Bêta', categorie: 'ir_general', habiliteRecu: 'false' }],
  ['PATCH', '/exercices/2025', { revenuImposable: '1e9' }],
  ['POST', '/recurrents', { beneficiaireId: 'b1', montant: '10', frequence: 'mensuel', dateDebut: '2025-01-01', annee: 2025, moyen: 'Bitcoin' }],
];
for (const [methode, route, corps] of REFUS) {
  test(`${methode} ${route} ${JSON.stringify(corps).slice(0, 70)} → 400`, async () => {
    assert.strictEqual((await ecrire(methode, route, corps)).status, 400);
  });
}

test('après les refus, rien n’a bougé — même pas à moitié', async () => {
  // Une écriture valide ultérieure enregistrerait une modification partielle restée en mémoire.
  assert.strictEqual((await poster(srv, '/api/exercices', { annee: 2026 }, cookie)).status, 200);
  const [don] = await lire('/dons');
  assert.deepStrictEqual({ montant: don.montant, date: don.date, moyen: don.moyen }, { montant: 5000, date: '2025-03-01', moyen: 'CB' });
  const [b] = await lire('/beneficiaires?all=1');
  assert.deepStrictEqual({ nom: b.nom, indicateurSuivi: b.indicateurSuivi, archive: b.archive, telephone: b.telephone }, { nom: 'Association Alpha', indicateurSuivi: 'neutre', archive: false, telephone: '' });
  assert.strictEqual((await lire('/dons')).length, 1);
  assert.strictEqual((await lire('/beneficiaires?all=1')).length, 1);
  assert.strictEqual((await lire('/exercices')).find((e) => e.annee === 2025).revenuImposable, null);
});

test('ce que l’écran envoie passe toujours', async () => {
  // Formulaires de l'écran (app.js, onglet-beneficiaires.js) : don (création et édition), bénéficiaire (création rapide, complète, édition), revenu.
  const commun = { beneficiaireId: 'b1', date: '2025-05-02', montant: '25.50', moyen: 'Virement', numeroRecu: 'R-1', note: 'Raison' };
  assert.strictEqual((await ecrire('POST', '/dons', commun)).status, 200);
  assert.strictEqual((await ecrire('PATCH', '/dons/d1', { ...commun, montant: '50.00' })).status, 200);
  assert.strictEqual((await lire('/dons')).find((d) => d.id === 'd1').montant, 5000);
  assert.strictEqual((await ecrire('POST', '/beneficiaires', { nom: 'Association Bêta', categorie: 'ir_general', identifiant: '' })).status, 200);
  const complet = { nom: entoure('Parti Gamma'), categorie: 'ir_general', identifiant: '123456789', habiliteRecu: false, adresse: '1 rue de l’Exemple', telephone: '01 23 45 67 89', siteWeb: 'https://exemple.org', email: 'demo@list-dons.fr', notes: 'Notes', indicateurSuivi: 'confiance' };
  const r = await ecrire('POST', '/beneficiaires', complet);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).nom, 'Parti Gamma', 'nom rogné');
  assert.strictEqual((await ecrire('PATCH', '/beneficiaires/b1', { ...complet, nom: 'Association Alpha', archive: true })).status, 200);
  assert.strictEqual((await ecrire('PATCH', '/exercices/2025', { revenuImposable: '45123.45' })).status, 200);
  assert.strictEqual((await ecrire('PATCH', '/exercices/2025', { revenuImposable: '' })).status, 200);
  const rec = { beneficiaireId: 'b1', montant: '10', frequence: 'annuel', dateDebut: '2025-01-01', moyen: 'Prélèvement', note: '', annee: 2025 };
  assert.strictEqual((await ecrire('POST', '/recurrents', rec)).status, 200);
});
