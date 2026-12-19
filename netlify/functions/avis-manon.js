// netlify/functions/avis-manon.js
// Avis de fin d'entretien (« délibération ») : statuts par critère, citations exactes, réserves, miroir.
// PRÉPARATION — pas encore appelé par l'app. Sert d'abord aux tests de stabilité et de justesse (test-avis.html).
//
// Garanties :
// - variabilité de l'IA au minimum (temperature 0) ;
// - chaque citation est cherchée mot à mot dans les répliques du CANDIDAT : introuvable → retirée,
//   et un critère « Démontré » sans citation vérifiée redescend à « Partiel » ;
// - l'avis global n'est pas laissé à l'IA : il est calculé à partir des statuts (calculerAvis) ;
// - rien n'est enregistré : la transcription sert le temps de l'analyse, puis disparaît.

const STATUTS = ['Démontré', 'Partiel', 'Non démontré', 'Non évalué'];
const AVIS = ['Retenue pour la suite', 'À approfondir', 'Pas retenue'];
const CONTRATS = ['cdi', 'cdd', 'alternance', 'stage', 'interim'];
const NIVEAUX = ['debutant', 'junior', 'confirme', 'senior'];
const MODELS = ['claude-haiku-4-5-20251001', 'claude-haiku-4-5'];

// --- Rate limiting (même mécanisme que chat.js, fail-open) -----------------
async function shouldBlock(event, name, limit, windowSec) {
  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) return false;
    const xff = event.headers['x-forwarded-for'] || event.headers['client-ip']
      || event.headers['x-nf-client-connection-ip'] || 'unknown';
    const ip = String(xff).split(',')[0].trim();
    const r = await fetch(`${url}/rest/v1/rpc/check_rate_limit`, {
      method: 'POST',
      headers: { 'apikey': key, 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_bucket: `${name}:${windowSec}:${ip}`, p_limit: limit, p_window_seconds: windowSec })
    });
    if (!r.ok) return false;
    return (await r.json()) === false;
  } catch (e) {
    return false;
  }
}

// --- Outils purs (testés hors ligne) ----------------------------------------
function normaliser(s) {
  return String(s || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u2019\u2018`\u00b4]/g, "'")
    .replace(/[«»\u201c\u201d"]/g, ' ')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/…/g, ' ')
    .replace(/[.,;:!?()\[\]\u2013\u2014-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// La citation doit tenir dans UNE réplique du candidat (pas à cheval sur deux).
function citationTrouvee(citation, repliquesCandidat) {
  const c = normaliser(citation);
  if (!c || c.split(' ').length < 2) return false;
  return repliquesCandidat.some(r => normaliser(r).includes(c));
}

function statutCanonique(s) {
  let n = normaliser(s).replace(/é/g, 'e');
  if (n.endsWith('ee')) n = n.slice(0, -1); // « démontrée », « non évaluée »
  if (n === 'demontre') return 'Démontré';
  if (n === 'partiel' || n === 'partielle') return 'Partiel';
  if (n === 'non demontre') return 'Non démontré';
  if (n === 'non evalue') return 'Non évalué';
  return null;
}

// Avis global calculé à partir des statuts, jamais laissé à l'IA (stabilité).
function calculerAvis(statuts) {
  const evalues = statuts.filter(s => s !== 'Non évalué');
  if (evalues.length < 2) return 'À approfondir';
  const demo = evalues.filter(s => s === 'Démontré').length;
  const non = evalues.filter(s => s === 'Non démontré').length;
  if (non / evalues.length >= 0.5) return 'Pas retenue';
  if (demo / evalues.length >= 0.75 && non === 0) return 'Retenue pour la suite';
  return 'À approfondir';
}

function lireJson(texte) {
  const t = String(texte || '').replace(/```(?:json)?/gi, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('Réponse sans JSON');
  return JSON.parse(t.slice(a, b + 1));
}

function texte(s, max) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
}

