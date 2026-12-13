'use strict';
/**
 * Récapitulatif PDF : un reçu s'annexe selon ses OCTETS, jamais selon son nom ni le type
 * annoncé — lib/justificatifs.js est la seule porte qui décide du type (ticket #32).
 * Images de test : un pixel, fabriqué pour l'occasion (test/fixtures).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PDFDocument, PDFName, PDFDict } = require('pdf-lib');
const { demarrer, connecter, utilisateurDeTest } = require('./aide-serveur');

const PNG = fs.readFileSync(path.join(__dirname, 'fixtures', 'pixel.png'));
const JPEG = fs.readFileSync(path.join(__dirname, 'fixtures', 'pixel.jpg'));

let srv, cookie;
test.before(async () => {
  srv = await demarrer({
    utilisateur: utilisateurDeTest(),
    exercices: [{ annee: 2025, revenuImposable: null, statut: 'en_cours' }],
    beneficiaires: [{ id: 'b1', nom: 'Association Alpha', identifiant: '', categorie: 'ir_general', habiliteRecu: true, notes: '', indicateurSuivi: 'neutre', archive: false }],
    appreciations: [],
    dons: [{ id: 'd1', annee: 2025, beneficiaireId: 'b1', date: '2025-03-01', montant: 5000, moyen: 'CB', numeroRecu: '', note: '', recurrentId: null,
      justificatifs: [
        // Nom et type qui mentent ou se contredisent : seuls les octets doivent compter.
        { id: 'j1', nom: 'recu.pdf', fichier: 'f-png', type: 'image/png' },
        { id: 'j2', nom: 'photo.png', fichier: 'f-jpeg', type: 'image/jpeg' },
        // Reçu d'avant le contrôle des octets (v0.1.6) : type annoncé faux.
        { id: 'j3', nom: 'ancien.pdf', fichier: 'f-ancien', type: 'application/pdf' },
        // Pièce illisible (chemin qui désigne un dossier) : elle ne casse pas tout le récapitulatif.
        { id: 'j4', nom: 'perdu.pdf', fichier: '.', type: 'application/pdf' },
      ] }],
    recurrents: [],
  }, { 'f-png': PNG, 'f-jpeg': JPEG, 'f-ancien': JPEG });
  cookie = await connecter(srv);
});
test.after(() => srv?.arreter());

/** Nombre d'images incrustées dans les pages du PDF. */
function imagesDe(doc) {
  let n = 0;
  for (const page of doc.getPages()) {
    const xo = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xo) continue;
    for (const [, ref] of xo.entries()) {
      const obj = doc.context.lookup(ref);
      if (obj?.dict?.get(PDFName.of('Subtype'))?.toString() === '/Image') n++;
    }
  }
  return n;
}

test('un PNG nommé .pdf, un JPEG nommé .png et un ancien reçu au type faux s’annexent comme images', async () => {
  const r = await fetch(srv.url + '/api/exercices/2025/pdf', { headers: { cookie } });
  assert.strictEqual(r.status, 200, srv.journal());
  const doc = await PDFDocument.load(Buffer.from(await r.arrayBuffer()));
  assert.strictEqual(imagesDe(doc), 3, 'les trois reçus doivent être incrustés');
});

test('lib/pdf.js ne décide d’aucun type par le nom du fichier', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'pdf.js'), 'utf-8');
  assert.doesNotMatch(source, /\.test\(\s*j\.nom|exec\(\s*j\.nom/, 'j.nom lu par une expression régulière');
  assert.doesNotMatch(source, /\.test\(\s*j\.type|exec\(\s*j\.type/, 'j.type deviné par une expression régulière');
});
