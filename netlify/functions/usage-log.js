// netlify/functions/usage-log.js
// Phase 0 : enregistre UNE ligne anonyme par parcours (terminé ou abandonné) dans funnel_events (event 'usage').
// La ligne ne contient que des compteurs : aucun CV, aucune réponse, aucune voix, aucun e-mail, aucune adresse IP
// (ni dans la ligne, ni dans le compteur anti-abus, qui n'utilise qu'une empreinte).
// Variables d'env requises : SUPABASE_URL, SUPABASE_SERVICE_KEY (comme save-feedback.js).

const crypto = require('crypto');

const ALLOWED_ORIGINS = [
  'https://jobwin.fr',
  'https://www.jobwin.fr',
  'https://spontaneous-fudge-9adda1.netlify.app'
];
const PARCOURS = ['verdict', 'pre_entretien', 'complet', 'replay'];
const STATUTS = ['termine', 'abandonne'];
// Plafonds de bon sens : au-delà, la ligne est refusée (valeur fausse ou envoi abusif).
const PLAFONDS = {
  duree_s: 4 * 3600,
  tts_chars: 300000, tts_calls: 3000,
  ai_in: 5000000, ai_out: 1000000, ai_cache_read: 5000000, ai_cache_write: 5000000, ai_calls: 3000,
  stt_s: 4 * 3600, stt_sessions: 3000
};

// Limite anti-abus par appareil, sans garder l'adresse IP : seule une empreinte non réversible
// (HMAC avec la clé serveur) sert de nom de compteur.
function empreinte(ip, cle) {
  return crypto.createHmac('sha256', cle).update(String(ip)).digest('hex').slice(0, 16);
}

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
      body: JSON.stringify({ p_bucket: `${name}:${windowSec}:${empreinte(ip, key)}`, p_limit: limit, p_window_seconds: windowSec })
    });
    if (!r.ok) return false;
    return (await r.json()) === false;
  } catch (e) {
    return false;
  }
}

function siteDeProd(host) {
  const h = String(host || '').toLowerCase().split(':')[0];
  return h === 'jobwin.fr' || h === 'www.jobwin.fr';
}

// Ne garde que les champs attendus, en entiers positifs bornés. Renvoie null si la ligne est invalide.
function nettoyer(p) {
  if (!p || typeof p !== 'object') return null;
  if (!PARCOURS.includes(p.parcours) || !STATUTS.includes(p.statut)) return null;
  const meta = { parcours: p.parcours, statut: p.statut, v: 1 };
  for (const [champ, max] of Object.entries(PLAFONDS)) {
    const n = Number(p[champ] == null ? 0 : p[champ]);
    if (!Number.isFinite(n) || n < 0 || n > max) return null;
    meta[champ] = Math.round(n);
  }
  return meta;
}

exports.handler = async (event) => {
  const origin = event.headers.origin || '';
  const cors = {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: cors, body: '' };

  if (await shouldBlock(event, 'usage', 40, 3600)) return { statusCode: 429, headers: cors, body: '' };

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
  if (!SUPABASE_URL || !SUPABASE_KEY) return { statusCode: 500, headers: cors, body: '' };

  let payload;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '{}');
    payload = JSON.parse(raw);
  } catch (e) {
    return { statusCode: 400, headers: cors, body: '' };
  }
  const meta = nettoyer(payload);
  if (!meta) return { statusCode: 400, headers: cors, body: '' };
  // Lignes du vrai site ou d'un aperçu de test : séparées pour ne pas fausser les chiffres.
  meta.env = siteDeProd(event.headers.host) ? 'prod' : 'test';

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/funnel_events`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({ event: 'usage', email: null, meta })
    });
    return { statusCode: res.ok ? 204 : 502, headers: cors, body: '' };
  } catch (err) {
    return { statusCode: 500, headers: cors, body: '' };
  }
};

exports._test = { nettoyer, siteDeProd, empreinte, PARCOURS, STATUTS, PLAFONDS };
