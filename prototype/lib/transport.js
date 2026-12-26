'use strict';
/**
 * Transport : HTTPS seul, par le Caddy `tls internal` du projet Compose ; le port HTTP du réseau
 * local ne fait que rediriger, dans Caddy (deploy/Caddyfile, tickets #48 et #79,
 * claude-config#778). Ce module, et lui seul, décide quel pair est un proxy de confiance et
 * quand envoyer HSTS. Garde-fou : test/transport.test.js.
 *
 * `trust proxy` est borné à l'adresse du proxy désigné par LISTDONS_PROXY (nom du service
 * Compose, résolu par le DNS du réseau `listdons_net`, ou une IP) : un client qui joindrait
 * directement l'application et forgerait X-Forwarded-For ou -Proto ne change ni req.ip
 * (limitation de débit, claude-config#776) ni req.secure. Faire confiance au sous-réseau entier
 * serait faux : la passerelle du réseau Docker, par où arrive l'hôte, en fait partie.
 *
 * L'adresse du proxy se relit périodiquement (un conteneur recréé change d'IP). Tant qu'elle
 * n'est pas connue, AUCUN pair n'est cru : les requêtes HTTPS sont vues comme HTTP (pas de
 * HSTS) et l'IP limitée est celle du proxy — plus strict, jamais contournable. La session n'en
 * dépend pas : son cookie est toujours `Secure` (lib/auth.js).
 */
const dns = require('dns');

const INTERVALLE_MS = 30 * 1000;
// Un an : la durée usuelle ; sans includeSubDomains ni preload, le foyer n'engage que cet hôte.
const HSTS = 'max-age=31536000';

/** Adresse telle que la socket la rend (« ::ffff:a.b.c.d » sur une socket double pile) → forme simple. */
const normaliser = (adresse) => String(adresse || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');

const resoudreParDns = async (hote) => (await dns.promises.lookup(hote, { all: true })).map((a) => a.address);

/**
 * confianceProxy(hote, { resoudre, intervalleMs }) → { confiance(adresse), actualiser(), arreter() }
 * `confiance` se passe à `app.set('trust proxy', …)`. Sans `hote`, rien n'est cru.
 */
function confianceProxy(hote, { resoudre = resoudreParDns, intervalleMs = INTERVALLE_MS } = {}) {
  let adresses = new Set();
  let derniereErreur = null;
  async function actualiser() {
    if (!hote) return;
    try {
      const avant = [...adresses].join(', ');
      adresses = new Set((await resoudre(hote)).map(normaliser));
      // Au démarrage du projet, `caddy` démarre après l'application : sa résolution se dit au journal.
      if ([...adresses].join(', ') !== avant) console.log(`Proxy de confiance ${hote} → ${[...adresses].join(', ')}`);
      derniereErreur = null;
    } catch (e) {
      adresses = new Set();
      // Une fois par panne, pas à chaque relecture : le journal reste lisible.
      if (derniereErreur !== e.message) console.error(`Proxy ${hote} introuvable (${e.message}) : HTTPS vu comme HTTP jusqu'à sa résolution.`);
      derniereErreur = e.message;
    }
  }
  const minuterie = hote && intervalleMs > 0 ? setInterval(actualiser, intervalleMs) : null;
  if (minuterie) minuterie.unref();
  return {
    confiance: (adresse) => adresses.has(normaliser(adresse)),
    /** Une ligne pour le journal de démarrage (post-check du déploiement). */
    resume: () => (!hote ? 'aucun (HTTP seul)' : adresses.size ? `${hote} → ${[...adresses].join(', ')}` : `${hote} introuvable — HTTPS vu comme HTTP`),
    actualiser,
    arreter: () => minuterie && clearInterval(minuterie),
  };
}

/**
 * HSTS sur le seul chemin HTTPS, et seulement si `actif` (LISTDONS_HSTS=1). Éteint en production,
 * et à laisser éteint : la raison est écrite dans deploy/README.md, « HSTS » (ticket #79).
 */
const hsts = (actif) => (req, res, next) => {
  if (actif && req.secure) res.setHeader('Strict-Transport-Security', HSTS);
  next();
};

/**
 * Branche le transport sur l'application Express. Rend { pret, resume } : `pret`, la première
 * résolution du proxy (le serveur l'attend avant d'écouter) ; `resume()`, la ligne du journal.
 */
function brancherTransport(app, env = process.env) {
  const proxy = confianceProxy(env.LISTDONS_PROXY || '');
  const actif = env.LISTDONS_HSTS === '1';
  app.set('trust proxy', proxy.confiance);
  app.use(hsts(actif));
  return { pret: proxy.actualiser(), resume: () => `proxy de confiance ${proxy.resume()} ; HSTS ${actif ? 'actif' : 'éteint'}` };
}

module.exports = { brancherTransport, confianceProxy, hsts, normaliser };
