'use strict';
// List-dons — état de la sauvegarde à l'écran (ticket #43) : un bandeau sur tous les
// onglets dès qu'elle n'est pas à jour, et une carte permanente dans Paramètres.
// Le serveur juge (lib/sauvegarde.js) ; ici, seulement les mots. Les deux rendus les
// tirent de messageSauvegarde() : ils ne peuvent pas dire deux choses différentes.

// Premier format de date et d'heure de l'application : à reprendre, pas à réécrire.
const fmtDateHeure = (secondes) => new Date(secondes * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
function fmtIlYA(secondes) {
  const h = Math.floor(secondes / 3600);
  if (h < 1) return 'il y a moins d’une heure';
  return h < 48 ? `il y a ${h} h` : `il y a ${Math.floor(h / 24)} jours`;
}

const UN_SEUL_EXEMPLAIRE = 'vos données n’existent qu’en un seul exemplaire.';
const RAISONS_INCONNUE = {
  non_declare: 'Aucun dossier de sauvegardes n’est déclaré à l’application.',
  illisible: 'L’application ne peut pas lire le dossier des sauvegardes.',
  horloge: 'La dernière archive est datée du futur : l’horloge du serveur est à vérifier.',
  requete: 'L’application n’a pas pu demander l’état de la sauvegarde au serveur.',
};

// La copie hors du serveur, quand l'archive de la nuit est là : chaque état qui n'est pas
// « faite » alerte, avec ce qu'il veut dire pour les données.
const SEUL_SERVEUR = 'une panne du serveur emporterait vos données avec leurs archives.';
const MOTS_COPIE = {
  echec: ['Copie hors du serveur en échec', 'la copie de cette nuit sur une seconde machine a échoué : ' + SEUL_SERVEUR],
  perimee: ['Copie hors du serveur en retard', 'aucune copie sur une seconde machine n’a été faite cette nuit : ' + SEUL_SERVEUR],
  non_configuree: ['Aucune copie hors du serveur', 'les archives ne sont gardées que sur le serveur : ' + SEUL_SERVEUR],
};

// messageSauvegarde(réponse de /api/sauvegarde) → { alerte, titre, detail }.
// Tout ce qui n'est pas un « à jour » complet — archive de la nuit ET copie hors du serveur
// — alerte ; un statut que cet écran ne connaît pas, ou une réponse vide, se montre comme
// un état inconnu — un repli qui se voit.
function messageSauvegarde(e) {
  const datee = e && Number.isFinite(e.faiteLe) && Number.isFinite(e.age);
  const quand = datee ? `${fmtDateHeure(e.faiteLe)} (${fmtIlYA(e.age)})` : '';
  if (datee && e.statut === 'a_jour') {
    const copie = e.copie && e.copie.statut;
    if (copie === 'faite') return { alerte: false, titre: 'Sauvegarde à jour', detail: `Dernière sauvegarde le ${quand}, éprouvée et copiée hors du serveur.` };
    const [titre, suite] = MOTS_COPIE[copie] || ['Copie hors du serveur : état inconnu', 'rien ne prouve qu’une copie existe hors du serveur.'];
    return { alerte: true, titre, detail: `Dernière sauvegarde le ${quand}, mais ${suite}` };
  }
  if (datee && e.statut === 'perimee') {
    return { alerte: true, titre: 'Sauvegarde en retard', detail: `La dernière date du ${quand} : ce que vous avez saisi depuis n’existe qu’en un seul exemplaire.` };
  }
  if (e && e.statut === 'aucune') return { alerte: true, titre: 'Aucune sauvegarde', detail: 'Aucune archive n’a été trouvée : ' + UN_SEUL_EXEMPLAIRE };
  const raison = (e && RAISONS_INCONNUE[e.raison]) || 'L’état de la sauvegarde n’a pas pu être lu.';
  return { alerte: true, titre: 'Sauvegarde : état inconnu', detail: raison + ' Rien ne prouve que vos données sont sauvegardées.' };
}

// Une lecture par rendu de page : le bandeau la demande, la carte des Paramètres la reprend.
// Ne rejette jamais : une requête en échec est elle-même un état inconnu, affiché.
let sauvegardeLue = null;
function etatSauvegarde(relire) {
  if (relire || !sauvegardeLue) sauvegardeLue = api('GET', '/sauvegarde').catch(() => ({ statut: 'inconnue', raison: 'requete' }));
  return sauvegardeLue;
}

// Bandeau : rien quand la sauvegarde est à jour. Pas de bouton de fermeture — c'est le
// seul endroit où une sauvegarde en panne se voit sans aller sur le serveur.
function afficherBandeauSauvegarde() {
  etatSauvegarde(true).then((e) => {
    const zone = document.getElementById('bandeau-sauvegarde');
    if (!zone) return; // l'écran a changé pendant la requête (déconnexion)
    const m = messageSauvegarde(e);
    zone.replaceChildren();
    if (!m.alerte) return;
    const bloc = document.createElement('div');
    bloc.className = 'alert alert-error';
    bloc.setAttribute('role', 'status');
    const titre = document.createElement('strong');
    titre.textContent = '⚠️ ' + m.titre + '. ';
    bloc.append(titre, m.detail + ' Détail dans l’onglet Paramètres.');
    zone.append(bloc);
  }).catch((err) => console.error('Bandeau de sauvegarde :', err));
}

// Carte des Paramètres : l'état se lit aussi quand tout va bien, sinon un dossier non
// monté et une sauvegarde saine donneraient le même écran.
function carteSauvegarde(e) {
  const m = messageSauvegarde(e);
  const seuil = e && Number.isFinite(e.seuilHeures) ? `de moins de ${e.seuilHeures} h ` : '';
  return `
    <div class="card">
      <h2>Sauvegarde</h2>
      ${m.alerte
    ? `<div class="alert alert-error" role="status"><strong>⚠️ ${esc(m.titre)}.</strong> ${esc(m.detail)}</div>`
    : `<p>✅ ${esc(m.detail)}</p>`}
      <p class="muted">Chaque nuit, la base et les reçus sont archivés sur le serveur ; l’archive est restaurée à l’essai (base lisible, reçus présents) avant d’être gardée, puis copiée sur une seconde machine. Cet écran constate qu’une archive ${seuil}existe et que sa copie a été faite.</p>
      ${m.alerte ? '<p class="muted">Sur le serveur, <code>bash ~/list-dons/deploy/backup-listdons.sh --verifier</code> dit ce qui manque ; la tâche planifiée est décrite dans <code>deploy/README.md</code>, « Sauvegarde ».</p>' : ''}
    </div>`;
}

// Chargé par le navigateur comme un script simple ; exporté pour les tests (node).
if (typeof module !== 'undefined') module.exports = { messageSauvegarde };
