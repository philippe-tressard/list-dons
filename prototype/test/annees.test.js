'use strict';
/**
 * Année d'exercice : une valeur qui n'est pas une année se refuse (400), une année sans barème
 * sourcé ne s'estime pas (422) et ne se crée pas — jamais calculée avec un autre millésime
 * (ticket #31, CLAUDE.md : aucun chiffre fiscal non sourcé).
 */
const test = require('node:test');
const assert = require('node:assert');
const { demarrer, connecter, poster, utilisateurDeTest } = require('./aide-serveur');

let srv, cookie;
test.before(async () => {
  srv = await demarrer({
    utilisateur: utilisateurDeTest(),
    exercices: [{ annee: 2024, revenuImposable: null, statut: 'en_cours' }],
    beneficiaires: [{ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_coluche', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false }],
    appreciations: [],
    dons: [{ id: 'd1', annee: 2024, beneficiaireId: 'b1', date: '2024-05-02', montant: 150000, moyen: 'CB', numeroRecu: '', note: '', recurrentId: null, justificatifs: [] }],
    recurrents: [],
  });
  cookie = await connecter(srv);
});
test.after(() => srv?.arreter());
const lire = (route) => fetch(srv.url + route, { headers: { cookie } });

for (const route of ['/api/estimation?annee=abc', '/api/estimation', '/api/baremes/abc', '/api/baremes/20x4', '/api/rappel-n1?annee=abc', '/api/dons?annee=abc', '/api/exercices/abc/pdf']) {
  test(`${route} : une année qui n’en est pas une rend 400`, async () => {
    assert.strictEqual((await lire(route)).status, 400);
  });
}

for (const route of ['/api/estimation?annee=2015', '/api/baremes/2015', '/api/exercices/2015/pdf']) {
  test(`${route} : sans barème sourcé, 422 — jamais le barème d’une autre année`, async () => {
    const r = await lire(route);
    assert.strictEqual(r.status, 422);
    assert.match((await r.json()).error, /2015/);
  });
}

test('un exercice antérieur au premier barème sourcé ne se crée pas', async () => {
  assert.strictEqual((await poster(srv, '/api/exercices', { annee: 2015 }, cookie)).status, 400);
});

test('2024 s’estime avec son propre barème : « Coluche » plafonné à 1 000 €', async () => {
  const b = await (await lire('/api/baremes/2024')).json();
  assert.strictEqual(b.source, 2024);
  const e = await (await lire('/api/estimation?annee=2024')).json();
  assert.strictEqual(e.reductionTotale, 108000); // 75 % × 1 000 € + 66 % × 500 €
});

test('les années à barème restent servies : 2025, 2026, 2027 (hérite de 2026)', async () => {
  for (const [an, source] of [[2025, 2025], [2026, 2026], [2027, 2026]]) {
    assert.strictEqual((await (await lire('/api/baremes/' + an)).json()).source, source);
  }
  assert.strictEqual((await lire('/api/exercices/2024/pdf')).status, 200);
});
