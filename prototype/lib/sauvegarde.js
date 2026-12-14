'use strict';
/**
 * État de la sauvegarde, tel que l'application peut le constater (ticket #43) : la plus
 * récente archive du dossier des sauvegardes, monté en LECTURE SEULE dans le conteneur.
 * Le serveur liste ce dossier et lit des dates ; il n'ouvre jamais une archive.
 *
 * Seconde écriture d'une règle de `deploy/backup-listdons.sh` (`--verifier`) : MOTIF et
 * MAX_HEURES y font foi. `test/sauvegarde.test.js` compare les deux verdicts sur les
 * mêmes dossiers et échoue si l'une des deux constantes diverge.
 * Écart déclaré : le script relit l'archive par `tar` et la restaure à l'essai,
 * l'application non. Une archive qui échoue l'un ou l'autre est renommée `.invalide`,
 * donc hors motif.
 *
 * La copie hors du nœud : le script écrit ce qu'elle a donné dans ETAT_COPIE (« ok … »,
 * « ko … », « non_configuree »), daté par le fichier. Même règle que `verifier_copie`.
 */
const fs = require('fs');
const path = require('path');

const MOTIF = 'listdons-*.tar.gz';
const MAX_HEURES = 26;
const ETAT_COPIE = 'copie-hors-noeud.etat';
// Ce que la route peut répondre. L'écran (public/sauvegarde.js) donne ses mots à chacun.
const STATUTS = ['a_jour', 'perimee', 'aucune', 'inconnue'];
const STATUTS_COPIE = ['faite', 'echec', 'non_configuree', 'perimee', 'inconnue'];

const NOM_ARCHIVE = new RegExp('^' + MOTIF.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');

/**
 * Décision pure. `entrees` : [{ nom, fichier, modifieLe }] (secondes) ; `maintenant` en
 * secondes. Un âge négatif (horloge fausse) n'est pas un âge : inconnu, jamais « à jour ».
 */
function juger(entrees, maintenant) {
  const archives = entrees.filter((e) => e.fichier && NOM_ARCHIVE.test(e.nom));
  if (!archives.length) return { statut: 'aucune' };
  const faiteLe = Math.max(...archives.map((e) => e.modifieLe));
  const age = maintenant - faiteLe;
  if (!Number.isFinite(age) || age < 0) return { statut: 'inconnue', raison: 'horloge' };
  return { statut: age > MAX_HEURES * 3600 ? 'perimee' : 'a_jour', faiteLe, age, seuilHeures: MAX_HEURES };
}

/**
 * Décision pure sur la copie hors du nœud. `ligne` : première ligne de ETAT_COPIE, ou null
 * s'il manque ; `modifieLe` : sa date, en secondes. Seule la tentative de la nuit compte.
 */
function jugerCopie(ligne, modifieLe, maintenant) {
  if (ligne === null) return { statut: 'inconnue', raison: 'jamais_tentee' };
  const age = maintenant - modifieLe;
  if (!Number.isFinite(age) || age < 0) return { statut: 'inconnue', raison: 'horloge' };
  if (age > MAX_HEURES * 3600) return { statut: 'perimee', faiteLe: modifieLe };
  if (ligne.startsWith('ok ')) return { statut: 'faite', faiteLe: modifieLe };
  if (ligne.startsWith('ko ')) return { statut: 'echec', faiteLe: modifieLe };
  if (ligne === 'non_configuree') return { statut: 'non_configuree' };
  return { statut: 'inconnue', raison: 'illisible' };
}

function lireCopie(dossier, maintenant) {
  const fichier = path.join(dossier, ETAT_COPIE);
  let texte;
  try { texte = fs.readFileSync(fichier, 'utf-8'); } catch (e) {
    return e.code === 'ENOENT' ? jugerCopie(null, 0, maintenant) : { statut: 'inconnue', raison: 'illisible' };
  }
  return jugerCopie(texte.split('\n')[0].trim(), Math.floor(fs.statSync(fichier).mtimeMs / 1000), maintenant);
}

/** L'état du dossier `dossier`. Absent, illisible ou non déclaré : inconnu, jamais un vert. */
function etat(dossier = process.env.LISTDONS_BACKUP_DIR, maintenant = Math.floor(Date.now() / 1000)) {
  if (!dossier) return { statut: 'inconnue', raison: 'non_declare' };
  let entrees;
  try {
    entrees = fs.readdirSync(dossier, { withFileTypes: true })
      .filter((d) => NOM_ARCHIVE.test(d.name))
      .map((d) => ({ nom: d.name, fichier: d.isFile(), modifieLe: Math.floor(fs.statSync(path.join(dossier, d.name)).mtimeMs / 1000) }));
  } catch {
    return { statut: 'inconnue', raison: 'illisible' };
  }
  return { ...juger(entrees, maintenant), copie: lireCopie(dossier, maintenant) };
}

/** Une ligne pour le journal du serveur : ce qu'il voit au démarrage, sans chemin ni nom. */
function resume(e = etat()) {
  return resumeArchive(e) + ' ; copie hors du nœud : ' + resumeCopie(e.copie);
}
function resumeArchive(e) {
  const heures = (s) => Math.floor(s / 3600) + ' h';
  switch (e.statut) {
    case 'a_jour': return `à jour — dernière archive il y a ${heures(e.age)} (seuil ${e.seuilHeures} h)`;
    case 'perimee': return `périmée — dernière archive il y a ${heures(e.age)} (seuil ${e.seuilHeures} h)`;
    case 'aucune': return 'aucune archive dans le dossier des sauvegardes';
    default: return `état inconnu (${e.raison})`;
  }
}
const resumeCopie = (c) => (c ? c.statut + (c.raison ? ` (${c.raison})` : '') : 'inconnue');

module.exports = { MOTIF, MAX_HEURES, ETAT_COPIE, STATUTS, STATUTS_COPIE, juger, jugerCopie, etat, resume };
