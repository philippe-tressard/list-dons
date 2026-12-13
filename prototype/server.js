'use strict';
/**
 * List-dons — prototype fonctionnel (Node/Express).
 * Sert l'API + l'IHM statique. Persistance JSON. Auth mono-foyer (JWT cookie).
 * Implémentation retenue (décision du 19/07/2026) : la cible Rust est abandonnée.
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');

const store = require('./lib/store');
const fiscal = require('./lib/fiscal');
const pdf = require('./lib/pdf');
const justificatifs = require('./lib/justificatifs');
const { creerAuth } = require('./lib/auth');
const sauvegarde = require('./lib/sauvegarde');
const dates = require('./lib/dates');
const { valider, MESSAGES } = require('./lib/validation');
const { nouveauDon } = require('./lib/dons');
// Version servie, lue à un seul endroit : prouve après déploiement ce qui tourne (standards/08 §6).
const { version: VERSION } = require('./package.json');

// Tout fichier de données créé par le serveur (base, secret de session, reçus) n'est lisible
// que de son propriétaire : 600 pour les fichiers, 700 pour les dossiers (claude-config#778).
// La sauvegarde et la restauration lisent le volume en root : rien à adapter.
process.umask(0o077);
store.load();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

// En-têtes de sécurité (faits main — pas de dépendance). CSP compatible avec l'app :
// scripts uniquement externes (script-src 'self'), styles inline autorisés (style="" générés
// par le JS + <style> de la page mentions légales), favicon en data: URI (img-src data:).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  next();
});

// defParamCharset utf8 : les navigateurs envoient le nom de fichier en UTF-8 ; le défaut
// latin1 de multer le stockait mal décodé (« reÃ§u »), d'où un U+0080 qui a cassé le PDF le
// 19/07/2026 (journal 3.4). Test : test/justificatifs.test.js.
const RECU_MAX_MO = 15;
const upload = multer({ dest: store.UPLOAD_DIR, defParamCharset: 'utf8', limits: { fileSize: RECU_MAX_MO * 1024 * 1024 } });

// Authentification et session : un seul module en décide (lib/auth.js) ; routes de compte
// publiques montées avant l'API protégée.
const auth = creerAuth({ store, version: VERSION });
app.use('/api', auth.routeur);

// ---- API protégée -------------------------------------------------------
// Aides des routes, écrites une fois (ticket #37) : recherche, refus, dons enrichis.
const refuser = (res, code, message) => res.status(code).json(typeof message === 'string' ? { error: message } : message);
const parId = (liste, id) => liste.find((x) => x.id === id);
const exerciceDe = (db, annee) => db.exercices.find((e) => e.annee === annee);
const benefDe = (db, id) => parId(db.beneficiaires, id);
const catDe = (db, beneficiaireId) => benefDe(db, beneficiaireId)?.categorie || 'ir_general';
/** Dons d'une année (toutes si null), chacun avec son bénéficiaire, dans l'ordre demandé. */
const donsEnrichis = (db, annee, ordre = 1) => db.dons.filter((d) => annee === null || d.annee === annee)
  .sort((a, b) => (a.date < b.date ? -ordre : ordre))
  .map((d) => ({ ...d, beneficiaire: benefDe(db, d.beneficiaireId) || null }));
/** Refus 400 si la valeur lue désigne un bénéficiaire qui n'existe pas, sinon null. */
const refusBenef = (db, valeurs) => ('beneficiaireId' in valeurs && !benefDe(db, valeurs.beneficiaireId) ? MESSAGES.beneficiaireInconnu : null);

const api = express.Router();
api.use(auth.requireAuth);

// Année d'exercice : quatre chiffres, sinon 400. Lue en un seul endroit pour toutes les routes
// qui la portent, en paramètre (`:annee`) ou en requête (`?annee=`), et posée dans req.annee.
// Une année sans barème sourcé ne s'estime pas (422) et ne se crée pas — jamais calculée avec
// le barème d'une autre année (ticket #31). Garde-fou : test/annees.test.js.
const anneeDe = (v) => (/^\d{4}$/.test(String(v ?? '')) ? Number(v) : null);
const ANNEE_INVALIDE = { error: 'Année invalide' };
function poserAnnee(valeur, req, res, next) {
  req.annee = anneeDe(valeur);
  if (req.annee === null) return refuser(res, 400, ANNEE_INVALIDE);
  next();
}
api.param('annee', (req, res, next, valeur) => poserAnnee(valeur, req, res, next));
const anneeEnRequete = ({ facultative = false } = {}) => (req, res, next) => {
  if (facultative && req.query.annee === undefined) { req.annee = null; return next(); }
  poserAnnee(req.query.annee, req, res, next);
};
function exigerBareme(req, res, next) {
  const refus = fiscal.refusEstimation(req.annee);
  if (refus) return refuser(res, 422, refus.message);
  next();
}
/** Refus d'une année d'exercice à créer (exercice, dons récurrents), ou null si elle convient. */
function refusAnneeACreer(annee) {
  if (annee === null || annee > 2100) return ANNEE_INVALIDE;
  if (!fiscal.baremePour(annee)) return { error: fiscal.messageNonEstimable(annee) };
  return null;
}