// Valide l'entrée : renvoie { ok, entree } ou { ok:false, erreur }.
function validerEntree(p) {
  if (!p || typeof p !== 'object') return { ok: false, erreur: 'Requête vide' };
  const poste = texte(p.poste, 200);
  if (!poste) return { ok: false, erreur: 'Poste manquant' };
  const criteres = Array.isArray(p.criteres) ? p.criteres.map(c => texte(c, 80)).filter(Boolean) : [];
  if (criteres.length < 1 || criteres.length > 8) return { ok: false, erreur: 'Entre 1 et 8 critères' };
  const tr = Array.isArray(p.transcription) ? p.transcription : [];
  if (tr.length < 2 || tr.length > 120) return { ok: false, erreur: 'Transcription de 2 à 120 répliques' };
  const transcription = [];
  for (const r of tr) {
    const role = r && (r.role === 'recruteur' || r.role === 'candidat') ? r.role : null;
    const txt = texte(r && r.texte, 2500);
    if (!role || !txt) return { ok: false, erreur: 'Réplique invalide' };
    transcription.push({ t: texte(r.t, 8), role, texte: txt });
  }
  if (!transcription.some(r => r.role === 'candidat')) return { ok: false, erreur: 'Aucune réplique du candidat' };
  return {
    ok: true,
    entree: {
      poste,
      contrat: CONTRATS.includes(p.contrat) ? p.contrat : 'cdi',
      niveau: NIVEAUX.includes(p.niveau) ? p.niveau : 'junior',
      annonce: texte(p.annonce, 1500),
      recruteur: texte(p.recruteur, 30) || 'Manon',
      criteres,
      transcription
    }
  };
}

function consignes(recruteur) {
  return `Tu es ${recruteur}, recruteuse ou recruteur. Tu viens de mener un entretien et tu rends ton avis, comme à ton responsable. Tu t'appuies UNIQUEMENT sur la transcription fournie.

STATUTS — applique ces règles à la lettre, critère par critère :
- "Démontré" : le candidat raconte un exemple concret de ce qu'il a fait ET donne un résultat.
- "Partiel" : une piste seulement : une qualité affirmée, une intention, une habitude, ou un exemple sans résultat.
- "Non démontré" : le sujet a été abordé (question posée ou sujet évoqué), mais la réponse ne montre pas le critère : réponse à côté, refus, aveu de ne pas savoir, contradiction.
- "Non évalué" : le sujet n'a pas été abordé dans l'entretien. Un critère non abordé ne pénalise jamais le candidat.

CITATIONS :
- Pour chaque critère "Démontré", "Partiel" ou "Non démontré", donne UNE citation copiée mot pour mot d'une seule réplique du CANDIDAT (jamais du recruteur), de 2 à 25 mots, sans rien changer, sans points de suspension.
- Pour "Non évalué", la citation est vide.
- N'invente jamais une phrase. Sans citation exacte possible, un critère ne peut pas être "Démontré".

RÉSERVES : au plus 3 points qui pourraient inquiéter un recruteur (contradiction, critique d'un ancien employeur, réponse floue sur un point important), chacun avec une citation exacte du candidat.

MIROIR : pour chaque réserve, "peut_laisser_penser" décrit en une phrase ce qu'un recruteur pourrait comprendre, sans prêter d'intention au candidat ; "comment_clarifier" donne un conseil qui reste vrai pour le candidat : ne lui suggère jamais de mentir ni d'inventer.

PHRASE : ton avis en une phrase, à la troisième personne, comme une note de recruteur, 20 mots au plus.

Réponds UNIQUEMENT avec ce JSON, sans texte autour :
{"phrase":"...","criteres":[{"nom":"...","statut":"...","citation":"...","explication":"..."}],"reserves":[{"nom":"...","citation":"..."}],"miroir":[{"citation":"...","peut_laisser_penser":"...","comment_clarifier":"..."}]}
Les critères sont EXACTEMENT ceux fournis, dans le même ordre. "explication" : une phrase courte.`;
}

function messageUtilisateur(e) {
  const lignes = e.transcription.map(r => `[${r.t || '--:--'}] ${r.role === 'candidat' ? 'CANDIDAT' : 'RECRUTEUR'} : ${r.texte}`);
  return [
    `POSTE : ${e.poste} (contrat : ${e.contrat}, niveau : ${e.niveau})`,
    `ANNONCE : ${e.annonce || 'non fournie'}`,
    'CRITÈRES À ÉVALUER :',
    ...e.criteres.map((c, i) => `${i + 1}. ${c}`),
    '',
    'TRANSCRIPTION :',
    ...lignes
  ].join('\n');
}

