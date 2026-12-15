'use strict';
/**
 * Authentification et session — le SEUL module qui en décide (standards/03 §1) : secret,
 * jeton, cookie, génération du compte, révocation, limitation de débit, réponse publique,
 * routes de compte. server.js le monte et ne recopie aucun de ces contrôles.
 * Garde-fou : test/session.test.js.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// Deux noms : `ld_session` en HTTP (port LAN), `__Host-ld_session` en HTTPS (Caddy, ticket #48).
// Un même nom ne marcherait pas : un cookie `Secure` posé en HTTPS ne peut plus être réécrit par
// une réponse HTTP du même hôte (les cookies ignorent le port), et la connexion en HTTP
// échouerait après un passage par HTTPS. Le préfixe __Host- impose Secure, Path=/ et aucun
// Domain : le navigateur refuse un tel cookie venu d'ailleurs que de HTTPS.
const COOKIE = 'ld_session';
const COOKIE_HTTPS = '__Host-ld_session';
const cookieDe = (req) => (req.secure ? COOKIE_HTTPS : COOKIE);
const DUREE_SESSION_S = 30 * 24 * 3600;

// Ce qu'un client NON connecté peut lire de /api/session, déclaré clé par clé
// (claude-config#775, standards/03 §2) : l'identifiant du compte n'en fait pas partie.
const CLES_SESSION_PUBLIQUE = ['authenticated', 'hasAccount', 'version'];

// Limitation de débit COMMUNE aux routes de compte, par IP : un échec de /login, chaque appel
// de /forgot (il inscrit un code au journal) et un échec de /reset comptent dans la même
// fenêtre (claude-config#776). En LAN mono-foyer, c'est un garde-fou contre un script.
// Le compteur vit en mémoire : il repart à zéro au redémarrage du conteneur.
const ESSAIS_MAX = 8;
const FENETRE_MS = 15 * 60 * 1000;

// Code de réinitialisation (sans SMTP) : inscrit au journal du serveur, que seul le foyer lit.
const RESET_TTL_MS = 15 * 60 * 1000;
const RESET_ESSAIS_MAX = 5;

/** Secret de signature, persistant : les sessions survivent à un redémarrage. */
function lireSecret(dossier) {
  const fichier = path.join(dossier, 'secret.txt');
  if (fs.existsSync(fichier)) {
    // Un secret créé avant l'umask de server.js était en 644. Un échec (fichier d'un autre
    // propriétaire) ne doit pas empêcher le démarrage : il se signale au journal.
    try { fs.chmodSync(fichier, 0o600); } catch (e) { console.error('secret.txt : droits non restreints —', e.message); }
    return fs.readFileSync(fichier, 'utf-8').trim();
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(fichier, secret);
  return secret;
}

// Les champs de compte sont du texte : une autre valeur est une requête invalide (400), jamais
// une exception qui finirait en 500 (claude-config#777).
const CHAMPS_TEXTE = ['identifiant', 'password', 'code'];
function exigerTexte(req, res, next) {
  const corps = req.body || {};
  if (CHAMPS_TEXTE.some((c) => corps[c] !== undefined && typeof corps[c] !== 'string')) return res.status(400).json({ error: 'Requête invalide.' });
  next();
}

const empreinte = (jeton) => crypto.createHash('sha256').update(jeton).digest('hex');
const generationDe = (utilisateur) => utilisateur.generation || 0;

/**
 * creerAuth({ store, version }) → { routeur, requireAuth }
 * `routeur` porte les routes publiques de compte, à monter sur /api AVANT l'API protégée.
 */
function creerAuth({ store, version }) {
  const secret = lireSecret(store.DATA_DIR);

  // ---- Limitation de débit ------------------------------------------------
  const tentatives = new Map(); // ip -> { nombre, debut }
  const ipDe = (req) => req.ip || req.socket.remoteAddress || 'inconnue';
  function noterEssai(req) {
    const ip = ipDe(req), t = tentatives.get(ip);
    if (!t || Date.now() - t.debut >= FENETRE_MS) tentatives.set(ip, { nombre: 1, debut: Date.now() });
    else t.nombre++;
  }
  function limiter(req, res, next) {
    const t = tentatives.get(ipDe(req));
    if (t && Date.now() - t.debut < FENETRE_MS && t.nombre >= ESSAIS_MAX) {
      const reste = Math.ceil((FENETRE_MS - (Date.now() - t.debut)) / 60000);
      return res.status(429).json({ error: `Trop de tentatives. Réessayez dans ~${reste} min.` });
    }
    next();
  }

  // ---- Jeton ----------------------------------------------------------------
  // Le jeton porte la génération du compte : /reset l'incrémente, ce qui révoque toutes les
  // sessions ouvertes avec l'ancien mot de passe. Un jeton sans génération (émis avant ce
  // module) vaut génération 0 : le déploiement ne déconnecte personne.
  // /logout révoque SON jeton seulement (les autres appareils du foyer restent connectés) ;
  // la liste vit en mémoire, purgée à l'expiration des jetons, perdue au redémarrage.
  const revoques = new Map(); // empreinte -> expiration (s)
  // `Secure` quand la requête arrive en HTTPS, c'est-à-dire par le Caddy du projet : req.secure
  // ne croit X-Forwarded-Proto que de lui (lib/transport.js), jamais d'un client direct. Sur le port HTTP
  // du réseau local, un cookie `Secure` ne serait jamais renvoyé (plus de connexion possible).
  const optionsCookie = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });
  function ouvrirSession(req, res, utilisateur) {
    const jeton = jwt.sign({ sub: utilisateur.identifiant, gen: generationDe(utilisateur) }, secret, { expiresIn: DUREE_SESSION_S });
    res.cookie(cookieDe(req), jeton, { ...optionsCookie(req), maxAge: DUREE_SESSION_S * 1000 });
  }
  function jetonValide(req) {
    const jeton = req.cookies[cookieDe(req)];
    if (!jeton || revoques.has(empreinte(jeton))) return null;
    let charge;
    try { charge = jwt.verify(jeton, secret); } catch { return null; }
    const u = store.get().utilisateur;
    if (!u || charge.sub !== u.identifiant || (charge.gen || 0) !== generationDe(u)) return null;
    return { jeton, charge };
  }
  function revoquer(req) {
    const v = jetonValide(req);
    if (!v) return;
    const maintenant = Date.now() / 1000;
    for (const [e, exp] of revoques) if (exp < maintenant) revoques.delete(e);
    revoques.set(empreinte(v.jeton), v.charge.exp);
  }
  function requireAuth(req, res, next) {
    if (!jetonValide(req)) return res.status(401).json({ error: 'Non authentifié' });
    next();
  }

  // ---- Routes publiques de compte ------------------------------------------
  const routeur = express.Router();

  routeur.get('/session', (req, res) => {
    const vue = { authenticated: !!jetonValide(req), hasAccount: !!store.get().utilisateur, version };
    res.json(Object.fromEntries(CLES_SESSION_PUBLIQUE.map((cle) => [cle, vue[cle]])));
  });

  routeur.post('/setup', exigerTexte, (req, res) => {
    const db = store.get();
    if (db.utilisateur) return res.status(400).json({ error: 'Un compte existe déjà' });
    const { identifiant, password } = req.body || {};
    if (!identifiant || !password || password.length < 6) return res.status(400).json({ error: 'Identifiant + mot de passe (≥ 6 caractères) requis' });
    db.utilisateur = { identifiant: String(identifiant).trim(), hash: bcrypt.hashSync(password, 10) };
    store.save();
    ouvrirSession(req, res, db.utilisateur);
    res.json({ ok: true });
  });

  routeur.post('/login', limiter, exigerTexte, (req, res) => {
    const u = store.get().utilisateur;
    const { identifiant, password } = req.body || {};
    if (!u || u.identifiant !== String(identifiant || '').trim() || !bcrypt.compareSync(password || '', u.hash)) {
      noterEssai(req);
      return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' });
    }
    tentatives.delete(ipDe(req));
    ouvrirSession(req, res, u);
    res.json({ ok: true });
  });

  routeur.post('/logout', (req, res) => { revoquer(req); res.clearCookie(cookieDe(req), optionsCookie(req)); res.json({ ok: true }); });

  // Mot de passe oublié — réinitialisation LOCALE (specs/web/authentification.md,
  // « Réinitialisation ») : le code est inscrit au journal du serveur ; l'accès à la machine
  // prouve la légitimité. Réponses non énumérantes (ne révèlent jamais si le compte existe).
  let codeReset = null; // { code, expiration, essais }

  routeur.post('/forgot', limiter, exigerTexte, (req, res) => {
    noterEssai(req);
    const u = store.get().utilisateur;
    const email = String((req.body || {}).identifiant || '').trim();
    if (u && u.identifiant === email) {
      const code = crypto.randomBytes(4).toString('hex').toUpperCase(); // 8 caractères hex
      codeReset = { code, expiration: Date.now() + RESET_TTL_MS, essais: 0 };
      console.log('\n==================================================');
      console.log(' RÉINITIALISATION DE MOT DE PASSE — List-dons');
      console.log(' Compte : ' + email);
      console.log(' CODE À USAGE UNIQUE : ' + code);
      console.log(' Valide 15 min. À saisir dans l\'écran « Mot de passe oublié ».');
      console.log('==================================================\n');
    }
    res.json({ ok: true, message: "Si ce compte existe, un code à usage unique a été inscrit dans le journal du serveur." });
  });

  routeur.post('/reset', limiter, exigerTexte, (req, res) => {
    const u = store.get().utilisateur;
    const { identifiant, code, password } = req.body || {};
    const email = String(identifiant || '').trim();
    if (!codeReset || Date.now() > codeReset.expiration) {
      codeReset = null; noterEssai(req);
      return res.status(400).json({ error: 'Code expiré ou inexistant. Recommencez la procédure.' });
    }
    if (codeReset.essais >= RESET_ESSAIS_MAX) {
      codeReset = null; noterEssai(req);
      return res.status(429).json({ error: 'Trop de tentatives. Recommencez la procédure.' });
    }
    if (!u || u.identifiant !== email || String(code || '').trim().toUpperCase() !== codeReset.code) {
      codeReset.essais++; noterEssai(req);
      return res.status(400).json({ error: 'Code incorrect.' });
    }
    if (!password || String(password).length < 6) return res.status(400).json({ error: 'Nouveau mot de passe requis (≥ 6 caractères).' });
    u.hash = bcrypt.hashSync(String(password), 10);
    u.generation = generationDe(u) + 1; // révoque les sessions ouvertes avec l'ancien mot de passe
    store.save();
    codeReset = null;
    tentatives.delete(ipDe(req));
    console.log('Mot de passe réinitialisé pour ' + email + '.');
    res.json({ ok: true });
  });

  return { routeur, requireAuth };
}

module.exports = { creerAuth, CLES_SESSION_PUBLIQUE };