// Taux et case 2042 de l'année demandée (ticket #38) : l'écran ne les écrit jamais. Sans année
// (écran d'avant la 0.2.7, encore ouvert), celle du jour.
api.get('/categories', anneeEnRequete({ facultative: true }), (req, res) => res.json(fiscal.categories(req.annee ?? dates.anneeDeDate(dates.aujourdhui()))));

// Barème résolu pour une année (avec héritage N ← N-1) — récap des règles par exercice.
api.get('/baremes/:annee', exigerBareme, (req, res) => {
  const annee = req.annee;
  const source = fiscal.anneeSourceBareme(annee);
  const b = fiscal.baremePour(annee);
  res.json({ annee, source, premierMillesime: fiscal.PREMIER_MILLESIME, regimes: b.regimes, reportAnnees: b.report_annees });
});

// Exercices
api.get('/exercices', (req, res) => res.json(store.get().exercices.sort((a, b) => b.annee - a.annee)));
api.post('/exercices', (req, res) => {
  const db = store.get();
  const annee = anneeDe(req.body.annee);
  const refus = refusAnneeACreer(annee);
  if (refus) return refuser(res, 400, refus);
  if (exerciceDe(db, annee)) return refuser(res, 400, 'Exercice déjà existant');
  const v = valider('exercice', req.body);
  if (v.erreur) return refuser(res, 400, v.erreur);
  const ex = { annee, revenuImposable: v.valeurs.revenuImposable, statut: 'en_cours' };
  db.exercices.push(ex); store.save(); res.json(ex);
});
api.patch('/exercices/:annee', (req, res) => {
  const db = store.get();
  const ex = exerciceDe(db, req.annee);
  if (!ex) return refuser(res, 404, MESSAGES.introuvable);
  const v = valider('exercice', req.body, { partiel: true });
  if (v.erreur) return refuser(res, 400, v.erreur);
  Object.assign(ex, v.valeurs);
  if ('statut' in req.body) ex.statut = req.body.statut;
  store.save(); res.json(ex);
});

// Bénéficiaires
api.get('/beneficiaires', (req, res) => res.json(store.get().beneficiaires.filter((b) => !b.archive || req.query.all)));
api.post('/beneficiaires', (req, res) => {
  const db = store.get();
  const v = valider('beneficiaire', req.body);
  if (v.erreur) return refuser(res, 400, v.erreur);
  const b = { id: store.uid(), ...v.valeurs };
  db.beneficiaires.push(b); store.save(); res.json(b);
});
api.patch('/beneficiaires/:id', (req, res) => {
  const db = store.get();
  const b = benefDe(db, req.params.id);
  if (!b) return refuser(res, 404, MESSAGES.introuvable);
  const v = valider('beneficiaire', req.body, { partiel: true });
  if (v.erreur) return refuser(res, 400, v.erreur);
  Object.assign(b, v.valeurs);
  store.save(); res.json(b);
});
api.get('/beneficiaires/:id/appreciations', (req, res) => res.json(store.get().appreciations.filter((a) => a.beneficiaireId === req.params.id).sort((a, b) => (a.date < b.date ? 1 : -1))));
api.post('/beneficiaires/:id/appreciations', (req, res) => {
  const db = store.get();
  const a = { id: store.uid(), beneficiaireId: req.params.id, date: req.body.date || dates.aujourdhui(), ton: req.body.ton || 'neutre', commentaire: req.body.commentaire || '' };
  db.appreciations.push(a); store.save(); res.json(a);
});

