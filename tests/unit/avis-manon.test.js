// Tests hors ligne de netlify/functions/avis-manon.js (aucun appel réel à l'IA).
// Lancer : node --test tests/unit/
const test = require('node:test');
const assert = require('node:assert/strict');
const { _test: A, handler } = require('../../netlify/functions/avis-manon.js');
const corpus = require('../avis/corpus.json');

const D = 'Démontré', P = 'Partiel', ND = 'Non démontré', NE = 'Non évalué';
const repliques = e => e.transcription.filter(r => r.role === 'candidat').map(r => r.texte);
const entree = e => { const v = A.validerEntree(e); assert.ok(v.ok, v.erreur); return v.entree; };
// Réponse « parfaite » d'une IA qui suivrait exactement la grille de référence.
const brutParfait = e => ({
  phrase: 'Avis de test.',
  criteres: e.criteres.map(nom => ({ nom, statut: e.reference.criteres[nom].statut, citation: e.reference.criteres[nom].citation, explication: 'test' })),
  reserves: [], miroir: []
});

test('normaliser : casse, apostrophes, guillemets, ponctuation, espaces insécables', () => {
  assert.equal(A.normaliser('  L’équipe,  «super» !  '), "l'équipe super");
  assert.equal(A.normaliser('Je sais pas. Je verrai…'), 'je sais pas je verrai');
  assert.equal(A.normaliser('20\u00a0%'), '20 %');
  assert.equal(A.normaliser(null), '');
});

test('citationTrouvee : mot à mot, dans une seule réplique, au moins 2 mots', () => {
  const r = ['Je souris.', "J'ai fait l’échange tout de suite.", 'Je sais pas.', 'Je verrai.'];
  assert.equal(A.citationTrouvee('Je souris', r), true);
  assert.equal(A.citationTrouvee("j'ai fait l'échange", r), true);          // apostrophe droite ou courbe
  assert.equal(A.citationTrouvee('souris', r), false);                       // un seul mot
  assert.equal(A.citationTrouvee('Je sais pas. Je verrai', r), false);       // à cheval sur deux répliques
  assert.equal(A.citationTrouvee('Je sais … verrai', r), false);             // coupure
  assert.equal(A.citationTrouvee("J'ai fait l'échange très vite", r), false); // mots changés
  assert.equal(A.citationTrouvee('', r), false);
});

test('statutCanonique : accents, féminin, casse, tiret ; refuse le reste', () => {
  for (const [entreeTxt, attendu] of [['Démontré', D], ['démontrée', D], ['DEMONTRE', D], ['Partiel', P], ['partielle', P],
    ['Non démontré', ND], ['non-démontrée', ND], ['Non évalué', NE], ['non évaluée', NE]]) {
    assert.equal(A.statutCanonique(entreeTxt), attendu, entreeTxt);
  }
  for (const faux of ['Excellent', '', null, 'Démontré partiellement']) assert.equal(A.statutCanonique(faux), null, String(faux));
});

test('calculerAvis : règles de base', () => {
  assert.equal(A.calculerAvis([]), 'À approfondir');
  assert.equal(A.calculerAvis([D, NE, NE, NE]), 'À approfondir');        // moins de 2 critères évalués
  assert.equal(A.calculerAvis([D, D, D, D]), 'Retenue pour la suite');
  assert.equal(A.calculerAvis([D, D, D, P]), 'Retenue pour la suite');   // 75 % démontrés, aucun « non démontré »
  assert.equal(A.calculerAvis([D, D, D, ND]), 'À approfondir');          // un « non démontré » empêche « retenue »
  assert.equal(A.calculerAvis([ND, ND, P, D]), 'Pas retenue');           // 50 % de « non démontré »
  assert.equal(A.calculerAvis([D, D, P, NE]), 'À approfondir');          // 67 % démontrés
});

test('corpus : 12 entretiens, grille complète et cohérente', () => {
  assert.equal(corpus.entretiens.length, 12);
  const ids = new Set();
  for (const e of corpus.entretiens) {
    assert.ok(!ids.has(e.id), 'identifiant en double ' + e.id); ids.add(e.id);
    assert.deepEqual(Object.keys(e.reference.criteres), e.criteres, e.id + ' : critères de la grille = critères envoyés');
    assert.ok(A.AVIS.includes(e.reference.avis), e.id + ' : avis attendu connu');
    for (const nom of e.criteres) {
      const ref = e.reference.criteres[nom];
      assert.ok(A.STATUTS.includes(ref.statut), e.id + ' ' + nom + ' : statut connu');
      if (ref.statut === NE) assert.equal(ref.citation, '', e.id + ' ' + nom + ' : pas de citation pour un sujet non abordé');
      else assert.ok(A.citationTrouvee(ref.citation, repliques(e)), e.id + ' ' + nom + ' : citation de référence introuvable mot à mot');
    }
  }
});

