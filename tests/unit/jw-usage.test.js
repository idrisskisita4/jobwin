// Tests de jw-usage.js dans une fausse page (horloge, fetch, WebSocket et sendBeacon simulés).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../jw-usage.js'), 'utf8');
const vider = () => new Promise(r => setImmediate(r)); // laisse passer les promesses en cours

function page() {
  const h = { t: 1_700_000_000_000, seq: 0, minuteurs: [] };
  const envois = [], beacons = [], enAttente = [], ecouteurs = {};
  class FauxWS {
    constructor(url, protocoles) { this.url = url; this.protocoles = protocoles; this.l = {}; FauxWS.tous.push(this); }
    addEventListener(type, f) { (this.l[type] = this.l[type] || []).push(f); }
    emettre(type) { (this.l[type] || []).forEach(f => f({})); }
  }
  FauxWS.tous = []; FauxWS.CONNECTING = 0; FauxWS.OPEN = 1; FauxWS.CLOSING = 2; FauxWS.CLOSED = 3;
  const ctx = {
    Date: { now: () => h.t }, JSON, Math, Number, String, Promise, Blob, isFinite,
    setTimeout: (f, ms) => { const id = ++h.seq; h.minuteurs.push({ id, a: h.t + ms, f }); return id; },
    clearTimeout: id => { h.minuteurs = h.minuteurs.filter(m => m.id !== id); },
    navigator: { sendBeacon: (url, blob) => { beacons.push({ url, blob }); return true; } },
    addEventListener: (type, f) => { (ecouteurs[type] = ecouteurs[type] || []).push(f); },
    WebSocket: FauxWS,
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/usage-log')) { envois.push(JSON.parse(init.body)); return Promise.resolve(new Response(null, { status: 204 })); }
      let ok, ko; const p = new Promise((a, b) => { ok = a; ko = b; });
      enAttente.push({ url, init, ok, ko });
      return p;
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx);
  const avancer = async ms => {
    const fin = h.t + ms;
    for (;;) {
      await vider();
      const prochain = h.minuteurs.filter(m => m.a <= fin).sort((a, b) => a.a - b.a)[0];
      if (!prochain) break;
      h.minuteurs = h.minuteurs.filter(m => m !== prochain);
      h.t = prochain.a; prochain.f();
    }
    h.t = fin; await vider();
  };
  const json = (corps, status = 200) => new Response(JSON.stringify(corps), { status, headers: { 'Content-Type': 'application/json' } });
  return { ctx, h, envois, beacons, enAttente, ecouteurs, FauxWS, avancer, json, U: ctx.jwUsage };
}
const tts = (P, texte) => P.ctx.fetch('/.netlify/functions/tts?voice=abc', { method: 'POST', body: JSON.stringify({ text: texte, model_id: 'eleven_flash_v2_5' }) });
const chat = P => P.ctx.fetch('/.netlify/functions/chat', { method: 'POST', body: '{}' });

test('un pré-entretien complet : voix, IA et micro comptés, une seule ligne envoyée', async () => {
  const P = page();
  P.U.start('pre_entretien');
  const r1 = tts(P, 'Bonjour Clara'); P.enAttente[0].ok(new Response('audio', { status: 200 })); await r1;
  const r2 = chat(P);
  P.enAttente[1].ok(P.json({ text: 'Question 1', usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 } }));
  const rep = await r2;
  assert.equal((await rep.json()).text, 'Question 1', 'l\'app lit toujours la réponse normalement');
  const ws = new P.ctx.WebSocket('wss://api.deepgram.com/v1/listen?language=fr', ['bearer', 'jeton']);
  assert.deepEqual(ws.protocoles, ['bearer', 'jeton']);
  ws.emettre('open'); await P.avancer(12_000); ws.emettre('close');
  await P.avancer(30_000);
  P.U.finish('termine');
  assert.equal(P.envois.length, 0, 'pas d\'envoi immédiat : on attend les dernières requêtes');
  await P.avancer(3_000);
  assert.equal(P.envois.length, 1);
  const l = P.envois[0];
  assert.equal(l.parcours, 'pre_entretien');
  assert.equal(l.statut, 'termine');
  assert.equal(l.tts_chars, 13); assert.equal(l.tts_calls, 1);
  assert.equal(l.ai_calls, 1); assert.equal(l.ai_in, 1000); assert.equal(l.ai_out, 200);
  assert.equal(l.ai_cache_read, 50); assert.equal(l.ai_cache_write, 10);
  assert.equal(l.stt_s, 12); assert.equal(l.stt_sessions, 1);
  assert.equal(l.duree_s, 45);
  assert.equal(P.U.etat().parcours, null, 'parcours terminé');
  assert.equal(P.U.etat().compteurs.tts_chars, 0, 'compteurs remis à zéro');
});