// Nettoie la réponse de l'IA, vérifie chaque citation, calcule l'avis global.
function verifierAnalyse(brut, entree) {
  const repliques = entree.transcription.filter(r => r.role === 'candidat').map(r => r.texte);
  const controles = { citations_demandees: 0, citations_verifiees: 0, retrogrades: 0, statuts_invalides: 0, criteres_manquants: 0 };
  const recus = Array.isArray(brut && brut.criteres) ? brut.criteres : [];

  const criteres = entree.criteres.map((nom, i) => {
    const r = recus.find(x => x && normaliser(x.nom) === normaliser(nom)) || recus[i];
    if (!r) {
      controles.criteres_manquants++;
      return { nom, statut: 'Non évalué', citation: '', explication: '', citation_verifiee: false, manquant: true };
    }
    let statut = statutCanonique(r.statut);
    if (!statut) { controles.statuts_invalides++; statut = 'Non évalué'; }
    let citation = texte(r.citation, 400);
    let verifiee = false;
    let retrograde = false;
    if (statut !== 'Non évalué') {
      controles.citations_demandees++;
      verifiee = citationTrouvee(citation, repliques);
      if (verifiee) controles.citations_verifiees++;
      else {
        citation = '';
        if (statut === 'Démontré') { statut = 'Partiel'; retrograde = true; controles.retrogrades++; }
      }
    } else {
      citation = '';
    }
    return { nom, statut, citation, explication: texte(r.explication, 300), citation_verifiee: verifiee, retrograde };
  });

  const reserves = (Array.isArray(brut && brut.reserves) ? brut.reserves : []).slice(0, 3)
    .map(r => ({ nom: texte(r && r.nom, 120), citation: texte(r && r.citation, 400) }))
    .filter(r => r.nom && citationTrouvee(r.citation, repliques));

  const miroir = (Array.isArray(brut && brut.miroir) ? brut.miroir : []).slice(0, 3)
    .map(m => ({
      citation: texte(m && m.citation, 400),
      peut_laisser_penser: texte(m && m.peut_laisser_penser, 300),
      comment_clarifier: texte(m && m.comment_clarifier, 400)
    }))
    .filter(m => m.peut_laisser_penser && citationTrouvee(m.citation, repliques));

  return {
    avis: calculerAvis(criteres.map(c => c.statut)),
    phrase: texte(brut && brut.phrase, 200),
    criteres,
    reserves,
    miroir,
    controles
  };
}

// --- Handler -------------------------------------------------------------
exports.handler = async (event) => {
  const json = (code, body) => ({ statusCode: code, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  // Rafale + plafond horaire par IP (le test complet fait 60 analyses).
  if (await shouldBlock(event, 'avis', 20, 60) || await shouldBlock(event, 'avis', 120, 3600)) {
    return json(429, { error: 'Trop de requêtes, réessaie dans un instant.' });
  }

  const KEY = process.env.ANTHROPIC_API_KEY;
  if (!KEY) return json(500, { error: 'Clé API manquante dans les variables Netlify' });

  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'JSON invalide' }); }
  const v = validerEntree(payload);
  if (!v.ok) return json(400, { error: v.erreur });
  const entree = v.entree;

  let derniereErreur = null;
  for (const model of MODELS) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model,
          max_tokens: 1800,
          temperature: 0,
          system: [{ type: 'text', text: consignes(entree.recruteur), cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: messageUtilisateur(entree) }]
        })
      });
      if (r.status === 401) return json(401, { error: 'Clé API Anthropic invalide ou expirée.' });
      if (!r.ok) { derniereErreur = `${model} → ${r.status}`; continue; }
      const data = await r.json();
      const bloc = Array.isArray(data.content) ? data.content.find(b => b && b.type === 'text') : null;
      const brut = lireJson(bloc && bloc.text);
      return json(200, { ok: true, analyse: verifierAnalyse(brut, entree), usage: data.usage || null, model });
    } catch (e) {
      derniereErreur = `${model} → ${e.message}`;
    }
  }
  return json(502, { error: 'Analyse impossible', detail: derniereErreur });
};

// Exposé pour les tests hors ligne (tests/unit/avis-manon.test.js).
exports._test = { normaliser, citationTrouvee, statutCanonique, calculerAvis, lireJson, validerEntree, verifierAnalyse, consignes, messageUtilisateur, STATUTS, AVIS };