// Dons
api.get('/dons', anneeEnRequete({ facultative: true }), (req, res) => {
  const db = store.get();
  res.json(donsEnrichis(db, req.annee, -1));
});
api.post('/dons', (req, res) => {
  const db = store.get();
  const v = valider('don', req.body);
  const refus = v.erreur || refusBenef(db, v.valeurs);
  if (refus) return refuser(res, 400, refus);
  const d = nouveauDon(v.valeurs);
  db.dons.push(d);
  if (!exerciceDe(db, d.annee)) db.exercices.push({ annee: d.annee, revenuImposable: null, statut: 'en_cours' });
  store.save(); res.json(d);
});
api.patch('/dons/:id', (req, res) => {
  const db = store.get();
  const d = parId(db.dons, req.params.id);
  if (!d) return refuser(res, 404, MESSAGES.introuvable);
  // Tout se vérifie avant d'écrire : un refus ne laisse aucune modification partielle (ticket #34).
  const v = valider('don', req.body, { partiel: true });
  const refus = v.erreur || refusBenef(db, v.valeurs);
  if (refus) return refuser(res, 400, refus);
  Object.assign(d, v.valeurs);
  if ('date' in v.valeurs) d.annee = dates.anneeDeDate(d.date);
  store.save(); res.json(d);
});
api.delete('/dons/:id', (req, res) => {
  const db = store.get();
  // Suppression complète : les reçus du don partent avec lui (ticket #35). La base d'abord :
  // un effacement qui échoue laisse un orphelin, compté au démarrage, jamais un don sans fichier.
  const recus = parId(db.dons, req.params.id)?.justificatifs;
  db.dons = db.dons.filter((x) => x.id !== req.params.id);
  store.save();
  justificatifs.retirerFichiers(store.UPLOAD_DIR, recus);
  res.json({ ok: true });
});

// Dons récurrents (génération simple des échéances de l'année, ≤ aujourd'hui)
api.post('/recurrents', (req, res) => {
  const db = store.get();
  const v = valider('recurrent', req.body);
  const anneeInt = anneeDe(req.body.annee);
  const refus = v.erreur || refusBenef(db, v.valeurs) || refusAnneeACreer(anneeInt);
  if (refus) return refuser(res, 400, refus);
  const { beneficiaireId, frequence, dateDebut } = v.valeurs;
  const rec = { id: store.uid(), ...v.valeurs, dateFin: null, statut: 'actif' };
  db.recurrents.push(rec);
  const pas = { mensuel: 1, trimestriel: 3, annuel: 12 }[frequence] || 1;
  // Dates civiles (lib/dates.js, ticket #30) : chaque échéance tombe dans l'exercice demandé.
  const echeances = dates.echeances(dateDebut, pas, anneeInt, dates.aujourdhui());
  for (const date of echeances) {
    db.dons.push(nouveauDon({ beneficiaireId, date, montant: rec.montant, moyen: rec.moyen, note: 'Échéance ' + frequence, recurrentId: rec.id }));
  }
  store.save(); res.json({ recurrent: rec, versementsGeneres: echeances.length });
});
api.post('/recurrents/:id/arreter', (req, res) => {
  const db = store.get();
  const rec = parId(db.recurrents, req.params.id);
  if (!rec) return refuser(res, 404, MESSAGES.introuvable);
  rec.statut = 'arrete'; rec.dateFin = dates.aujourdhui();
  store.save(); res.json({ ok: true, rappel: "Pensez à résilier aussi le prélèvement réel auprès de l'organisme / la banque." });
});

// Justificatifs
api.post('/dons/:id/justificatifs', upload.single('fichier'), (req, res) => {
  const db = store.get();
  const d = parId(db.dons, req.params.id);
  // multer a déjà écrit le fichier : toute sortie en erreur l'efface (ticket #35).
  const effacerEnvoi = () => req.file && justificatifs.retirerFichiers(store.UPLOAD_DIR, [{ fichier: req.file.filename }]);
  if (!d) { effacerEnvoi(); return refuser(res, 404, MESSAGES.donIntrouvable); }
  if (!req.file) return refuser(res, 400, 'Aucun fichier');
  // Le type se lit dans les octets, jamais dans ce qu'annonce le client (ticket #17).
  let type;
  try { type = justificatifs.typeDuFichier(req.file.path); } catch (e) { effacerEnvoi(); throw e; }
  if (!type) { effacerEnvoi(); return refuser(res, 415, justificatifs.MESSAGE_REFUS); }
  const j = { id: store.uid(), nom: req.file.originalname, fichier: path.basename(req.file.path), type };
  d.justificatifs.push(j); store.save(); res.json(j);
});
api.get('/justificatifs/:donId/:jId', (req, res) => {
  const db = store.get();
  const j = parId(parId(db.dons, req.params.donId)?.justificatifs || [], req.params.jId);
  if (!j) return res.status(404).end();
  // Toujours en pièce jointe, avec le type contrôlé : ni l'extension du nom ni un type
  // annoncé avant le contrôle ne décident de la façon dont le navigateur l'interprète.
  res.download(path.join(store.UPLOAD_DIR, j.fichier), j.nom, { headers: { 'Content-Type': justificatifs.typeServi(j.type) } });
});
api.delete('/dons/:donId/justificatifs/:jId', (req, res) => {
  const db = store.get();
  const d = parId(db.dons, req.params.donId);
  if (!d) return refuser(res, 404, MESSAGES.donIntrouvable);
  const j = parId(d.justificatifs, req.params.jId);
  if (!j) return refuser(res, 404, 'Justificatif introuvable');
  d.justificatifs = d.justificatifs.filter((x) => x.id !== j.id);
  store.save();
  justificatifs.retirerFichiers(store.UPLOAD_DIR, [j]);
  res.json({ ok: true });
});

