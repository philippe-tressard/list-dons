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
/** Le bénéficiaire des tests (fictif) : une seule écriture. */
const BENEFICIAIRE_TEST = Object.freeze({ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false });
/**
 * Base d'un foyer de test : le compte, l'exercice 2025, le bénéficiaire `b1`, aucune autre donnée.
 * `complement` remplace les collections qu'il nomme (`dons`, `recurrents`…). Écrite une fois :
 * le détecteur de duplication de `scripts/tenue.js` l'a relevée dans trois tests (ticket #40).
 */
const foyerDeTest = (complement = {}) => ({
  utilisateur: utilisateurDeTest(),
  exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }],
  beneficiaires: [{ ...BENEFICIAIRE_TEST }],
  appreciations: [],
  dons: [],
  recurrents: [],
  ...complement,
});

/**
 * POST JSON sur l'instance `srv`. `corps` : un objet (sérialisé) ou une chaîne envoyée telle
 * quelle (un JSON volontairement illisible) ; `cookie` : la session, s'il en faut une.
 */
function poster(srv, route, corps, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  return fetch(srv.url + route, { method: 'POST', headers, body: typeof corps === 'string' ? corps : JSON.stringify(corps) });
}

/** Connecte le compte de test sur l'instance `srv` ; rend le cookie de session. */
async function connecter(srv, motDePasse = COMPTE.motDePasse) {
  const r = await poster(srv, '/api/login', { identifiant: COMPTE.identifiant, password: motDePasse });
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
 * `fichiers` ({ nom: contenu }) ; rend { url, dossier, journal, arreter }.
 * `dossierExistant` : redémarre sur le dossier d'une instance arrêtée par
 * arreter({ garderDossier: true }) — `db` vaut alors null, la base est celle laissée.
 * `options.env` : variables d'environnement en plus pour ce serveur.
 */
async function demarrer(db, fichiers = {}, dossierExistant = null, { env = {} } = {}) {
  const dossier = dossierExistant || fs.mkdtempSync(path.join(os.tmpdir(), 'listdons-test-'));
  fs.mkdirSync(path.join(dossier, 'uploads'), { recursive: true });
  for (const [nom, contenu] of Object.entries(fichiers)) fs.writeFileSync(path.join(dossier, 'uploads', nom), contenu);
  if (db) fs.writeFileSync(path.join(dossier, 'db.json'), JSON.stringify(db));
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
    arreter: ({ garderDossier = false } = {}) => {
      proc.kill();
      if (!garderDossier) fs.rmSync(dossier, { recursive: true, force: true });
    },
  };
}

module.exports = { demarrer, connecter, poster, utilisateurDeTest, foyerDeTest, BENEFICIAIRE_TEST, COMPTE };
