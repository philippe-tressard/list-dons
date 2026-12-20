'use strict';
/**
 * Simule un fichier d'un AUTRE propriétaire, ce qu'un test ne fabrique pas sans root : son
 * `chmod` échoue (EPERM). Le fichier est désigné par son nom. Deux usages :
 * - `refuserChmod(nom)` dans le processus du test, qui rend de quoi rétablir `chmod` ;
 * - préchargé dans un serveur lancé à part (`--require`), avec le nom dans
 *   LISTDONS_TEST_CHMOD_REFUSE.
 * Ticket #80.
 */
const fs = require('fs');
const path = require('path');

function refuserChmod(nom) {
  const chmod = fs.chmodSync;
  fs.chmodSync = (f, m) => {
    if (path.basename(String(f)) !== nom) return chmod(f, m);
    const e = new Error(`EPERM: operation not permitted, chmod '${f}'`);
    e.code = 'EPERM';
    throw e;
  };
  return () => { fs.chmodSync = chmod; };
}

if (process.env.LISTDONS_TEST_CHMOD_REFUSE) refuserChmod(process.env.LISTDONS_TEST_CHMOD_REFUSE);

module.exports = { refuserChmod };
