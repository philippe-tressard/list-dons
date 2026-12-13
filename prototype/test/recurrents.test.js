'use strict';
/**
 * Dons récurrents : les échéances sont des dates CIVILES, identiques quel que soit le fuseau du
 * serveur (la production tourne sous TZ=Europe/Paris), le jour est borné au dernier du mois,
 * et chaque don porte l'année de sa date (ticket #30, standards/06 §7).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { demarrer, connecter, poster, utilisateurDeTest } = require('./aide-serveur');

const base = () => ({
  utilisateur: utilisateurDeTest(),
  exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }],
  beneficiaires: [{ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false }],
  appreciations: [],
  dons: [],
  recurrents: [],
});

// Exercice 2025 entièrement passé : toutes ses échéances sont générées.
const CAS = [
  { cas: 'mensuel dès le 1er janvier', frequence: 'mensuel', dateDebut: '2025-01-01',
    attendu: ['01-01', '02-01', '03-01', '04-01', '05-01', '06-01', '07-01', '08-01', '09-01', '10-01', '11-01', '12-01'] },
  { cas: 'mensuel dès le 31 janvier (jour borné au dernier du mois)', frequence: 'mensuel', dateDebut: '2025-01-31',
    attendu: ['01-31', '02-28', '03-31', '04-30', '05-31', '06-30', '07-31', '08-31', '09-30', '10-31', '11-30', '12-31'] },
  { cas: 'trimestriel commencé l’année précédente, le 30', frequence: 'trimestriel', dateDebut: '2024-11-30',
    attendu: ['02-28', '05-30', '08-30', '11-30'] },
];

for (const TZ of ['Europe/Paris', 'UTC']) {
  test(`TZ=${TZ} : échéances civiles, jour borné, année du don = année de sa date`, async (t) => {
    const srv = await demarrer(base(), {}, undefined, { env: { TZ } });
    t.after(() => srv.arreter());
    const cookie = await connecter(srv);
    for (const c of CAS) {
      const r = await poster(srv, '/api/recurrents', { beneficiaireId: 'b1', montant: '10', frequence: c.frequence, dateDebut: c.dateDebut, annee: 2025 }, cookie);
      assert.strictEqual(r.status, 200, srv.journal());
      const { recurrentId } = await r.json();
      const dons = await (await fetch(srv.url + '/api/dons?annee=2025', { headers: { cookie } })).json();
      const dates = dons.filter((d) => d.recurrentId === recurrentId).map((d) => d.date).sort();
      assert.deepStrictEqual(dates, c.attendu.map((md) => '2025-' + md), c.cas);
    }
    const tous = await (await fetch(srv.url + '/api/dons', { headers: { cookie } })).json();
    for (const d of tous) assert.strictEqual(d.annee, Number(d.date.slice(0, 4)), `don ${d.id} du ${d.date} rangé en ${d.annee}`);
  });
}

test('une date qui n’existe pas au calendrier se refuse (400)', async (t) => {
  const srv = await demarrer(base());
  t.after(() => srv.arreter());
  const cookie = await connecter(srv);
  for (const date of ['2025-02-30', '2025-13-01', '2025-04-31']) {
    const r = await poster(srv, '/api/dons', { beneficiaireId: 'b1', date, montant: '10' }, cookie);
    assert.strictEqual(r.status, 400, date);
  }
});

test('aucune « date du jour » prise en UTC hors de lib/dates.js', () => {
  const racine = path.join(__dirname, '..');
  const fichiers = ['server.js', ...fs.readdirSync(path.join(racine, 'lib')).map((f) => path.join('lib', f))]
    .filter((f) => f.endsWith('.js') && f !== path.join('lib', 'dates.js'));
  assert.ok(fichiers.length > 3, 'portée du contrôle vide');
  for (const f of fichiers) {
    const source = fs.readFileSync(path.join(racine, f), 'utf-8');
    assert.doesNotMatch(source, /toISOString\(\)\s*\.slice\(\s*0\s*,\s*10\s*\)/, `${f} : date du jour en UTC`);
    assert.doesNotMatch(source, /T00:00:00/, `${f} : date civile convertie en instant`);
  }
});