// Estimation
api.get('/estimation', anneeEnRequete(), exigerBareme, (req, res) => {
  const db = store.get();
  const annee = req.annee;
  const ex = exerciceDe(db, annee);
  const dons = db.dons.filter((d) => d.annee === annee).map((d) => ({ montant: d.montant, categorie: catDe(db, d.beneficiaireId) }));
  res.json(fiscal.estimer(dons, ex?.revenuImposable || null, annee));
});

// Récapitulatif fiscal annuel en PDF (aide à la déclaration)
api.get('/exercices/:annee/pdf', exigerBareme, async (req, res) => {
  const db = store.get();
  const annee = req.annee;
  const ex = exerciceDe(db, annee);
  const dons = donsEnrichis(db, annee);
  const estimation = fiscal.estimer(dons.map((d) => ({ montant: d.montant, categorie: catDe(db, d.beneficiaireId) })), ex?.revenuImposable || null, annee);
  try {
    await pdf.genererRecapitulatif(res, { annee, identifiant: db.utilisateur.identifiant, dons, estimation, uploadDir: store.UPLOAD_DIR });
  } catch (e) {
    console.error('Erreur génération PDF:', e);
    if (!res.headersSent) res.status(500).json({ error: 'Erreur lors de la génération du PDF' });
  }
});

// Comparatif N-1 (bénéficiaires de l'année précédente)
api.get('/rappel-n1', anneeEnRequete(), (req, res) => {
  const db = store.get();
  // Montant versé en N-1 par bénéficiaire. « Non renouvelé » se calcule à l'écran seul, sur
  // toutes les années (groupesNonRenouveles) : le serveur n'en garde pas de copie (ticket #38).
  const n1 = {};
  for (const d of db.dons.filter((x) => x.annee === req.annee - 1)) n1[d.beneficiaireId] = (n1[d.beneficiaireId] || 0) + d.montant;
  res.json(Object.entries(n1).map(([id, montantN1]) => ({ beneficiaire: benefDe(db, id), montantN1 })).filter((l) => l.beneficiaire));
});

// État de la sauvegarde (ticket #43) : relu à chaque demande, jamais gardé en mémoire —
// une archive arrivée ou disparue se voit au rendu suivant.
api.get('/sauvegarde', (req, res) => res.json(sauvegarde.etat()));

app.use('/api', api);

// ---- IHM statique -------------------------------------------------------
app.use(express.static(path.join(__dirname, 'public')));
// Mentions légales : page publique (pas d'auth requise), URL propre sans .html.
// L'année du copyright est rendue côté serveur (placeholder) — pas de <script> inline,
// pour rester compatible avec la CSP stricte (script-src 'self').
app.get('/mentions-legales', (req, res) => {
  const html = fs.readFileSync(path.join(__dirname, 'public', 'mentions-legales.html'), 'utf-8')
    .replace(/\{\{ANNEE\}\}/g, String(new Date().getFullYear())).replace(/\{\{VERSION\}\}/g, VERSION);
  res.type('html').send(html);
});
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Gestionnaire d'erreurs FINAL, le seul : le client reçoit un message, jamais la pile ni un
// chemin du serveur ; le détail va au journal (claude-config#777). Il couvre le JSON illisible
// (body-parser, 4xx) et les refus de multer (fichier trop gros : 413).
// Garde-fou : test/erreurs.test.js.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    return err.code === 'LIMIT_FILE_SIZE'
      ? res.status(413).json({ error: `Fichier trop volumineux (${RECU_MAX_MO} Mo maximum).` })
      : res.status(400).json({ error: 'Envoi de fichier invalide.' });
  }
  const statut = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (statut === 500) console.error(err);
  res.status(statut).json({ error: statut === 500 ? 'Erreur interne du serveur.' : 'Requête invalide.' });
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, '0.0.0.0', () => {
  const db = store.get();
  console.log('=================================================');
  console.log(' List-dons (prototype) démarré');
  console.log(' Local  : http://localhost:' + PORT);
  console.log(' Compte : ' + (db.utilisateur ? db.utilisateur.identifiant : '(à créer au premier accès)'));
  console.log(' Sauvegarde : ' + sauvegarde.resume());
  // Relevé seul : un reçu qu'aucun don ne désigne n'est jamais effacé sans décision (ticket #35).
  let orphelins;
  try { orphelins = justificatifs.orphelins(db, store.UPLOAD_DIR).length; } catch { orphelins = 'inconnu (dossier illisible)'; }
  console.log(' Reçus orphelins : ' + orphelins);
  console.log('=================================================');
});
