/* Jobwin — consentement cookies + Google Analytics + Pixel Meta + avertissement navigateur intégré (Instagram/Facebook)
   - Rien n'est chargé ni envoyé à Google ou à Meta avant un accord explicite (« Tout accepter » ou choix personnalisé).
   - Deux finalités distinctes : mesure d'audience (Google Analytics) et mesure des publicités (Pixel Meta).
   - Refuser est aussi simple qu'accepter ; le choix est modifiable à tout moment via le lien « Cookies » en bas de page.
   - Aucune donnée personnelle (CV, réponses, email, nom) n'est transmise : seulement le type d'événement,
     le pack et le montant.
   - Purchase n'est envoyé qu'après vérification serveur auprès de Stripe (paiement réellement payé),
     une seule fois par session de paiement.
   - Google Analytics 4 (seulement avec l'accord « Mesure d'audience ») reçoit 4 étapes du parcours :
     free_trial_started, free_trial_completed, begin_checkout, purchase. Le Pixel Meta garde ses propres
     événements et son propre accord (« Mesure des publicités ») : rien ne change pour lui.
   - Même mesure sur les pages de contenu (blog, guides), chargée avec data-page="contenu" : seule différence,
     pas d'avertissement « micro bloqué », qui s'affiche sur le simulateur.
   - Provenance conservée de page en page tant que le choix cookies n'est pas fait : les utm, ou à défaut le site
     d'origine (ex. https://www.google.com, jamais la page ni la recherche) dans le paramètre jw_ref. Rien n'est
     enregistré sur l'appareil ni envoyé avant l'accord ; une fois le choix fait, les liens redeviennent normaux. */
