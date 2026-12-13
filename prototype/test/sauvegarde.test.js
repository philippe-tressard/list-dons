'use strict';
/**
 * État de la sauvegarde montré dans l'application (ticket #43). Du 05/11 au 13/12/2026 la
 * sauvegarde nocturne a échoué 39 nuits sans que rien le dise (ticket #28) : la fraîcheur
 * de la dernière archive se lit désormais à l'écran, par qui saisit ses dons.
 *
 * `lib/sauvegarde.js` est une SECONDE écriture de la règle de `deploy/backup-listdons.sh`
 * (motif des archives, seuil). Elle est tenue ici contre le script lui-même, pas contre
 * une copie de ses constantes : mêmes dossiers, les deux verdicts côte à côte.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const sauvegarde = require('../lib/sauvegarde');
const { messageSauvegarde } = require('../public/sauvegarde.js');
const { demarrer, connecter, utilisateurDeTest } = require('./aide-serveur');

const SCRIPT = path.join(__dirname, '..', '..', 'deploy', 'backup-listdons.sh');
const H = 3600;
const T0 = 1800000000; // un « maintenant » fixe pour la décision pure
const archive = (nom, age, fichier = true) => ({ nom, fichier, modifieLe: T0 - age });
const statut = (entrees) => sauvegarde.juger(entrees, T0).statut;

// ── 1. La décision, sans disque ──────────────────────────────────────────────
test('une archive de 2 h est à jour, et sa date est rendue', () => {
  const e = sauvegarde.juger([archive('listdons-20261213-041500.tar.gz', 2 * H)], T0);
  assert.deepStrictEqual(e, { statut: 'a_jour', faiteLe: T0 - 2 * H, age: 2 * H, seuilHeures: sauvegarde.MAX_HEURES });
});

test('le seuil est strict : 26 h tout juste passe, une seconde de plus non', () => {
  assert.strictEqual(statut([archive('listdons-a.tar.gz', sauvegarde.MAX_HEURES * H)]), 'a_jour');
  assert.strictEqual(statut([archive('listdons-a.tar.gz', sauvegarde.MAX_HEURES * H + 1)]), 'perimee');
});

test('c’est la plus récente qui est jugée, quel que soit l’ordre de lecture', () => {
  const vieille = archive('listdons-20261105-235758.tar.gz', 38 * 24 * H);
  const neuve = archive('listdons-20261213-152321.tar.gz', 1 * H);
  assert.strictEqual(statut([vieille, neuve]), 'a_jour');
  assert.strictEqual(statut([neuve, vieille]), 'a_jour');
  assert.strictEqual(statut([vieille]), 'perimee');
});

test('ce qui n’est pas une archive ne compte pas : écartée, journal, sous-dossier, autre nom', () => {
  assert.strictEqual(statut([]), 'aucune');
  assert.strictEqual(statut([
    archive('listdons-20261213-041500.tar.gz.invalide', 1 * H), // écartée par la sauvegarde
    archive('backup.log', 1 * H),
    archive('listdons-copie.tar.gz', 1 * H, false),              // un dossier qui porte le motif
    archive('autre-20261213.tar.gz', 1 * H),
    archive('xlistdons-20261213.tar.gz', 1 * H),
  ]), 'aucune');
});

test('une archive datée du futur n’a pas d’âge : inconnu, jamais « à jour »', () => {
  const e = sauvegarde.juger([archive('listdons-a.tar.gz', -5)], T0);
  assert.strictEqual(e.statut, 'inconnue');
  assert.strictEqual(e.raison, 'horloge');
});

test('sans dossier déclaré, ou avec un dossier illisible : inconnu', () => {
  assert.deepStrictEqual(sauvegarde.etat(undefined, T0), { statut: 'inconnue', raison: 'non_declare' });
  assert.deepStrictEqual(sauvegarde.etat(path.join(os.tmpdir(), 'listdons-dossier-absent'), T0), { statut: 'inconnue', raison: 'illisible' });
});

// ── 2. Tenue contre le script de sauvegarde ──────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-sauvegarde-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dossier = () => { const d = path.join(tmp, 'cas-' + (++n)); fs.mkdirSync(d); return d; };
// Une vraie archive, relisible par tar et contenant db.json : le script la relit.
function poserArchive(dans, nom, ageHeures) {
  const source = path.join(tmp, 'source');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'db.json'), '{}');
  const r = spawnSync('tar', ['-czf', path.join(dans, nom), '-C', source, '.']);
  assert.strictEqual(r.status, 0, 'tar indisponible : ' + r.stderr);
  vieillir(path.join(dans, nom), ageHeures);
}
function vieillir(fichier, ageHeures) { const t = Date.now() / 1000 - ageHeures * H; fs.utimesSync(fichier, t, t); }
// Verdict du script : 0 OK · 1 KO · 2 INCONNU. Tout autre code est une panne du test.
function verdictScript(dir) {
  const r = spawnSync('bash', [SCRIPT, '--verifier'], { env: { ...process.env, LISTDONS_BACKUP_DIR: dir }, encoding: 'utf-8' });
  assert.ok([0, 1, 2].includes(r.status), `le script n’a pas rendu de verdict (code ${r.status}) : ${r.stdout}${r.stderr}`);
  return r.status;
}
const STATUTS_PAR_CODE = { 0: ['a_jour'], 1: ['perimee', 'aucune'], 2: ['inconnue'] };
function memeVerdict(dir, attendu) {
  const code = verdictScript(dir);
  const s = sauvegarde.etat(dir).statut;
  assert.strictEqual(s, attendu);
  assert.ok(STATUTS_PAR_CODE[code].includes(s), `le script rend ${code}, l’application « ${s} »`);
}

test('le seuil et le motif sont ceux du script de sauvegarde', () => {
  const texte = fs.readFileSync(SCRIPT, 'utf-8');
  const seuil = /^MAX_HEURES=(\d+)$/m.exec(texte);
  const motif = /^MOTIF="([^"]+)"$/m.exec(texte);
  assert.ok(seuil && motif, 'INCONNU : MAX_HEURES ou MOTIF introuvable dans deploy/backup-listdons.sh');
  assert.strictEqual(sauvegarde.MAX_HEURES, Number(seuil[1]));
  assert.strictEqual(sauvegarde.MOTIF, motif[1]);
});

test('même verdict que le script, de part et d’autre de son seuil', () => {
  const frais = dossier(); poserArchive(frais, 'listdons-20261213-041500.tar.gz', sauvegarde.MAX_HEURES - 1);
  memeVerdict(frais, 'a_jour');
  const perime = dossier(); poserArchive(perime, 'listdons-20261105-235758.tar.gz', sauvegarde.MAX_HEURES + 1);
  memeVerdict(perime, 'perimee');
});

test('même verdict que le script sur ce qui ne compte pas', () => {
  memeVerdict(dossier(), 'aucune');
  const ecartee = dossier(); poserArchive(ecartee, 'listdons-20261213-041500.tar.gz.invalide', 1);
  memeVerdict(ecartee, 'aucune');
  // Les copies de précaution rangées dans un sous-dossier ne sont pas la sauvegarde.
  const rangees = dossier(); fs.mkdirSync(path.join(rangees, 'avant-panne'));
  poserArchive(path.join(rangees, 'avant-panne'), 'listdons-20261105-235758.tar.gz', 1);
  fs.writeFileSync(path.join(rangees, 'backup.log'), 'backup OK\n');
  memeVerdict(rangees, 'aucune');
  memeVerdict(path.join(tmp, 'absent'), 'inconnue');
});

test('écart déclaré : l’application ne relit pas l’archive, le script si', () => {
  // Une archive tronquée reste « à jour » à l'écran. La sauvegarde l'écarte dès sa création
  // (`.invalide`, hors motif) : elle n'entre dans le dossier que par une autre main.
  const d = dossier();
  fs.writeFileSync(path.join(d, 'listdons-20261213-041500.tar.gz'), 'tronquée');
  assert.strictEqual(verdictScript(d), 1);
  assert.strictEqual(sauvegarde.etat(d).statut, 'a_jour');
});

// ── 3. La route ──────────────────────────────────────────────────────────────
const base = () => ({ utilisateur: utilisateurDeTest(), exercices: [], beneficiaires: [], appreciations: [], dons: [], recurrents: [] });
const lire = async (srv, cookie) => (await fetch(srv.url + '/api/sauvegarde', { headers: cookie ? { Cookie: cookie } : {} }));

test('la route dit l’état du dossier monté, à chaque lecture, et seulement à qui est connecté', async () => {
  const d = dossier();
  poserArchive(d, 'listdons-20261105-235758.tar.gz', 38 * 24);
  const srv = await demarrer(base(), {}, null, { env: { LISTDONS_BACKUP_DIR: d } });
  try {
    assert.strictEqual((await lire(srv)).status, 401, 'sans session');
    const cookie = await connecter(srv);
    const perimee = await (await lire(srv, cookie)).json();
    assert.strictEqual(perimee.statut, 'perimee', srv.journal());
    assert.ok(Math.abs(perimee.age - 38 * 24 * H) < 60, 'âge de la dernière archive, en secondes');
    assert.deepStrictEqual(Object.keys(perimee).sort(), ['age', 'faiteLe', 'seuilHeures', 'statut'], 'ni nom de fichier ni chemin');
    assert.match(srv.journal(), /Sauvegarde : périmée/, 'le démarrage dit ce que le serveur voit');
    poserArchive(d, 'listdons-20261213-041500.tar.gz', 1);
    assert.strictEqual((await (await lire(srv, cookie)).json()).statut, 'a_jour', 'relu sans redémarrage');
  } finally { srv.arreter(); }
});

test('sans dossier de sauvegardes, la route répond « inconnue », pas une erreur', async () => {
  const srv = await demarrer(base(), {}, null, { env: { LISTDONS_BACKUP_DIR: '' } });
  try {
    const r = await lire(srv, await connecter(srv));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { statut: 'inconnue', raison: 'non_declare' });
  } finally { srv.arreter(); }
});

// ── 4. Les mots affichés ─────────────────────────────────────────────────────
test('chaque statut du serveur a ses mots ; seul « à jour » n’alerte pas', () => {
  for (const s of sauvegarde.STATUTS) {
    const m = messageSauvegarde({ statut: s, faiteLe: T0, age: 2 * H, seuilHeures: 26 });
    assert.ok(m.titre && m.detail, s);
    assert.strictEqual(m.alerte, s !== 'a_jour', s);
  }
});

test('un statut inconnu de l’écran, ou une réponse vide, s’affiche comme un état inconnu', () => {
  for (const reponse of [{ statut: 'nouveau_statut' }, {}, null, undefined, { statut: 'a_jour' }]) {
    const m = messageSauvegarde(reponse);
    assert.strictEqual(m.alerte, true, JSON.stringify(reponse));
    assert.match(m.titre, /inconnu/);
  }
});

test('l’âge se dit en heures, puis en jours', () => {
  assert.match(messageSauvegarde({ statut: 'a_jour', faiteLe: T0, age: 2 * H + 59, seuilHeures: 26 }).detail, /\d{2}\/\d{2}\/\d{4}.*il y a 2 h/);
  assert.match(messageSauvegarde({ statut: 'a_jour', faiteLe: T0, age: 20 * 60, seuilHeures: 26 }).detail, /il y a moins d’une heure/);
  assert.match(messageSauvegarde({ statut: 'perimee', faiteLe: T0, age: 38 * 24 * H + 5, seuilHeures: 26 }).detail, /il y a 38 jours/);
});
