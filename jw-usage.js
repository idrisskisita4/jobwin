/* jw-usage.js — Phase 0 : compteurs anonymes de coût, par parcours.
 * Compte, sans rien lire du contenu au-delà de sa longueur :
 *   - les caractères envoyés à la synthèse vocale (fonction tts) ;
 *   - les quantités de texte lues et écrites par l'IA (champ « usage » renvoyé par la fonction chat) ;
 *   - les secondes d'écoute du micro (connexions de transcription).
 * Envoie UNE ligne par parcours, terminé ou abandonné, à /.netlify/functions/usage-log.
 * Aucun cookie, aucun identifiant, aucun texte : seulement des nombres.
 * L'app appelle window.jwUsage.start('pre_entretien' | 'complet' | …) puis window.jwUsage.finish('termine'). */
(function () {
  'use strict';
  if (window.jwUsage) return;

  var ENDPOINT = '/.netlify/functions/usage-log';
  var PARCOURS = ['verdict', 'pre_entretien', 'complet', 'replay'];

  function vierge() {
    return { tts_chars: 0, tts_calls: 0, ai_in: 0, ai_out: 0, ai_cache_read: 0, ai_cache_write: 0, ai_calls: 0, stt_ms: 0, stt_sessions: 0 };
  }
  var c = vierge();
  var actif = null;     // { parcours, t0 }
  var enVol = 0;        // requêtes tts/chat en cours
  var fermeture = null; // fin demandée : on attend que les dernières analyses soient revenues
  var CALME_MS = 3000, ATTENTE_MAX_MS = 90000;

  function entier(x) {
    x = Number(x);
    return isFinite(x) && x > 0 ? Math.round(x) : 0;
  }

  var fetchOrigine = window.fetch ? window.fetch.bind(window) : null;

  function envoyer(corps, viaBeacon) {
    var json = JSON.stringify(corps);
    try {
      if (viaBeacon && navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([json], { type: 'application/json' }))) return;
    } catch (e) {}
    try {
      if (fetchOrigine) fetchOrigine(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json, keepalive: true })['catch'](function () {});
    } catch (e) {}
  }

  function ligne(statut) {
    return {
      parcours: actif.parcours,
      statut: statut,
      duree_s: Math.round((Date.now() - actif.t0) / 1000),
      tts_chars: c.tts_chars, tts_calls: c.tts_calls,
      ai_in: c.ai_in, ai_out: c.ai_out, ai_cache_read: c.ai_cache_read, ai_cache_write: c.ai_cache_write, ai_calls: c.ai_calls,
      stt_s: Math.round(c.stt_ms / 1000), stt_sessions: c.stt_sessions
    };
  }

  function finish(statut, viaBeacon) {
    if (!actif) return;
    envoyer(ligne(statut === 'termine' ? 'termine' : 'abandonne'), !!viaBeacon);
    actif = null;
    c = vierge();
  }

  // La fin est envoyée quand plus aucune requête n'est en cours depuis 3 s (90 s au plus) :
  // l'analyse finale, lancée juste après l'affichage des résultats, est ainsi comptée.
  function planifierFin() {
    if (!fermeture) return;
    clearTimeout(fermeture.minuteur);
    fermeture.minuteur = setTimeout(function () {
      if (!fermeture) return;
      if (enVol > 0 && Date.now() < fermeture.limite) { planifierFin(); return; }
      var s = fermeture.statut;
      fermeture = null;
      finish(s, false);
    }, CALME_MS);
  }

  function demanderFin(statut) {
    if (!actif) return;
    if (!fermeture) fermeture = { statut: statut, limite: Date.now() + ATTENTE_MAX_MS, minuteur: null };
    else fermeture.statut = statut;
    planifierFin();
  }

  function finirMaintenant(viaBeacon) {
    if (!actif) return;
    var s = fermeture ? fermeture.statut : 'abandonne';
    if (fermeture) { clearTimeout(fermeture.minuteur); fermeture = null; }
    finish(s, viaBeacon);
  }

  function start(parcours) {
    if (PARCOURS.indexOf(parcours) < 0) return;
    if (actif && actif.parcours === parcours && !fermeture) return; // déjà en cours (relance d'écran)
    if (actif) finirMaintenant(false);
    // Les coûts engagés juste avant le départ (lecture du CV) restent comptés dans ce parcours.
    actif = { parcours: parcours, t0: Date.now() };
  }

  // --- fetch : synthèse vocale et IA -------------------------------------
  if (fetchOrigine) {
    window.fetch = function (input, init) {
      var url = '';
      try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) {}
      var estTts = url.indexOf('/.netlify/functions/tts') !== -1;
      var estChat = url.indexOf('/.netlify/functions/chat') !== -1;
      if (estTts) {
        try {
          var corps = init && typeof init.body === 'string' ? JSON.parse(init.body) : null;
          if (corps && typeof corps.text === 'string') { c.tts_chars += corps.text.length; c.tts_calls++; }
        } catch (e) {}
      }
      var promesse = fetchOrigine(input, init);
      if (estTts || estChat) {
        enVol++;
        if (fermeture) planifierFin();
        var fin = function () { enVol = Math.max(0, enVol - 1); if (fermeture) planifierFin(); };
        promesse.then(fin, fin);
      }
      if (estChat) {
        promesse.then(function (rep) {
          try {
            if (!rep || !rep.ok) return;
            rep.clone().json().then(function (d) {
              var u = d && d.usage;
              if (!u) return;
              c.ai_calls++;
              c.ai_in += entier(u.input_tokens);
              c.ai_out += entier(u.output_tokens);
              c.ai_cache_read += entier(u.cache_read_input_tokens);
              c.ai_cache_write += entier(u.cache_creation_input_tokens);
            })['catch'](function () {});
          } catch (e) {}
        })['catch'](function () {});
      }
      return promesse;
    };
  }

  // --- WebSocket : durée d'écoute du micro (transcription) ---------------
  var WSOrigine = window.WebSocket;
  if (WSOrigine) {
    var WSCompte = function (url, protocoles) {
      var ws = protocoles === undefined ? new WSOrigine(url) : new WSOrigine(url, protocoles);
      try {
        if (String(url).indexOf('deepgram.com') !== -1) {
          var t0 = 0;
          ws.addEventListener('open', function () { t0 = Date.now(); c.stt_sessions++; });
          ws.addEventListener('close', function () { if (t0) { c.stt_ms += Date.now() - t0; t0 = 0; } });
        }
      } catch (e) {}
      return ws;
    };
    WSCompte.prototype = WSOrigine.prototype;
    WSCompte.CONNECTING = WSOrigine.CONNECTING;
    WSCompte.OPEN = WSOrigine.OPEN;
    WSCompte.CLOSING = WSOrigine.CLOSING;
    WSCompte.CLOSED = WSOrigine.CLOSED;
    window.WebSocket = WSCompte;
  }

  // --- Départ de la page en plein parcours : ligne « abandonne » ----------
  window.addEventListener('pagehide', function () { finirMaintenant(true); });

  window.jwUsage = {
    start: start,
    finish: function (statut) { demanderFin(statut === 'termine' ? 'termine' : 'abandonne'); },
    etat: function () {
      return { parcours: actif ? actif.parcours : null, fin_demandee: !!fermeture, en_vol: enVol, compteurs: JSON.parse(JSON.stringify(c)) };
    }
  };
})();