test('l\'analyse finale lancée après la fin est comptée avant l\'envoi', async () => {
  const P = page();
  P.U.start('pre_entretien');
  P.U.finish('termine');
  await P.avancer(500);
  const r = chat(P);                 // « Manon analyse tes réponses… »
  await P.avancer(10_000);
  assert.equal(P.envois.length, 0, 'analyse encore en cours');
  P.enAttente[0].ok(P.json({ text: 'diag', usage: { input_tokens: 3000, output_tokens: 900 } }));
  await r;
  await P.avancer(3_000);
  assert.equal(P.envois.length, 1);
  assert.equal(P.envois[0].ai_in, 3000);
  assert.equal(P.envois[0].statut, 'termine');
});

test('une requête qui ne revient jamais ne bloque pas l\'envoi plus de 90 secondes', async () => {
  const P = page();
  P.U.start('complet');
  chat(P);
  P.U.finish('termine');
  await P.avancer(80_000);
  assert.equal(P.envois.length, 0);
  await P.avancer(15_000);
  assert.equal(P.envois.length, 1);
});

test('nouveau parcours pendant un autre : l\'ancien part en « abandonne »', async () => {
  const P = page();
  P.U.start('pre_entretien');
  tts(P, 'abc'); P.enAttente[0].ok(new Response('a'));
  await P.avancer(1000);
  P.U.start('pre_entretien');        // même parcours : rien ne change
  assert.equal(P.envois.length, 0);
  P.U.start('complet');
  await P.avancer(0);
  assert.equal(P.envois.length, 1);
  assert.equal(P.envois[0].parcours, 'pre_entretien');
  assert.equal(P.envois[0].statut, 'abandonne');
  assert.equal(P.envois[0].tts_chars, 3);
  assert.equal(P.U.etat().parcours, 'complet');
  assert.equal(P.U.etat().compteurs.tts_chars, 0);
});

test('fermeture de la page : envoi par sendBeacon, « abandonne » ou « termine » selon le cas', async () => {
  const P = page();
  P.U.start('complet');
  P.ecouteurs.pagehide.forEach(f => f({}));
  assert.equal(P.beacons.length, 1);
  assert.ok(P.beacons[0].url.endsWith('/usage-log'));
  const l = JSON.parse(await P.beacons[0].blob.text());
  assert.equal(l.statut, 'abandonne');

  P.U.start('pre_entretien');
  P.U.finish('termine');             // fin demandée, page fermée avant l'envoi
  P.ecouteurs.pagehide.forEach(f => f({}));
  assert.equal(P.beacons.length, 2);
  assert.equal(JSON.parse(await P.beacons[1].blob.text()).statut, 'termine');
  await P.avancer(5_000);
  assert.equal(P.envois.length, 0, 'pas d\'envoi en double');
});

test('sans parcours en cours, ou parcours inconnu : rien n\'est envoyé', async () => {
  const P = page();
  P.U.finish('termine');
  P.U.start('inconnu');
  P.ecouteurs.pagehide.forEach(f => f({}));
  await P.avancer(5_000);
  assert.equal(P.envois.length + P.beacons.length, 0);
});

test('ne compte que la voix, l\'IA et la transcription ; ignore les erreurs sans planter', async () => {
  const P = page();
  P.U.start('pre_entretien');
  P.ctx.fetch('/.netlify/functions/deepgram-token'); P.enAttente[0].ok(new Response('{}'));
  P.ctx.fetch('/.netlify/functions/tts', { method: 'POST', body: 'pas du json' }); P.enAttente[1].ok(new Response('a'));
  P.ctx.fetch('/.netlify/functions/tts', { method: 'POST', body: new Blob(['x']) }); P.enAttente[2].ok(new Response('a'));
  chat(P); P.enAttente[3].ok(P.json({ error: 'x' }, 500));          // erreur : pas comptée
  chat(P); P.enAttente[4].ok(new Response('pas du json'));           // réponse illisible : pas comptée
  const perdu = chat(P); P.enAttente[5].ko(new Error('réseau'));      // échec réseau : l'app reçoit l'erreur
  await assert.rejects(perdu);
  const autre = new P.ctx.WebSocket('wss://exemple.com/socket');
  autre.emettre('open'); await P.avancer(5_000); autre.emettre('close');
  await P.avancer(100);
  const c = P.U.etat().compteurs;
  assert.equal(c.tts_chars, 0); assert.equal(c.tts_calls, 0);
  assert.equal(c.ai_calls, 0);
  assert.equal(c.stt_sessions, 0); assert.equal(c.stt_ms, 0);
});

test('le script ne se charge qu\'une fois et garde les constantes de WebSocket', () => {
  const P = page();
  const premier = P.ctx.jwUsage;
  vm.runInContext(SOURCE, P.ctx);
  assert.equal(P.ctx.jwUsage, premier);
  assert.equal(P.ctx.WebSocket.OPEN, 1);
  assert.equal(P.ctx.WebSocket.CLOSED, 3);
  const ws = new P.ctx.WebSocket('wss://api.deepgram.com/v1/listen');
  assert.ok(ws instanceof P.FauxWS);
});