test('corpus : l\'avis attendu est bien celui que donne la règle, pour les 12 grilles', () => {
  for (const e of corpus.entretiens) {
    const statuts = e.criteres.map(n => e.reference.criteres[n].statut);
    assert.equal(A.calculerAvis(statuts), e.reference.avis, e.id);
  }
});

test('corpus : chaque entretien passe la validation de la fonction', () => {
  for (const e of corpus.entretiens) {
    const v = A.validerEntree(e);
    assert.ok(v.ok, e.id + ' : ' + v.erreur);
    assert.equal(v.entree.transcription.length, e.transcription.length);
  }
});

test('lireJson : retire les balises de code et le texte autour', () => {
  assert.deepEqual(A.lireJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(A.lireJson('Voici : {"a":{"b":2}} fin.'), { a: { b: 2 } });
  assert.throws(() => A.lireJson('aucun JSON'));
});

test('validerEntree : refuse les entrées incomplètes', () => {
  const base = { poste: 'Vendeur', criteres: ['Conseil'], transcription: [{ role: 'recruteur', texte: 'Bonjour' }, { role: 'candidat', texte: 'Bonjour madame' }] };
  assert.ok(A.validerEntree(base).ok);
  assert.equal(A.validerEntree({ ...base, poste: '' }).ok, false);
  assert.equal(A.validerEntree({ ...base, criteres: [] }).ok, false);
  assert.equal(A.validerEntree({ ...base, criteres: Array(9).fill('x') }).ok, false);
  assert.equal(A.validerEntree({ ...base, transcription: [base.transcription[0], base.transcription[0]] }).ok, false); // aucun candidat
  assert.equal(A.validerEntree({ ...base, transcription: [base.transcription[0], { role: 'coach', texte: 'x' }] }).ok, false);
  assert.equal(A.validerEntree(null).ok, false);
  const long = A.validerEntree({ ...base, transcription: [base.transcription[0], { role: 'candidat', texte: 'a'.repeat(5000) }] });
  assert.equal(long.entree.transcription[1].texte.length, 2500);
  assert.equal(long.entree.contrat, 'cdi');           // valeur par défaut
  assert.equal(long.entree.recruteur, 'Manon');
});

test('verifierAnalyse : une IA qui suit la grille obtient exactement la grille, sur les 12 entretiens', () => {
  for (const e of corpus.entretiens) {
    const r = A.verifierAnalyse(brutParfait(e), entree(e));
    assert.deepEqual(r.criteres.map(c => c.statut), e.criteres.map(n => e.reference.criteres[n].statut), e.id);
    assert.equal(r.avis, e.reference.avis, e.id);
    const evalues = e.criteres.filter(n => e.reference.criteres[n].statut !== NE).length;
    assert.equal(r.controles.citations_demandees, evalues, e.id);
    assert.equal(r.controles.citations_verifiees, evalues, e.id);
    assert.equal(r.controles.retrogrades, 0, e.id);
  }
});

test('verifierAnalyse : citation inventée → retirée, et « Démontré » redescend à « Partiel »', () => {
  const e = corpus.entretiens.find(x => x.id === 'E01');
  const brut = brutParfait(e);
  brut.criteres[0].citation = 'Elle a adoré mes conseils et elle est revenue dix fois'; // jamais dit
  const r = A.verifierAnalyse(brut, entree(e));
  assert.equal(r.criteres[0].statut, P);
  assert.equal(r.criteres[0].citation, '');
  assert.equal(r.criteres[0].retrograde, true);
  assert.equal(r.controles.retrogrades, 1);
  assert.equal(r.avis, 'Retenue pour la suite'); // 3 démontrés sur 4 = 75 %
});

test('verifierAnalyse : une phrase du recruteur ne vaut pas citation du candidat', () => {
  const e = corpus.entretiens.find(x => x.id === 'E01');
  const brut = brutParfait(e);
  brut.criteres[2].citation = 'Comment ça se passe avec vos collègues';
  const r = A.verifierAnalyse(brut, entree(e));
  assert.equal(r.criteres[2].statut, P);
  assert.equal(r.criteres[2].citation_verifiee, false);
});

test('verifierAnalyse : critère manquant, statut inconnu, citation sur un « Non évalué », ordre différent', () => {
  const e = corpus.entretiens.find(x => x.id === 'E03');
  const brut = brutParfait(e);
  brut.criteres = [brut.criteres[1], brut.criteres[0], { ...brut.criteres[2], statut: 'Excellent' }]; // ordre changé, 4e critère absent
  const r = A.verifierAnalyse(brut, entree(e));
  assert.equal(r.criteres[0].statut, ND);  // retrouvé par son nom malgré l'ordre
  assert.equal(r.criteres[1].statut, D);
  assert.equal(r.criteres[2].statut, NE);  // statut inconnu → non évalué, signalé
  assert.equal(r.controles.statuts_invalides, 1);
  assert.equal(r.criteres[3].statut, NE);
  assert.equal(r.criteres[3].manquant, true);
  assert.equal(r.controles.criteres_manquants, 1);

  const brut2 = brutParfait(e);
  brut2.criteres[3].citation = 'Un scanner, comme tout le monde'; // citation donnée pour un « Non évalué »
  const r2 = A.verifierAnalyse(brut2, entree(e));
  assert.equal(r2.criteres[3].citation, '');
  assert.equal(r2.criteres[3].statut, NE);
});

test('verifierAnalyse : réserves et miroir gardés seulement avec une citation exacte (3 au plus)', () => {
  const e = corpus.entretiens.find(x => x.id === 'E10');
  const brut = brutParfait(e);
  const vraie = 'mes collègues ne faisaient pas leur part';
  brut.reserves = [
    { nom: 'Critique de l\'ancienne équipe', citation: vraie },
    { nom: 'Invention', citation: 'je déteste travailler en équipe' },
    { nom: 'R3', citation: vraie }, { nom: 'R4', citation: vraie }, { nom: 'R5', citation: vraie }
  ];
  brut.miroir = [
    { citation: vraie, peut_laisser_penser: 'Un recruteur peut se demander comment tu travailles avec les autres.', comment_clarifier: 'Dis ce que tu as fait pour en parler avec l\'équipe, si c\'est le cas.' },
    { citation: vraie, peut_laisser_penser: '', comment_clarifier: 'vide' },
    { citation: 'phrase jamais dite', peut_laisser_penser: 'x', comment_clarifier: 'y' }
  ];
  const r = A.verifierAnalyse(brut, entree(e));
  assert.equal(r.reserves.length, 2); // 3 premières gardées, dont l'inventée retirée
  assert.deepEqual(r.reserves.map(x => x.nom), ['Critique de l\'ancienne équipe', 'R3']);
  assert.equal(r.miroir.length, 1);
});

test('verifierAnalyse : réponse vide ou absurde de l\'IA → tout « Non évalué », sans planter', () => {
  const e = corpus.entretiens[0];
  for (const brut of [null, {}, { criteres: 'texte' }, { criteres: [null, 3] }]) {
    const r = A.verifierAnalyse(brut, entree(e));
    assert.deepEqual(r.criteres.map(c => c.statut), [NE, NE, NE, NE]);
    assert.equal(r.avis, 'À approfondir');
  }
});

test('consignes et message : les règles sont là, la grille de référence n\'est jamais envoyée', () => {
  const c = A.consignes('Manon');
  for (const s of A.STATUTS) assert.ok(c.includes('"' + s + '"'), s);
  assert.ok(c.includes('mot pour mot'));
  for (const e of corpus.entretiens) {
    const m = A.messageUtilisateur(entree(e));
    assert.ok(m.includes('CANDIDAT :') && m.includes('RECRUTEUR :'));
    e.criteres.forEach((n, i) => assert.ok(m.includes(`${i + 1}. ${n}`)));
    for (const s of A.STATUTS) assert.ok(!m.includes(s), e.id + ' : le message ne doit pas contenir de statut');
  }
});

// --- Handler, avec un faux « fetch » (aucun appel réseau) ----------------------
function avecFaux(reponses, fn) {
  return async () => {
    const vrai = global.fetch;
    const appels = [];
    global.fetch = async (url, opts) => {
      appels.push({ url: String(url), opts });
      const r = reponses.shift();
      if (!r) throw new Error('appel inattendu : ' + url);
      return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status || 200, headers: { 'Content-Type': 'application/json' } });
    };
    const cles = ['ANTHROPIC_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY'];
    const avant = cles.map(k => process.env[k]);
    try { await fn(appels); } finally {
      global.fetch = vrai;
      cles.forEach((k, i) => { if (avant[i] === undefined) delete process.env[k]; else process.env[k] = avant[i]; });
    }
  };
}
const ev = (body, method = 'POST') => ({ httpMethod: method, headers: {}, body: typeof body === 'string' ? body : JSON.stringify(body) });
const reponseIA = (e) => ({ content: [{ type: 'text', text: '```json\n' + JSON.stringify(brutParfait(e)) + '\n```' }], usage: { input_tokens: 900, output_tokens: 400 } });

