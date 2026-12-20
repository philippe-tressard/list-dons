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
const { demarrer, poster, utilisateurDeTest, COMPTE } = require('./aide-serveur');

const vide = { exercices: [], beneficiaires: [], appreciations: [], dons: [], recurrents: [] };
const mode = (f) => fs.statSync(f).mode & 0o777;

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
  const srv = await demarrer({ ...vide, utilisateur: utilisateurDeTest() });
  try {
    const r = await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: COMPTE.motDePasse });
    assert.strictEqual(r.status, 200);
    const c = r.headers.get('set-cookie');
    assert.match(c, /HttpOnly/i); assert.match(c, /SameSite=Strict/i);
    assert.doesNotMatch(c, /;\s*Secure/i);
    assert.strictEqual((await fetch(srv.url + '/api/exercices', { headers: { cookie: c.split(';')[0] } })).status, 200);
  } finally { srv.arreter(); }
});

// ---- Conteneur non root (ticket #48) : un fichier de données illisible arrête le serveur ----
// Sous un autre compte que le propriétaire des données, la base ou le secret peuvent devenir
// illisibles. Le serveur doit alors refuser de démarrer : jamais repartir du filet `.bak` (une
// version antérieure, réécrite par-dessus), d'une base vide ni d'un secret neuf.
const { spawnSync } = require('child_process');
const os = require('os');
const ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
const { refuserChmod } = require('./refus-chmod');
// `chmodRefuse` : le nom d'un fichier dont le chmod échoue, comme celui d'un autre propriétaire.
const demarrageSur = (dossier, chmodRefuse) => spawnSync(process.execPath,
  [...(chmodRefuse ? ['--require', require.resolve('./refus-chmod')] : []), path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '0', LISTDONS_DATA_DIR: dossier, LISTDONS_TEST_CHMOD_REFUSE: chmodRefuse || '' }, encoding: 'utf-8', timeout: 8000,
  });
function dossierAvec(fichiers) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-droits-'));
  fs.mkdirSync(path.join(d, 'uploads'));
  for (const [nom, contenu] of Object.entries(fichiers)) fs.writeFileSync(path.join(d, nom), contenu);
  return d;
}