(function () {
  'use strict';
  var PIXEL_ID = '1899463654700183';
  var GA_ID = 'G-QWSQ46VX2E';
  var KEY = 'jw_consent_v2'; // {ads:true|false, stats:true|false, t:timestamp}
  var MAX_AGE = 1000 * 60 * 60 * 24 * 180; // on redemande au bout de 6 mois
  var queue = []; // événements en attente du consentement
  var loaded = false; // Pixel Meta chargé
  var gaLoaded = false; // Google Analytics chargé
  var gaQueue = []; // événements GA4 en attente du consentement
  var fromStripe = false; // retour de la page de paiement Stripe (pour ne pas créditer Stripe comme source de la visite)
  var carriedRef = null; // site d'origine reçu d'une page précédente du site (paramètre jw_ref), ex. https://www.google.com
  var carried = []; // liens internes complétés avant le choix cookies, remis à l'identique une fois le choix fait
  var REF_RE = /^[a-z][a-z0-9+.-]{1,20}:\/\/[a-z0-9.-]{1,100}$/i; // une origine seulement : protocole + domaine
  // Pages de contenu (blog, guides) : même mesure, sans l'avertissement « micro bloqué » (affiché sur le simulateur)
  var CONTENT = !!(document.currentScript && document.currentScript.getAttribute('data-page') === 'contenu');
  // Mesure seulement sur le vrai site : les versions de test Netlify (*.netlify.app) n'envoient rien à Google ni à Meta
  var LIVE = /(^|\.)jobwin\.fr$/i.test(location.hostname) || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function sget(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {} }

  /* Renvoie {ads, stats} ou null si aucun choix valable n'est enregistré */
  function readConsent() {
    try {
      var c = JSON.parse(store(KEY) || 'null');
      if (!c || typeof c.ads !== 'boolean' || typeof c.stats !== 'boolean' || !c.t || Date.now() - c.t > MAX_AGE) return null;
      return { ads: c.ads, stats: c.stats };
    } catch (e) { return null; }
  }

  /* Efface les cookies de mesure déjà posés (retrait ou refus après un accord) */
  function clearCookies() {
    try {
      var host = location.hostname, parts = host.split('.'), domains = ['', host, '.' + host];
      if (parts.length > 2) domains.push('.' + parts.slice(-2).join('.'));
      document.cookie.split(';').forEach(function (c) {
        var n = c.split('=')[0].trim();
        if (!/^(_ga|_gid|_gat|_gcl|_fbp|_fbc)/.test(n)) return;
        domains.forEach(function (d) { document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : ''); });
      });
    } catch (e) {}
  }

  /* ---------- Google Analytics (mesure d'audience) ---------- */
  function loadGA() {
    if (gaLoaded || !LIVE) return; gaLoaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    var cfg = { cookie_expires: 60 * 60 * 24 * 395 }; // 13 mois au plus
    // Retour de Stripe après paiement : la visite garde sa source d'origine (ex. chatgpt.com) au lieu de « stripe.com ».
    // (Google : n'importe quelle valeur de ignore_referrer ignore la provenance, donc on ne l'ajoute que dans ce cas.)
    if (fromStripe || /(^|\.)stripe\.com$/i.test(refHost())) cfg.ignore_referrer = 'true';
    // Arrivée d'un autre site (ex. Google) sur une page précédente, avant l'accord : on transmet ce site d'origine
    // (jamais la page ni la recherche), sinon Google Analytics compterait une visite directe.
    else if (carriedRef && !externalRef()) cfg.page_referrer = carriedRef + '/';
    window.gtag('config', GA_ID, cfg);
    var s = document.createElement('script'); s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    document.head.appendChild(s);
    var q = gaQueue; gaQueue = [];
    q.forEach(function (a) { window.gtag('event', a[0], a[1]); });
  }
  function refHost() { try { return document.referrer ? new URL(document.referrer).hostname : ''; } catch (e) { return ''; } }

  /* Site externe d'où vient la page actuelle (origine seulement), ou null pour une navigation interne */
  function externalRef() {
    try {
      if (!document.referrer) return null;
      var r = new URL(document.referrer), h = (r.hostname || '').toLowerCase();
      if (!h || h === location.hostname.toLowerCase() || /(^|\.)jobwin\.fr$/.test(h)) return null;
      var o = (r.protocol + '//' + h).toLowerCase();
      return REF_RE.test(o) ? o : null;
    } catch (e) { return null; }
  }
  /* Provenance à reporter : celle reçue d'une page précédente, sinon le site externe d'où l'on arrive (Stripe exclu) */
  function visitRef() {
    if (carriedRef) return carriedRef;
    var o = externalRef();
    return o && !/(^|\.)stripe\.com$/.test(o.replace(/^[^:]+:\/\//, '')) ? o : null;
  }
  /* Lit puis retire le paramètre jw_ref de l'adresse, avant tout envoi */
  function readCarriedRef() {
    try {
      var u = new URL(location.href), v = u.searchParams.get('jw_ref');
      if (v === null) return;
      if (REF_RE.test(v)) carriedRef = v.toLowerCase();
      u.searchParams.delete('jw_ref');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  }

  /* Événement GA4 : envoyé seulement avec l'accord « Mesure d'audience ». Ne contient jamais d'email, de CV,
     de réponse d'entretien ni d'enregistrement vocal : seulement l'étape, le pack et le montant. */
  function gaEvent(name, params) {
    var c = readConsent();
    if (c && c.stats === false) return; // refusé : rien n'est envoyé
    if (c && c.stats === true && gaLoaded) window.gtag('event', name, params || {});
    else gaQueue.push([name, params || {}]); // en attente du choix (oublié si refus)
  }

  /* Provenance de la visite (ex. ?utm_source=chatgpt.com) tant que le choix cookies n'est pas fait :
     on la reporte sur les liens internes, pour que Google Analytics la retrouve sur la page où l'accord sera donné.
     Rien n'est enregistré sur l'appareil et rien n'est envoyé. */
  function carryUtm() {
    var keep = [];
    try {
      var q = new URLSearchParams(location.search);
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function (k) {
        var v = q.get(k); if (v) keep.push([k, v.slice(0, 100)]);
      });
    } catch (e) { return; }
    // Sans utm (qui priment pour Google Analytics), on reporte le site d'origine, ex. https://www.google.com
    var ref = keep.length ? null : visitRef();
    if (ref) keep.push(['jw_ref', ref]);
    if (!keep.length) return;
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      try {
        var raw = links[i].getAttribute('href');
        if (!raw || raw.charAt(0) === '#' || /^(mailto|tel|javascript):/i.test(raw)) continue;
        var u = new URL(raw, location.href);
        if (u.origin !== location.origin) continue; // liens externes (Stripe…) : inchangés
        if (u.pathname === location.pathname) continue; // même page
        if (u.searchParams.has('utm_source') || u.searchParams.has('jw_ref')) continue;
        keep.forEach(function (kv) { u.searchParams.set(kv[0], kv[1]); });
        carried.push([links[i], raw]);
        links[i].setAttribute('href', u.pathname + u.search + u.hash);
      } catch (e) {}
    }
  }
  /* Choix fait : les liens reprennent leur adresse d'origine, la suite de la visite n'a plus besoin de la provenance */
  function uncarry() {
    carried.forEach(function (x) { try { x[0].setAttribute('href', x[1]); } catch (e) {} });
    carried = [];
  }

  /* ---------- Pixel ---------- */
  function loadPixel() {
    if (loaded || !LIVE) return; loaded = true;
    /* Code officiel Meta (sans la balise <noscript>, qui contournerait le consentement) */
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments) };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = []; t = b.createElement(e); t.async = !0;
      t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s)
    }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
    // Pas de collecte automatique (textes de boutons, champs de formulaire…)
    window.fbq('set', 'autoConfig', false, PIXEL_ID);
    window.fbq('init', PIXEL_ID);
    window.fbq('track', 'PageView');
    var q = queue; queue = [];
    q.forEach(function (a) { send(a[0], a[1], a[2], a[3]); });
  }

  function send(kind, name, params, opts) {
    if (!window.fbq) return;
    if (opts) window.fbq(kind, name, params || {}, opts); else window.fbq(kind, name, params || {});
  }

  /* API publique : jwTrack('Lead', {...}) / jwTrack('X', {...}, {eventID}, true) pour un événement personnalisé */
  window.jwTrack = function (name, params, opts, custom) {
    // GA4 (accord « Mesure d'audience ») : début et fin du Pré-entretien gratuit, sans aucun contenu
    if (name === 'PreEntretienCommence') gaEvent('free_trial_started');
    else if (name === 'Lead' && params && params.content_category === 'essai_gratuit') gaEvent('free_trial_completed');
    var c = readConsent();
    if (c && c.ads === false) return; // refusé : on n'envoie rien
    var kind = custom ? 'trackCustom' : 'track';
    if (c && c.ads === true && loaded) send(kind, name, params, opts);
    else queue.push([kind, name, params, opts]); // en attente du choix
  };

  /* ---------- Bandeau ---------- */
  function css() {
    if (document.getElementById('jw-cc-css')) return;
    var s = document.createElement('style'); s.id = 'jw-cc-css';
    s.textContent =
      '#jw-dock{position:fixed;left:10px;right:10px;bottom:10px;z-index:2147483000;max-width:560px;margin:0 auto;display:flex;flex-direction:column;gap:8px;pointer-events:none}' +
      '#jw-dock>*{pointer-events:auto}' +
      '#jw-cc{background:#0F1B33;color:#E2E8F0;border-radius:14px;box-shadow:0 14px 40px rgba(0,0,0,.3);padding:11px 12px 11px;font:13px/1.4 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}' +
      '#jw-cc p{margin:0 0 9px;color:#CBD5E1;font-size:12.5px}#jw-cc p b{color:#fff}' +
      '#jw-cc .r{display:flex;gap:8px}#jw-cc button{flex:1;border:0;border-radius:9px;padding:9px 10px;font:700 13.5px/1 inherit;cursor:pointer;font-family:inherit}' +
      '#jw-cc .a{background:#2563EB;color:#fff}#jw-cc .d{background:#fff;color:#0F1B33}' +
      '#jw-cc p a{color:#93C5FD;text-decoration:underline}' +
      '#jw-cc .o{display:none;margin:0 0 10px}#jw-cc.custom .o{display:block}' +
      '#jw-cc .o label{display:flex;align-items:flex-start;gap:9px;padding:7px 0;font-size:13px;color:#E2E8F0;cursor:pointer}' +
      '#jw-cc .o input{width:18px;height:18px;margin:1px 0 0;flex:none;accent-color:#2563EB}#jw-cc .o small{display:block;color:#94A3B8;font-size:11.5px}' +
      '#jw-cc .c{display:block;width:100%;margin-top:8px;background:none;border:0;color:#CBD5E1;font:600 12.5px/1 inherit;font-family:inherit;text-decoration:underline;cursor:pointer;padding:6px}' +
      '#jw-cc .s{display:none}#jw-cc.custom .s{display:block}#jw-cc.custom .c:not(.s){display:none}' +
      '#jw-ia{background:#FFF7E6;color:#3B2A05;border:1.5px solid #F5C451;border-radius:14px;box-shadow:0 14px 40px rgba(0,0,0,.18);padding:12px 38px 12px 14px;font:13px/1.45 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;position:relative}' +
      '#jw-ia b{display:block;font-size:14px;color:#1F1600;margin-bottom:3px}#jw-ia .x{position:absolute;right:8px;top:6px;border:0;background:none;font-size:20px;line-height:1;color:#8A6D1E;cursor:pointer;padding:4px}' +
      '#jw-ia .r{display:flex;gap:8px;margin-top:9px}#jw-ia .r button{flex:1;border:0;border-radius:9px;padding:10px 8px;font:700 13.5px/1 Inter,system-ui,sans-serif;cursor:pointer;background:#1B2E4A;color:#fff}' +
      '#jw-ia .r button.s{background:#fff;color:#1B2E4A;border:1.5px solid #E5D3A0}' +
      '#jw-toast{position:fixed;left:12px;right:12px;top:12px;z-index:2147483001;max-width:560px;margin:0 auto;background:#065F46;color:#fff;' +
      'border-radius:14px;padding:14px 16px;font:600 14px/1.45 Inter,system-ui,sans-serif;box-shadow:0 14px 40px rgba(0,0,0,.3)}';
    document.head.appendChild(s);
  }

  function dock() {
    var d = document.getElementById('jw-dock');
    if (!d) {
      css(); d = document.createElement('div'); d.id = 'jw-dock'; document.body.appendChild(d);
      // Réserve la place du dock en bas de page : rien du site ne reste caché dessous
      var base = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
      setInterval(function () {
        var h = d.offsetHeight ? d.offsetHeight + 20 : 0;
        document.body.style.paddingBottom = (base + h) + 'px';
      }, 300);
    }
    return d;
  }

  function showBanner() {
    if (document.getElementById('jw-cc')) return;
    css();
    var d = document.createElement('div'); d.id = 'jw-cc'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Cookies');
    d.innerHTML = '<p><b>Cookies.</b> Avec ton accord, on mesure l’audience du site (Google Analytics) et l’efficacité de nos pubs (Meta). Ton CV et tes réponses ne leur sont jamais transmis. <a href="/confidentialite.html#cookies">En savoir plus</a></p>' +
      '<div class="o">' +
      '<label><input type="checkbox" id="jw-cc-stats"><span>Mesure d’audience<small>Google Analytics : pages vues, provenance des visites.</small></span></label>' +
      '<label><input type="checkbox" id="jw-cc-ads"><span>Mesure des publicités<small>Pixel Meta : savoir si une pub Facebook ou Instagram a amené une visite ou un achat.</small></span></label>' +
      '</div>' +
      '<div class="r"><button type="button" class="d" id="jw-cc-no">Tout refuser</button><button type="button" class="a" id="jw-cc-yes">Tout accepter</button></div>' +
      '<button type="button" class="c" id="jw-cc-custom">Personnaliser</button>' +
      '<button type="button" class="c s" id="jw-cc-save">Enregistrer mes choix</button>';
    dock().appendChild(d);
    document.getElementById('jw-cc-yes').onclick = function () { decide(true, true); };
    document.getElementById('jw-cc-no').onclick = function () { decide(false, false); };
    document.getElementById('jw-cc-custom').onclick = function () { d.className = 'custom'; };
    document.getElementById('jw-cc-save').onclick = function () {
      decide(document.getElementById('jw-cc-ads').checked, document.getElementById('jw-cc-stats').checked);
    };
  }

  /* ---------- Navigateur intégré (Instagram, Facebook, TikTok…) ----------
     Le micro y est souvent bloqué : on propose d'ouvrir Jobwin dans le vrai navigateur. */
  var UA = navigator.userAgent || '';
  var IA = /Instagram/i.test(UA) ? 'Instagram' : /FBAN|FBAV|FB_IAB|FBIOS|FB4A/i.test(UA) ? 'Facebook' : /Messenger/i.test(UA) ? 'Messenger' :
    /LinkedInApp/i.test(UA) ? 'LinkedIn' : /musical_ly|TikTok|BytedanceWebview/i.test(UA) ? 'TikTok' : /Snapchat/i.test(UA) ? 'Snapchat' : '';
  var ANDROID = /Android/i.test(UA);
  function showInApp() {
    if (!IA || document.getElementById('jw-ia')) return;
    try { if (sessionStorage.getItem('jw_ia_x')) return; } catch (e) {}
    // Un seul bandeau à la fois : on attend que le choix cookies soit fait
    if (document.getElementById('jw-cc')) { setTimeout(showInApp, 500); return; }
    var url = 'https://jobwin.fr' + location.pathname + location.search;
    var d = document.createElement('div'); d.id = 'jw-ia'; d.setAttribute('role', 'note');
    d.innerHTML = '<button type="button" class="x" aria-label="Fermer">×</button>' +
      '<b>🎙️ Le micro peut être bloqué dans ' + IA + '</b>' +
      (ANDROID ? 'Pour ton entretien à l’oral, ouvre Jobwin dans Chrome.'
               : 'Ouvre Jobwin dans Safari : touche <b style="display:inline;font-size:13px">⋯</b> en haut à droite → « Ouvrir dans le navigateur ».') +
      '<div class="r">' + (ANDROID ? '<button type="button" id="jw-ia-open">Ouvrir dans Chrome</button>' : '') +
      '<button type="button" class="' + (ANDROID ? 's' : '') + '" id="jw-ia-copy">Copier le lien</button></div>';
    var dk = dock(); dk.insertBefore(d, dk.firstChild);
    d.querySelector('.x').onclick = function () { d.remove(); try { sessionStorage.setItem('jw_ia_x', '1'); } catch (e) {} };
    var op = document.getElementById('jw-ia-open');
    if (op) op.onclick = function () { location.href = 'intent://' + url.replace(/^https:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end'; };
    document.getElementById('jw-ia-copy').onclick = function () {
      var btn = this, done = function () { btn.textContent = 'Lien copié ✓ Colle-le dans ' + (ANDROID ? 'Chrome' : 'Safari'); };
      try { navigator.clipboard.writeText(url).then(done, fallback); } catch (e) { fallback(); }
      function fallback() { var t = document.createElement('input'); t.value = url; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); done(); } catch (e) { btn.textContent = url; } t.remove(); }
    };
    // Pendant l'entretien lui-même, on n'encombre pas l'écran (le bouton micro est en bas)
    setInterval(function () {
      var busy = !!document.querySelector('#screen-interview.active,#screen-brief.active,#screen-results.active');
      d.style.display = busy ? 'none' : '';
    }, 400);
  }

  function decide(ads, stats) {
    store(KEY, JSON.stringify({ ads: !!ads, stats: !!stats, t: Date.now() }));
    uncarry();
    var b = document.getElementById('jw-cc'); if (b) b.remove();
    if (stats) loadGA(); else gaQueue = [];
    if (ads) loadPixel();
    else { queue = []; }
    if (ads || stats) checkPurchase();
    if (!ads || !stats) clearCookies();
  }

  /* Lien « Cookies » pour changer d'avis */
  window.jwCookieSettings = function () {
    try { localStorage.removeItem(KEY); } catch (e) {}
    clearCookies();
    if (loaded || gaLoaded) { location.reload(); return; } // déjà chargé : on recharge pour repartir propre
    showBanner();
  };

  /* ---------- InitiateCheckout : clic vers un lien de paiement Stripe ---------- */
  var PACKS = {
    'bJecN70LT8yz9grenE8bS02': { name: 'Decouverte', value: 9.90 },
    '28E7sN8el1678cnenE8bS03': { name: 'Essentiel', value: null }, // lien Essentiel 19,90 € (depuis le 16/10)
    '8x228t0LTbKLakv1AS8bS01': { name: 'Essentiel', value: null }, // ancien lien promo 14,90 € (désactivé)
    '7sY9AV5297uv3W7bbs8bS00': { name: 'Intensif', value: 34.90 }
  };
  function essentielPrice() { return Date.now() < new Date('2026-10-16T00:00:00+02:00').getTime() ? 14.90 : 19.90; }
  function trackCheckout(src) {
    var m = String(src || '').match(/buy\.stripe\.com\/([A-Za-z0-9]+)/); if (!m) return;
    var p = PACKS[m[1]] || { name: 'Inconnu', value: null };
    var value = p.value != null ? p.value : (p.name === 'Essentiel' ? essentielPrice() : null);
    var params = { content_name: 'Pack ' + p.name, currency: 'EUR' };
    if (value) params.value = value;
    window.jwTrack('InitiateCheckout', params);
    var g = { currency: 'EUR', items: [{ item_id: 'pack_' + p.name.toLowerCase(), item_name: 'Pack ' + p.name, quantity: 1 }] };
    if (value) { g.value = value; g.items[0].price = value; }
    gaEvent('begin_checkout', g);
  }
  // Appelée par jw-checkout.js quand le client confirme et part vers Stripe
  window.jwTrackCheckout = trackCheckout;
  // Secours si jw-checkout.js n'est pas chargé : clic direct sur un lien Stripe
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('a[href*="buy.stripe.com"],[onclick*="buy.stripe.com"]') : null;
    if (!el) return;
    trackCheckout((el.getAttribute('href') || '') + ' ' + (el.getAttribute('onclick') || ''));
  }, true);

  /* ---------- Purchase : retour de Stripe avec ?session_id=cs_... ---------- */
  function capturePurchaseParam() {
    try {
      var u = new URL(location.href);
      var sid = u.searchParams.get('session_id');
      if (sid && /^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(sid)) {
        if (!/^cs_test_/.test(sid)) sset('jw_pending_purchase', sid); // paiement de test : jamais compté
        fromStripe = true;
        u.searchParams.delete('session_id'); u.searchParams.delete('checkout');
        history.replaceState(null, '', u.pathname + (u.search ? u.search : '') + u.hash); // URL propre avant tout envoi
        return true;
      }
    } catch (e) {}
    return false;
  }

  function toast(msg) {
    css(); var t = document.createElement('div'); t.id = 'jw-toast'; t.textContent = msg;
    (document.body || document.documentElement).appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 9000);
  }

  /* Identifiant de transaction GA4 : empreinte SHA-256 (non réversible) de la session Stripe.
     Le même achat donne toujours le même identifiant, ce qui permet aussi à GA4 d'écarter un doublon. */
  function txId(sid) {
    function fallback() { // si l'API de hachage du navigateur manque : empreinte simple, toujours sans l'identifiant Stripe
      var a = 0x811c9dc5, b = 0x9747b28c;
      for (var i = 0; i < sid.length; i++) { var c = sid.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x5bd1e995) >>> 0; }
      return Promise.resolve('jw-' + ('0000000' + a.toString(16)).slice(-8) + ('0000000' + b.toString(16)).slice(-8));
    }
    try {
      if (!window.crypto || !window.crypto.subtle || !window.TextEncoder) return fallback();
      return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode('jobwin:' + sid)).then(function (buf) {
        var x = new Uint8Array(buf), h = '';
        for (var i = 0; i < 12; i++) h += ('0' + x[i].toString(16)).slice(-2);
        return 'jw-' + h;
      }, fallback);
    } catch (e) { return fallback(); }
  }

  var checking = false;
  function checkPurchase() {
    var sid = sget('jw_pending_purchase'); if (!sid || checking) return;
    var cc = readConsent(); if (!cc) return; // sera traité après le choix cookies
    var meta = cc.ads === true && !store('jw_purchase_' + sid);     // Pixel Meta : accord « publicités »
    var ga = cc.stats === true && !store('jw_ga_purchase_' + sid);  // GA4 : accord « mesure d'audience »
    if (!meta && !ga) { if (cc.ads === true || cc.stats === true) sset('jw_pending_purchase', null); return; } // déjà envoyé
    checking = true;
    fetch('/.netlify/functions/verify-checkout?session_id=' + encodeURIComponent(sid))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        checking = false;
        if (!j || j.paid !== true || typeof j.value !== 'number') return; // non confirmé : rien n'est envoyé
        if (meta && !store('jw_purchase_' + sid)) {
          store('jw_purchase_' + sid, '1');
          // eventID = id de session : Meta dédoublonne aussi de son côté
          var pp = { value: j.value, currency: 'EUR' }; if (j.pack) pp.content_name = 'Pack ' + j.pack;
          window.jwTrack('Purchase', pp, { eventID: sid });
        }
        if (ga && !store('jw_ga_purchase_' + sid)) {
          store('jw_ga_purchase_' + sid, '1');
          // transaction_id unique et non sensible (empreinte) + montant réellement payé, confirmé par Stripe côté serveur
          var name = j.pack ? String(j.pack) : 'Inconnu', value = j.value;
          txId(sid).then(function (tid) {
            gaEvent('purchase', { transaction_id: tid, value: value, currency: 'EUR',
              items: [{ item_id: 'pack_' + name.toLowerCase(), item_name: 'Pack ' + name, price: value, quantity: 1 }] });
          });
        }
        sset('jw_pending_purchase', null);
      })
      .catch(function () { checking = false; });
  }

  /* ---------- Démarrage ---------- */
  function start() {
    readCarriedRef();
    var fromStripe = capturePurchaseParam();
    if (fromStripe) toast('Paiement reçu, merci ! Ton code d’accès arrive par email dans quelques minutes (pense à vérifier tes spams).');
    try { localStorage.removeItem('jw_consent_v1'); } catch (e) {} // ancien format (pubs seules) : on redemande
    var c = readConsent();
    if (c === null) { showBanner(); carryUtm(); }
    else { if (c.stats) loadGA(); if (c.ads) loadPixel(); if (c.ads || c.stats) checkPurchase(); }
    if (!CONTENT) showInApp();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
