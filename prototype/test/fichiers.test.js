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
const demarrageSur = (dossier) => spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: '0', LISTDONS_DATA_DIR: dossier }, encoding: 'utf-8', timeout: 8000,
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
  fs.chmodSync(path.join(d, 'db.json'), 0o000);
  try {
    const r = demarrageSur(d);
    assert.notStrictEqual(r.status, 0, 'démarré malgré une base illisible');
    assert.strictEqual(r.signal, null, 'serveur resté debout (délai dépassé)');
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
