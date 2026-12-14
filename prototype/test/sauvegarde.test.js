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

test('la copie hors du nœud : seule celle de la nuit compte, et « ok » seul est faite', () => {
  const j = (ligne, age) => sauvegarde.jugerCopie(ligne, T0 - age, T0).statut;
  assert.strictEqual(j('ok listdons-a.tar.gz', 2 * H), 'faite');
  assert.strictEqual(j('ko rsync : Connection timed out', 2 * H), 'echec');
  assert.strictEqual(j('non_configuree', 2 * H), 'non_configuree');
  assert.strictEqual(j('ok listdons-a.tar.gz', sauvegarde.MAX_HEURES * H + 1), 'perimee');
  assert.strictEqual(j(null, 0), 'inconnue', 'jamais tentée');
  assert.strictEqual(j('ok listdons-a.tar.gz', -5), 'inconnue', 'datée du futur');
  for (const ligne of ['', 'ok', 'OK x', 'faite']) assert.strictEqual(j(ligne, 2 * H), 'inconnue', JSON.stringify(ligne));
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
// L'état laissé par la copie hors du nœud, comme l'écrit le script.
function poserCopie(dans, ligne, ageHeures = 1) {
  const f = path.join(dans, sauvegarde.ETAT_COPIE);
  fs.writeFileSync(f, ligne + '\n');
  vieillir(f, ageHeures);
}
// Verdict du script : 0 OK · 1 KO · 2 INCONNU. Tout autre code est une panne du test.
function verdictScript(dir) {
  const r = spawnSync('bash', [SCRIPT, '--verifier'], { env: { ...process.env, LISTDONS_BACKUP_DIR: dir }, encoding: 'utf-8' });
  assert.ok([0, 1, 2].includes(r.status), `le script n’a pas rendu de verdict (code ${r.status}) : ${r.stdout}${r.stderr}`);
  return r.status;
}
// Le verdict d'ensemble de l'application, sur l'échelle du script : KO l'emporte sur
// INCONNU, qui l'emporte sur OK — archive et copie confondues.
function codeApplication(e) {
  const archive = { a_jour: 0, perimee: 1, aucune: 1 }[e.statut] ?? 2;
  const copie = e.copie ? ({ faite: 0, echec: 1, non_configuree: 1, perimee: 1 }[e.copie.statut] ?? 2) : 2;
  return archive === 1 || copie === 1 ? 1 : Math.max(archive, copie);
}
function memeVerdict(dir, attendu, copieAttendue) {
  const code = verdictScript(dir);
  const e = sauvegarde.etat(dir);
  assert.strictEqual(e.statut, attendu);
  if (copieAttendue) assert.strictEqual(e.copie.statut, copieAttendue);
  assert.strictEqual(codeApplication(e), code, `le script rend ${code}, l’application « ${e.statut} » / copie « ${e.copie && e.copie.statut} »`);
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
  poserCopie(frais, 'ok listdons-20261213-041500.tar.gz', sauvegarde.MAX_HEURES - 1);
  memeVerdict(frais, 'a_jour', 'faite');
  const perime = dossier(); poserArchive(perime, 'listdons-20261105-235758.tar.gz', sauvegarde.MAX_HEURES + 1);
  memeVerdict(perime, 'perimee');
});

test('même verdict que le script sur la copie hors du nœud', () => {
  const avec = (ligne, ageCopie) => {
    const d = dossier(); poserArchive(d, 'listdons-20261213-041500.tar.gz', 1);
    if (ligne !== null) poserCopie(d, ligne, ageCopie);
    return d;
  };
  memeVerdict(avec('ok listdons-20261213-041500.tar.gz', 1), 'a_jour', 'faite');
  memeVerdict(avec('ko rsync : Connection timed out', 1), 'a_jour', 'echec');
  memeVerdict(avec('non_configuree', 1), 'a_jour', 'non_configuree');
  memeVerdict(avec('ok listdons-20261212-041500.tar.gz', sauvegarde.MAX_HEURES + 1), 'a_jour', 'perimee');
  memeVerdict(avec(null), 'a_jour', 'inconnue');
  memeVerdict(avec('illisible'), 'a_jour', 'inconnue');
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
  poserCopie(d, 'ok listdons-20261213-041500.tar.gz');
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
    assert.deepStrictEqual(Object.keys(perimee).sort(), ['age', 'copie', 'faiteLe', 'seuilHeures', 'statut'], 'ni nom de fichier ni chemin');
    assert.deepStrictEqual(perimee.copie, { statut: 'inconnue', raison: 'jamais_tentee' }, 'ni nom d’archive ni raison du script');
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
test('chaque statut du serveur a ses mots ; seul « à jour et copiée » n’alerte pas', () => {
  const faite = { statut: 'faite', faiteLe: T0 };
  for (const s of sauvegarde.STATUTS) {
    const m = messageSauvegarde({ statut: s, faiteLe: T0, age: 2 * H, seuilHeures: 26, copie: faite });
    assert.ok(m.titre && m.detail, s);
    assert.strictEqual(m.alerte, s !== 'a_jour', s);
  }
  const titres = new Set();
  for (const c of sauvegarde.STATUTS_COPIE) {
    const m = messageSauvegarde({ statut: 'a_jour', faiteLe: T0, age: 2 * H, seuilHeures: 26, copie: { statut: c, faiteLe: T0 } });
    assert.strictEqual(m.alerte, c !== 'faite', c);
    assert.match(m.detail, /Dernière sauvegarde le \d{2}\/\d{2}\/\d{4}/, c);
    titres.add(m.titre);
  }
  assert.strictEqual(titres.size, sauvegarde.STATUTS_COPIE.length, 'chaque état de la copie a ses propres mots');
});

test('une copie absente de la réponse, ou d’un statut inconnu de l’écran, alerte', () => {
  for (const copie of [undefined, null, {}, { statut: 'nouveau' }]) {
    const m = messageSauvegarde({ statut: 'a_jour', faiteLe: T0, age: 2 * H, seuilHeures: 26, copie });
    assert.strictEqual(m.alerte, true, JSON.stringify(copie));
    assert.match(m.titre, /inconnu/);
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
  const faite = { statut: 'faite', faiteLe: T0 };
  assert.match(messageSauvegarde({ statut: 'a_jour', faiteLe: T0, age: 2 * H + 59, seuilHeures: 26, copie: faite }).detail, /\d{2}\/\d{2}\/\d{4}.*il y a 2 h/);
  assert.match(messageSauvegarde({ statut: 'a_jour', faiteLe: T0, age: 20 * 60, seuilHeures: 26, copie: faite }).detail, /il y a moins d’une heure/);
  assert.match(messageSauvegarde({ statut: 'perimee', faiteLe: T0, age: 38 * 24 * H + 5, seuilHeures: 26 }).detail, /il y a 38 jours/);
});
