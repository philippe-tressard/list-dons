'use strict';
/**
 * Lance une instance de test du serveur, isolée : dossier de données temporaire
 * (LISTDONS_DATA_DIR) et port libre. Jamais les données de l'instance réelle.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('node:assert');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');

// Le compte des tests (fictif, scripts/identites-fictives.json) : une seule écriture.
const COMPTE = { identifiant: 'demo@list-dons.fr', motDePasse: 'mot-de-passe-de-test' };
/** Le compte tel qu'il s'écrit dans `db.utilisateur` (coût bcrypt réduit : c'est un test). */
const utilisateurDeTest = () => ({ identifiant: COMPTE.identifiant, hash: bcrypt.hashSync(COMPTE.motDePasse, 4) });

/** Connecte le compte de test sur l'instance `srv` ; rend le cookie de session. */
async function connecter(srv) {
  const r = await fetch(srv.url + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifiant: COMPTE.identifiant, password: COMPTE.motDePasse }),
  });
  assert.strictEqual(r.status, 200, 'connexion du compte de test');
  return r.headers.get('set-cookie').split(';')[0];
}

function portLibre() {
  return new Promise((ok, ko) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on('error', ko);
  });
}

/**
 * Démarre le serveur sur une base pré-remplie `db`, avec les reçus déjà stockés
 * `fichiers` ({ nom: contenu }) et les variables d'environnement `env` en plus ;
 * rend { url, dossier, journal, arreter }.
 */
async function demarrer(db, fichiers = {}, env = {}) {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-test-'));
  fs.mkdirSync(path.join(dossier, 'uploads'));
  for (const [nom, contenu] of Object.entries(fichiers)) fs.writeFileSync(path.join(dossier, 'uploads', nom), contenu);
  fs.writeFileSync(path.join(dossier, 'db.json'), JSON.stringify(db));
  const port = await portLibre();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, ...env, PORT: String(port), LISTDONS_DATA_DIR: dossier },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let journal = '';
  proc.stdout.on('data', (d) => { journal += d; });
  proc.stderr.on('data', (d) => { journal += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(url + '/api/session'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    if (i === 99) throw new Error('Le serveur de test ne répond pas :\n' + journal);
  }
  return {
    url,
    dossier,
    journal: () => journal,
    arreter: () => { proc.kill(); fs.rmSync(dossier, { recursive: true, force: true }); },
  };
}

module.exports = { demarrer, connecter, utilisateurDeTest };
