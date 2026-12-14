'use strict';
/**
 * Essai de restauration (ticket #43) : le dossier `dossier`, extrait d'une archive de
 * sauvegarde, rendrait-il une instance utilisable ?
 *  - la base se lit en entier (JSON.parse strict : le filet `.bak` de store.load() n'est
 *    PAS essayé — une archive dont la base est cassée est une archive cassée) ;
 *  - elle porte le compte du foyer et chacune des collections de la base vide ;
 *  - chaque reçu qu'elle désigne est présent dans le dossier des reçus.
 *
 * Lancé chaque nuit par `deploy/backup-listdons.sh`, dans un conteneur jetable sans
 * réseau, sur une extraction temporaire : jamais sur le volume de l'instance.
 *
 *     node lib/restauration.js <dossier extrait>   → 0 OK · 1 KO · 2 usage
 *
 * La sortie dit des comptes, jamais un nom, un montant ni un contenu.
 */
const fs = require('fs');
const path = require('path');
const { FICHIER_BASE, DOSSIER_RECUS, BASE_VIDE } = require('./store');

const ko = (raison) => ({ ok: false, raison });

function examiner(dossier) {
  let texte;
  try { texte = fs.readFileSync(path.join(dossier, FICHIER_BASE), 'utf-8'); } catch { return ko(`base ${FICHIER_BASE} absente`); }
  let db;
  try { db = JSON.parse(texte); } catch { return ko(`base ${FICHIER_BASE} illisible (JSON invalide)`); }
  if (!db || typeof db !== 'object' || Array.isArray(db)) return ko(`base ${FICHIER_BASE} sans objet racine`);
  if (!db.utilisateur || typeof db.utilisateur !== 'object') return ko('base sans compte du foyer');
  const manquantes = Object.keys(BASE_VIDE).filter((k) => Array.isArray(BASE_VIDE[k]) && !Array.isArray(db[k]));
  if (manquantes.length) return ko('collection absente ou invalide : ' + manquantes.join(', '));

  // Un nom de reçu se lit dans le dossier des reçus, et nulle part ailleurs.
  const recus = db.dons.flatMap((d) => (d && Array.isArray(d.justificatifs) ? d.justificatifs : []));
  const absents = recus.filter((j) => {
    const nom = j && typeof j.fichier === 'string' ? path.basename(j.fichier) : '';
    try { return !nom || !fs.statSync(path.join(dossier, DOSSIER_RECUS, nom)).isFile(); } catch { return true; }
  }).length;
  if (absents) return ko(`${absents} reçu(s) désigné(s) par la base introuvable(s) sur ${recus.length}`);
  return { ok: true, dons: db.dons.length, recus: recus.length };
}

if (require.main === module) {
  const dossier = process.argv[2];
  if (!dossier) { console.error('usage : node lib/restauration.js <dossier extrait d’une archive>'); process.exit(2); }
  const r = examiner(dossier);
  console.log(r.ok ? `restauration OK : base lue, ${r.dons} don(s), ${r.recus} reçu(s) présent(s)` : `restauration KO : ${r.raison}`);
  process.exit(r.ok ? 0 : 1);
}

module.exports = { examiner };