test('handler : méthode, clé manquante, JSON invalide, entrée invalide', avecFaux([], async () => {
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_KEY;
  assert.equal((await handler(ev('', 'GET'))).statusCode, 405);
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal((await handler(ev(corpus.entretiens[0]))).statusCode, 500);
  process.env.ANTHROPIC_API_KEY = 'cle-de-test';
  assert.equal((await handler(ev('{pas du json'))).statusCode, 400);
  assert.equal((await handler(ev({ poste: '' }))).statusCode, 400);
}));

test('handler : analyse complète, paramètres envoyés à l\'IA', async () => {
  const e = corpus.entretiens.find(x => x.id === 'E05');
  await avecFaux([{ body: reponseIA(e) }], async (appels) => {
    delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_KEY;
    process.env.ANTHROPIC_API_KEY = 'cle-de-test';
    const r = await handler(ev(e));
    assert.equal(r.statusCode, 200);
    const d = JSON.parse(r.body);
    assert.equal(d.ok, true);
    assert.equal(d.analyse.avis, 'Pas retenue');
    assert.equal(d.model, 'claude-haiku-4-5-20251001');
    assert.deepEqual(d.usage, { input_tokens: 900, output_tokens: 400 });
    assert.equal(appels.length, 1);
    const envoye = JSON.parse(appels[0].opts.body);
    assert.equal(envoye.temperature, 0);
    assert.equal(envoye.max_tokens, 1800);
    assert.deepEqual(envoye.system[0].cache_control, { type: 'ephemeral' });
    assert.ok(!appels[0].opts.body.includes('"reference"'));
  })();
});

