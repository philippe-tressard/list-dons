'use strict';
/**
 * Routes sans écran retirées (ticket #36, décision de Philippe du 13/12/2026) : le journal
 * d'appréciations (EF-015) et l'arrêt d'un don récurrent (EF-024) n'avaient ni écran ni test.
 * Avec elles partent les données qu'elles seules lisaient : les collections `appreciations` et
 * `recurrents`, et le `statut` d'exercice (écrit, jamais lu ; un PATCH l'acceptait sans contrôle).
 * Une route inconnue sous /api répond 404 en JSON, au lieu de la page de l'application.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { demarrer, connecter, poster } = require('./aide-serveur');
const { utilisateurDeTest } = require('./aide-serveur');

const BENEF = { id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false };
let srv, cookie;
test.before(async () => {
  // Base « d'avant » : les clés retirées y restent, sans effet.
  srv = await demarrer({ utilisateur: utilisateurDeTest(), exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }], beneficiaires: [BENEF], appreciations: [], dons: [], recurrents: [] });
  cookie = await connecter(srv);
});
test.after(() => srv?.arreter());
const appel = (methode, route, corps) => fetch(srv.url + route, { method: methode, headers: { cookie, 'content-type': 'application/json' }, body: corps && JSON.stringify(corps) });
const base = () => JSON.parse(fs.readFileSync(path.join(srv.dossier, 'db.json'), 'utf-8'));

test('les trois routes sans écran répondent 404, en JSON', async () => {
  for (const [m, r] of [['GET', '/api/beneficiaires/b1/appreciations'], ['POST', '/api/beneficiaires/b1/appreciations'], ['POST', '/api/recurrents/r1/arreter'], ['GET', '/api/inexistante']]) {
    const rep = await appel(m, r, m === 'POST' ? {} : undefined);
    assert.strictEqual(rep.status, 404, `${m} ${r}`);
    assert.match(rep.headers.get('content-type') || '', /json/, `${m} ${r} : JSON, pas la page`);
  }
});

test('un don récurrent génère ses échéances sans écrire de collection `recurrents`', async () => {
  const r = await poster(srv, '/api/recurrents', { beneficiaireId: 'b1', montant: '10', frequence: 'annuel', dateDebut: '2025-01-15', moyen: 'Prélèvement', note: '', annee: 2025 }, cookie);
  assert.strictEqual(r.status, 200);
  const { recurrentId, versementsGeneres } = await r.json();
  assert.ok(recurrentId && versementsGeneres === 1);
  const db = base();
  assert.deepStrictEqual(db.recurrents, [], 'rien d’écrit dans la collection retirée');
  assert.strictEqual(db.dons.filter((d) => d.recurrentId === recurrentId).length, 1, 'les échéances gardent leur lien de groupe');
});

test('un exercice ne porte plus de `statut`, et un PATCH ne l’écrit plus', async () => {
  assert.strictEqual((await appel('POST', '/api/exercices', { annee: 2024 })).status, 200);
  assert.strictEqual((await appel('PATCH', '/api/exercices/2025', { statut: { quelconque: true } })).status, 200);
  const ex = base().exercices;
  assert.ok(!('statut' in ex.find((e) => e.annee === 2024)), 'exercice créé sans statut');
  assert.strictEqual(ex.find((e) => e.annee === 2025).statut, 'en_cours', 'valeur ancienne laissée telle quelle, jamais réécrite');
});

test('une base neuve n’a plus les collections retirées', () => {
  // La base vide elle-même, pas le texte de store.js : le `statut` d'exercice est jugé au test précédent.
  const vide = Object.keys(require('../lib/store').BASE_VIDE);
  assert.ok(vide.includes('beneficiaires'), 'portée du contrôle');
  assert.deepStrictEqual(vide.filter((k) => ['appreciations', 'recurrents'].includes(k)), []);
});
