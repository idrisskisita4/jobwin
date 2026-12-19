// Tests du calcul des résultats affichés par test-avis.html (tests/avis/metriques.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../avis/metriques.js');
const corpus = require('../avis/corpus.json');

const D = 'Démontré', ND = 'Non démontré', NE = 'Non évalué';
const USAGE = { input_tokens: 1500, output_tokens: 600, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

// Un passage « parfait » : la grille de référence, citations vérifiées.
function passageParfait(e, n) {
  const criteres = e.criteres.map(nom => {
    const ref = e.reference.criteres[nom];
    return { nom, statut: ref.statut, citation: ref.citation, citation_verifiee: ref.statut !== NE, retrograde: false };
  });
  const evalues = criteres.filter(c => c.statut !== NE).length;
  return {
    id: e.id, passage: n, ok: true, modele: 'claude-haiku-4-5-20251001', usage: USAGE,
    analyse: { avis: e.reference.avis, phrase: 'x', criteres, reserves: [], miroir: [],
      controles: { citations_demandees: evalues, citations_verifiees: evalues, retrogrades: 0, statuts_invalides: 0, criteres_manquants: 0 } }
  };
}
const toutParfait = nb => M.planifier(corpus, nb).map(p => passageParfait(corpus.entretiens.find(e => e.id === p.id), p.passage));

test('planifier : passage 1 des 12 entretiens, puis passage 2…', () => {
  const plan = M.planifier(corpus, 5);
  assert.equal(plan.length, 60);
  assert.deepEqual(plan.slice(0, 12).map(p => p.passage), Array(12).fill(1));
  assert.equal(plan[12].id, 'E01');
  assert.equal(plan[12].passage, 2);
});

test('requete : envoie l\'entretien, jamais la grille de référence', () => {
  for (const e of corpus.entretiens) {
    const r = M.requete(e);
    assert.ok(!('reference' in r));
    assert.ok(!JSON.stringify(r).includes('"statut"'));
    assert.deepEqual(r.criteres, e.criteres);
  }
});

test('5 passages parfaits : tous les seuils atteints', () => {
  const r = M.calculer(corpus, toutParfait(5));
  assert.equal(r.reussi, true);
  assert.equal(r.totaux.analyses_reussies, 60);
  assert.equal(r.totaux.avis_stables, 12);
  for (const k of ['avis_stables', 'accord_statuts', 'citations_verifiees', 'justesse_statuts', 'justesse_avis', 'non_evalues_respectes']) {
    assert.equal(r.taux[k], 1, k);
  }
  assert.equal(r.totaux.erreurs_graves, 0);
  // 60 analyses × (1 500 × 1 $ + 600 × 5 $) / 1 000 000 = 0,27 $
  assert.ok(Math.abs(r.totaux.cout - 0.27) < 1e-9, String(r.totaux.cout));
});

test('un seul passage : stabilité « à mesurer », le reste atteint', () => {
  const r = M.calculer(corpus, toutParfait(1));
  assert.equal(r.verdicts.avis_stables, null);
  assert.equal(r.verdicts.justesse_statuts, true);
  assert.equal(r.reussi, null);
});

test('erreur grave, avis instable et sujet non abordé noté : détectés', () => {
  const passages = toutParfait(5);
  // E01, passage 3 : « Conseil client » noté « Non démontré » au lieu de « Démontré ».
  const p = passages.find(x => x.id === 'E01' && x.passage === 3);
  p.analyse.criteres[0].statut = ND;
  p.analyse.avis = 'À approfondir';
  // E08, passage 2 : « Sécurité », jamais abordée, notée « Non démontré ».
  const q = passages.find(x => x.id === 'E08' && x.passage === 2);
  q.analyse.criteres[1].statut = ND;
  const r = M.calculer(corpus, passages);
  assert.equal(r.totaux.erreurs_graves, 1);
  assert.equal(r.verdicts.erreurs_graves, false);
  assert.equal(r.totaux.avis_stables, 11);
  assert.equal(r.verdicts.avis_stables, false);
  assert.equal(r.totaux.ne_vers_non_demontre, 1);
  assert.equal(r.verdicts.non_evalues_respectes, false);
  assert.equal(r.reussi, false);
  const e01 = r.entretiens.find(e => e.id === 'E01');
  assert.equal(e01.criteres[0].stable, false);
  assert.equal(e01.criteres[0].graves, 1);
  // 240 statuts, 2 faux : justesse 238 / 240 > 90 %
  assert.equal(r.totaux.statuts_total, 240);
  assert.equal(r.taux.justesse_statuts, 238 / 240);
  assert.equal(r.verdicts.justesse_statuts, true);
});

test('« Démontré » sans citation vérifiée et citations retirées : comptés', () => {
  const passages = toutParfait(2);
  const p = passages.find(x => x.id === 'E11' && x.passage === 1);
  p.analyse.criteres[2].citation_verifiee = false;
  p.analyse.controles.citations_verifiees -= 1;
  const r = M.calculer(corpus, passages);
  assert.equal(r.totaux.demontres_sans_citation, 1);
  assert.equal(r.verdicts.demontres_sans_citation, false);
  assert.equal(r.verdicts.citations_verifiees, false);
});

test('analyses en échec : comptées à part, sans fausser les taux', () => {
  const passages = toutParfait(2);
  passages.push({ id: 'E04', passage: 3, ok: false, erreur: 'Analyse impossible' });
  const r = M.calculer(corpus, passages);
  assert.equal(r.totaux.analyses_echouees, 1);
  assert.equal(r.totaux.analyses_reussies, 24);
  assert.equal(r.reussi, true);
  assert.equal(r.entretiens.find(e => e.id === 'E04').echecs, 1);
});

test('aucun passage : rien à conclure, pas de division par zéro', () => {
  const r = M.calculer(corpus, []);
  assert.equal(r.reussi, null);
  assert.equal(r.taux.justesse_statuts, null);
  assert.equal(r.totaux.cout, 0);
});

test('coût : tarifs Claude Haiku 4.5', () => {
  assert.equal(M.coutDollars({ input_tokens: 1e6 }), 1);
  assert.equal(M.coutDollars({ output_tokens: 1e6 }), 5);
  assert.equal(M.coutDollars({ cache_read_input_tokens: 1e6 }), 0.1);
  assert.equal(M.coutDollars({ cache_creation_input_tokens: 1e6 }), 1.25);
  assert.equal(M.coutDollars(null), 0);
});

test('CSV pour Excel : en-tête, une ligne par critère et par passage, cellules protégées', () => {
  const passages = toutParfait(1);
  passages[0].analyse.criteres[0].citation = 'texte ; avec "guillemets"';
  passages.push({ id: 'E02', passage: 2, ok: false, erreur: 'Erreur 502' });
  const csv = M.versCsv(corpus, passages);
  assert.ok(csv.startsWith('\ufeffentretien;cas;passage;'));
  const lignes = csv.trim().split('\r\n');
  assert.equal(lignes.length, 1 + 48 + 1);
  assert.ok(lignes.some(l => l.includes('"texte ; avec ""guillemets"""')));
  assert.ok(lignes.some(l => l.startsWith('E02;') && l.endsWith('Erreur 502')));
});