test('handler : premier modèle indisponible → second modèle ; clé refusée → 401 ; tout en échec → 502', async () => {
  const e = corpus.entretiens[0];
  await avecFaux([{ status: 404, body: { error: 'x' } }, { body: reponseIA(e) }], async (appels) => {
    delete process.env.SUPABASE_URL; process.env.ANTHROPIC_API_KEY = 'k';
    const r = await handler(ev(e));
    assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).model, 'claude-haiku-4-5');
    assert.equal(appels.length, 2);
  })();
  await avecFaux([{ status: 401, body: {} }], async () => {
    delete process.env.SUPABASE_URL; process.env.ANTHROPIC_API_KEY = 'k';
    assert.equal((await handler(ev(e))).statusCode, 401);
  })();
  await avecFaux([{ status: 529, body: {} }, { body: { content: [{ type: 'text', text: 'pas de JSON' }] } }], async () => {
    delete process.env.SUPABASE_URL; process.env.ANTHROPIC_API_KEY = 'k';
    assert.equal((await handler(ev(e))).statusCode, 502);
  })();
});

test('handler : limite de requêtes atteinte → 429 sans appeler l\'IA', avecFaux([{ body: false }], async (appels) => {
  process.env.SUPABASE_URL = 'https://exemple.supabase.co'; process.env.SUPABASE_SERVICE_KEY = 'k'; process.env.ANTHROPIC_API_KEY = 'k';
  const r = await handler({ ...ev(corpus.entretiens[0]), headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(r.statusCode, 429);
  assert.equal(appels.length, 1);
  assert.ok(appels[0].url.endsWith('/rpc/check_rate_limit'));
  assert.equal(JSON.parse(appels[0].opts.body).p_bucket, 'avis:60:203.0.113.9');
}));