test('base illisible (droits) : le serveur refuse de démarrer, sans repli sur .bak ni base vide', { skip: ROOT && 'root lit tout : le cas ne se fabrique pas' }, () => {
  const base = JSON.stringify({ ...vide, utilisateur: utilisateurDeTest(), dons: [{ id: 'recent' }] });
  const ancienne = JSON.stringify({ ...vide, utilisateur: utilisateurDeTest(), dons: [] });
  const d = dossierAvec({ 'db.json': base, 'db.json.bak': ancienne, 'secret.txt': 'x'.repeat(64) });
  // Un autre propriétaire : illisible (000), et le démarrage ne peut pas rétablir ses droits
  // (ticket #80 : un fichier de ce compte en 000 est ramené à 600, puis lu).
  fs.chmodSync(path.join(d, 'db.json'), 0o000);
  try {
    const r = demarrageSur(d, 'db.json');
    assert.notStrictEqual(r.status, 0, 'démarré malgré une base illisible');
    assert.strictEqual(r.signal, null, 'serveur resté debout (délai dépassé)');
    assert.match(r.stderr, /db\.json : droits non restreints/);
    assert.match(r.stderr, /EACCES/);
    fs.chmodSync(path.join(d, 'db.json'), 0o600);
    assert.strictEqual(fs.readFileSync(path.join(d, 'db.json'), 'utf-8'), base, 'base remplacée');
    assert.strictEqual(fs.readFileSync(path.join(d, 'db.json.bak'), 'utf-8'), ancienne);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// Un secret d'un AUTRE propriétaire (le cas du conteneur passé sous `node`) ne se fabrique pas
// sans root : son propriétaire peut toujours rétablir ses droits, ce que lireSecret fait. Un
// secret présent mais illisible se fabrique en dossier : la lecture échoue comme un EACCES.
test('secret présent mais illisible : le serveur refuse de démarrer, sans en créer un autre', () => {
  const d = dossierAvec({ 'db.json': JSON.stringify({ ...vide, utilisateur: null }) });
  fs.mkdirSync(path.join(d, 'secret.txt'));
  try {
    const r = demarrageSur(d);
    assert.notStrictEqual(r.status, 0, 'démarré malgré un secret illisible');
    assert.strictEqual(r.signal, null, 'serveur resté debout (délai dépassé)');
    assert.ok(fs.statSync(path.join(d, 'secret.txt')).isDirectory(), 'secret remplacé');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('base corrompue (illisible au sens JSON) : le filet .bak sert toujours', () => {
  const ancienne = JSON.stringify({ ...vide, utilisateur: null, dons: [] });
  const d = dossierAvec({ 'db.json': '{ tronqué', 'db.json.bak': ancienne });
  try {
    const r = spawnSync(process.execPath, ['-e', "require('./lib/store').load(); console.log('chargee')"], {
      cwd: path.join(__dirname, '..'), env: { ...process.env, LISTDONS_DATA_DIR: d }, encoding: 'utf-8', timeout: 8000,
    });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stderr, /restauration depuis \.bak/);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'db.json'), 'utf-8')).utilisateur, null);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ---- Données d'avant l'umask (ticket #80) : l'état relevé en production le 17/12/2026 ----
// Dossiers en 755, base, `.bak` et reçus en 644 : l'umask du 13/12 ne vaut que pour ce qui est
// créé depuis. Le démarrage les ramène à 700/600 ; un `.tmp` resté d'une coupure ne doit pas
// transmettre son 644 à la base qu'il remplace. Un lien symbolique n'est jamais suivi.
test('données existantes en 755/644 : ramenées à 700/600 au démarrage, et le restent après un enregistrement', async () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-avant-umask-'));
  const dehors = fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-dehors-'));
  const cible = path.join(dehors, 'autre.txt');
  fs.writeFileSync(cible, 'hors du dossier de données'); fs.chmodSync(cible, 0o644);
  const base = JSON.stringify({ ...vide, utilisateur: null });
  for (const [nom, contenu] of Object.entries({ 'db.json.bak': base, 'db.json.tmp': base, 'secret.txt': 'x'.repeat(64) })) {
    fs.writeFileSync(path.join(dossier, nom), contenu); fs.chmodSync(path.join(dossier, nom), 0o644);
  }
  fs.symlinkSync(cible, path.join(dossier, 'lien'));
  fs.mkdirSync(path.join(dossier, 'uploads'));
  fs.chmodSync(dossier, 0o755); fs.chmodSync(path.join(dossier, 'uploads'), 0o755);
  // demarrer() écrit db.json et le reçu sous l'umask du test (022) : 644, comme en production.
  const srv = await demarrer(JSON.parse(base), { 'recu-1': 'pdf' }, dossier);
  const modes = () => Object.fromEntries(['.', 'uploads', 'db.json', 'db.json.bak', 'db.json.tmp', 'secret.txt', 'uploads/recu-1']
    .map((f) => [f, mode(path.join(dossier, f)).toString(8)]));
  const attendu = { '.': '700', uploads: '700', 'db.json': '600', 'db.json.bak': '600', 'db.json.tmp': '600', 'secret.txt': '600', 'uploads/recu-1': '600' };
  try {
    assert.deepStrictEqual(modes(), attendu, 'au démarrage');
    assert.strictEqual(mode(cible).toString(8), '644', 'lien symbolique suivi : fichier hors du dossier modifié');
    // Un `.tmp` en 644 recréé (coupure pendant l'écriture), puis un enregistrement.
    fs.chmodSync(path.join(dossier, 'db.json.tmp'), 0o644);
    assert.strictEqual((await poster(srv, '/api/setup', { identifiant: COMPTE.identifiant, password: COMPTE.motDePasse })).status, 200);
    assert.strictEqual(mode(path.join(dossier, 'db.json')).toString(8), '600', 'base écrite depuis un .tmp en 644');
    assert.strictEqual(mode(path.join(dossier, 'db.json.bak')).toString(8), '600', '.bak après enregistrement');
  } finally { srv.arreter(); fs.rmSync(dehors, { recursive: true, force: true }); }
});

test('un fichier dont les droits ne se changent pas est signalé au journal, sans arrêter le démarrage', () => {
  const store = require('../lib/store');
  const d = dossierAvec({ 'db.json': '{}', 'secret.txt': 'x' });
  fs.chmodSync(path.join(d, 'db.json'), 0o644);
  const erreurs = [];
  const consoleError = console.error;
  const retablir = refuserChmod('secret.txt');
  console.error = (...a) => erreurs.push(a.join(' '));
  try {
    store.restreindreDroits(d);
  } finally { retablir(); console.error = consoleError; }
  try {
    assert.strictEqual(mode(path.join(d, 'db.json')).toString(8), '600', 'les autres fichiers sont traités');
    assert.match(erreurs.join('\n'), /secret\.txt.*EPERM/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('un sous-dossier illisible d\'un autre propriétaire est signalé, sans arrêter le démarrage', { skip: ROOT && 'root lit tout : le cas ne se fabrique pas' }, () => {
  const store = require('../lib/store');
  const d = dossierAvec({ 'db.json': '{}' });
  fs.chmodSync(path.join(d, 'db.json'), 0o644);
  fs.chmodSync(path.join(d, 'uploads'), 0o000);
  const erreurs = [];
  const consoleError = console.error;
  const retablir = refuserChmod('uploads');
  console.error = (...a) => erreurs.push(a.join(' '));
  try {
    store.restreindreDroits(d);
  } finally { retablir(); console.error = consoleError; }
  try {
    assert.strictEqual(mode(path.join(d, 'db.json')).toString(8), '600');
    assert.match(erreurs.join('\n'), /uploads : contenu non parcouru.*EACCES/);
  } finally { fs.chmodSync(path.join(d, 'uploads'), 0o700); fs.rmSync(d, { recursive: true, force: true }); }
});
