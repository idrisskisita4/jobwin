// Tests de netlify/functions/usage-log.js (faux « fetch », aucune écriture réelle).
const test = require('node:test');
const assert = require('node:assert/strict');
const { _test: U, handler } = require('../../netlify/functions/usage-log.js');

const LIGNE = { parcours: 'pre_entretien', statut: 'termine', duree_s: 412.4, tts_chars: 1830, tts_calls: 9, ai_in: 5200, ai_out: 1400,
  ai_cache_read: 0, ai_cache_write: 0, ai_calls: 6, stt_s: 95.6, stt_sessions: 3 };

test('nettoyer : garde seulement les compteurs attendus, en entiers', () => {
  const m = U.nettoyer({ ...LIGNE, email: 'quelqu.un@example.com', texte: 'ma réponse', cv: '...' });
  assert.deepEqual(Object.keys(m).sort(), ['ai_cache_read', 'ai_cache_write', 'ai_calls', 'ai_in', 'ai_out', 'duree_s', 'parcours',
    'statut', 'stt_s', 'stt_sessions', 'tts_calls', 'tts_chars', 'v'].sort());
  assert.equal(m.duree_s, 412);
  assert.equal(m.stt_s, 96);
  assert.equal(U.nettoyer({ parcours: 'complet', statut: 'abandonne' }).tts_chars, 0); // compteur absent → 0
  assert.equal(U.nettoyer({ ...LIGNE, tts_chars: '120' }).tts_chars, 120);
});

test('nettoyer : refuse les lignes fausses', () => {
  for (const faux of [null, 'texte', { ...LIGNE, parcours: 'autre' }, { ...LIGNE, statut: 'fini' }, { ...LIGNE, ai_in: -1 },
    { ...LIGNE, tts_chars: 'beaucoup' }, { ...LIGNE, duree_s: 5 * 3600 }, { ...LIGNE, ai_in: 6e6 }, { ...LIGNE, stt_s: Infinity }]) {
    assert.equal(U.nettoyer(faux), null, JSON.stringify(faux));
  }
});

test('siteDeProd : le vrai site d\'un côté, les aperçus de test de l\'autre', () => {
  assert.equal(U.siteDeProd('jobwin.fr'), true);
  assert.equal(U.siteDeProd('WWW.JOBWIN.FR:443'), true);
  assert.equal(U.siteDeProd('deploy-preview-3--spontaneous-fudge-9adda1.netlify.app'), false);
  assert.equal(U.siteDeProd(undefined), false);
});

test('empreinte : stable, non réversible sans la clé, sans l\'adresse IP', () => {
  const a = U.empreinte('203.0.113.7', 'cle-1');
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(U.empreinte('203.0.113.7', 'cle-1'), a);
  assert.notEqual(U.empreinte('203.0.113.8', 'cle-1'), a);
  assert.notEqual(U.empreinte('203.0.113.7', 'cle-2'), a);
});

function avecFaux(reponses, fn) {
  return async () => {
    const vrai = global.fetch, appels = [];
    global.fetch = async (url, opts) => {
      appels.push({ url: String(url), opts });
      const r = reponses.shift();
      if (!r) throw new Error('appel inattendu : ' + url);
      return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status || 200 });
    };
    const cles = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY'], avant = cles.map(k => process.env[k]);
    process.env.SUPABASE_URL = 'https://exemple.supabase.co'; process.env.SUPABASE_SERVICE_KEY = 'cle';
    try { await fn(appels); } finally {
      global.fetch = vrai;
      cles.forEach((k, i) => { if (avant[i] === undefined) delete process.env[k]; else process.env[k] = avant[i]; });
    }
  };
}
const ev = (body, extra = {}) => ({ httpMethod: 'POST', headers: { host: 'jobwin.fr', origin: 'https://jobwin.fr', 'x-forwarded-for': '203.0.113.7' }, body, ...extra });

test('handler : écrit une ligne anonyme dans funnel_events', avecFaux([{ body: true }, { status: 201 }], async (appels) => {
  const r = await handler(ev(JSON.stringify(LIGNE)));
  assert.equal(r.statusCode, 204);
  assert.equal(appels.length, 2);
  assert.ok(appels[1].url.endsWith('/rest/v1/funnel_events'));
  const ligne = JSON.parse(appels[1].opts.body);
  assert.equal(ligne.event, 'usage');
  assert.equal(ligne.email, null);
  assert.equal(ligne.meta.env, 'prod');
  assert.equal(ligne.meta.parcours, 'pre_entretien');
  assert.ok(!appels[1].opts.body.includes('203.0.113.7'), 'aucune adresse IP dans la ligne');
}));

test('handler : envoi de fin de page (base64), aperçu de test marqué « test »', avecFaux([{ body: true }, { status: 201 }], async (appels) => {
  const corps = Buffer.from(JSON.stringify({ ...LIGNE, statut: 'abandonne' })).toString('base64');
  const r = await handler(ev(corps, { isBase64Encoded: true, headers: { host: 'deploy-preview-3--spontaneous-fudge-9adda1.netlify.app' } }));
  assert.equal(r.statusCode, 204);
  const ligne = JSON.parse(appels[1].opts.body);
  assert.equal(ligne.meta.statut, 'abandonne');
  assert.equal(ligne.meta.env, 'test');
}));

test('handler : OPTIONS, GET, corps invalide, limite atteinte, base en erreur', async () => {
  await avecFaux([], async () => {
    assert.equal((await handler({ httpMethod: 'OPTIONS', headers: {} })).statusCode, 204);
    assert.equal((await handler({ httpMethod: 'GET', headers: {} })).statusCode, 405);
  })();
  await avecFaux([{ body: true }], async () => {
    assert.equal((await handler(ev('{pas du json'))).statusCode, 400);
  })();
  await avecFaux([{ body: true }], async (appels) => {
    assert.equal((await handler(ev(JSON.stringify({ ...LIGNE, parcours: 'x' })))).statusCode, 400);
    assert.equal(appels.length, 1); // rien n'est écrit
  })();
  await avecFaux([{ body: false }], async (appels) => {
    assert.equal((await handler(ev(JSON.stringify(LIGNE)))).statusCode, 429);
    const seau = JSON.parse(appels[0].opts.body).p_bucket;
    assert.match(seau, /^usage:3600:[0-9a-f]{16}$/);
    assert.ok(!seau.includes('203.0.113.7'), 'pas d\'adresse IP dans le compteur anti-abus');
  })();
  await avecFaux([{ body: true }, { status: 500 }], async () => {
    assert.equal((await handler(ev(JSON.stringify(LIGNE)))).statusCode, 502);
  })();
});
