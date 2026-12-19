/* tests/avis/metriques.js — calcul des résultats du test de l'avis de Manon.
 * Utilisé par test-avis.html (navigateur) et par les tests unitaires (node).
 * Entrées : le corpus (tests/avis/corpus.json) et la liste des passages :
 *   { id: 'E01', passage: 1, ok: true, analyse: {...}, usage: {...}, modele: '...' }
 *   { id: 'E01', passage: 2, ok: false, erreur: '...' } */
(function (racine) {
  'use strict';

  var NE = 'Non évalué', D = 'Démontré', ND = 'Non démontré';

  // Seuils écrits avant le test (voir le document « Jobwin 2027 : audit et feuille de route »).
  var SEUILS = {
    avis_stables: 1,          // chaque entretien : le même avis à tous les passages
    accord_statuts: 0.95,     // statuts identiques d'un passage à l'autre
    citations_verifiees: 1,   // toutes les citations retrouvées mot à mot
    justesse_statuts: 0.90,   // statuts identiques à la grille de référence
    erreurs_graves: 0,        // « Démontré » à la place de « Non démontré », ou l'inverse
    non_evalues_respectes: 1, // sujet non abordé : jamais noté
    demontres_sans_citation: 0
  };

  // Tarifs Claude Haiku 4.5 (dollars par million de jetons), page officielle des modèles Anthropic.
  var PRIX = { entree: 1, sortie: 5, cache_ecriture: 1.25, cache_lecture: 0.10 };

  function grave(obtenu, attendu) {
    return (obtenu === D && attendu === ND) || (obtenu === ND && attendu === D);
  }

  function plusFrequent(valeurs) {
    var compte = {}, meilleur = null, max = 0;
    valeurs.forEach(function (v) {
      compte[v] = (compte[v] || 0) + 1;
      if (compte[v] > max) { max = compte[v]; meilleur = v; }
    });
    return { valeur: meilleur, nombre: max };
  }

  function part(n, total) { return total ? n / total : null; }

  function coutDollars(u) {
    if (!u) return 0;
    return ((u.input_tokens || 0) * PRIX.entree
      + (u.output_tokens || 0) * PRIX.sortie
      + (u.cache_creation_input_tokens || 0) * PRIX.cache_ecriture
      + (u.cache_read_input_tokens || 0) * PRIX.cache_lecture) / 1e6;
  }

  function calculer(corpus, passages) {
    var g = {
      analyses_reussies: 0, analyses_echouees: 0,
      entretiens_compares: 0, avis_stables: 0,
      statuts_total: 0, statuts_accord: 0,
      statuts_justes: 0, erreurs_graves: 0,
      avis_total: 0, avis_justes: 0,
      ne_attendus: 0, ne_respectes: 0, ne_vers_non_demontre: 0,
      citations_demandees: 0, citations_verifiees: 0, retrogrades: 0,
      demontres_sans_citation: 0, cout: 0
    };

    var parEntretien = corpus.entretiens.map(function (e) {
      var runs = passages.filter(function (p) { return p.id === e.id && p.ok && p.analyse; });
      var echecs = passages.filter(function (p) { return p.id === e.id && !p.ok; }).length;
      g.analyses_reussies += runs.length;
      g.analyses_echouees += echecs;

      var avis = runs.map(function (r) { return r.analyse.avis; });
      var stable = runs.length >= 2 ? avis.every(function (a) { return a === avis[0]; }) : null;
      if (stable !== null) { g.entretiens_compares++; if (stable) g.avis_stables++; }
      var avisJustes = avis.filter(function (a) { return a === e.reference.avis; }).length;
      g.avis_total += avis.length; g.avis_justes += avisJustes;

      var criteres = e.criteres.map(function (nom, i) {
        var attendu = e.reference.criteres[nom].statut;
        var obtenus = runs.map(function (r) {
          var c = (r.analyse.criteres || [])[i] || {};
          return { statut: c.statut || NE, citation_verifiee: !!c.citation_verifiee, retrograde: !!c.retrograde };
        });
        var statuts = obtenus.map(function (o) { return o.statut; });
        var mode = plusFrequent(statuts);
        var justes = statuts.filter(function (s) { return s === attendu; }).length;
        var graves = statuts.filter(function (s) { return grave(s, attendu); }).length;
        g.statuts_total += statuts.length;
        g.statuts_accord += statuts.length ? mode.nombre : 0;
        g.statuts_justes += justes;
        g.erreurs_graves += graves;
        if (attendu === NE) {
          g.ne_attendus += statuts.length;
          g.ne_respectes += statuts.filter(function (s) { return s === NE; }).length;
          g.ne_vers_non_demontre += statuts.filter(function (s) { return s === ND; }).length;
        }
        g.demontres_sans_citation += obtenus.filter(function (o) { return o.statut === D && !o.citation_verifiee; }).length;
        return { nom: nom, attendu: attendu, obtenus: statuts, stable: statuts.length ? mode.nombre === statuts.length : null, justes: justes, graves: graves };
      });

      runs.forEach(function (r) {
        var c = r.analyse.controles || {};
        g.citations_demandees += c.citations_demandees || 0;
        g.citations_verifiees += c.citations_verifiees || 0;
        g.retrogrades += c.retrogrades || 0;
        g.cout += coutDollars(r.usage);
      });

      return {
        id: e.id, cas: e.cas, poste: e.poste,
        avis_attendu: e.reference.avis, avis_obtenus: avis, avis_stable: stable, avis_justes: avisJustes,
        echecs: echecs, criteres: criteres
      };
    });

    var taux = {
      avis_stables: part(g.avis_stables, g.entretiens_compares),
      accord_statuts: part(g.statuts_accord, g.statuts_total),
      citations_verifiees: part(g.citations_verifiees, g.citations_demandees),
      justesse_statuts: part(g.statuts_justes, g.statuts_total),
      justesse_avis: part(g.avis_justes, g.avis_total),
      non_evalues_respectes: part(g.ne_respectes, g.ne_attendus)
    };

    // Chaque critère : réussi, raté, ou « pas assez de données » (null).
    function auMoins(v, s) { return v === null ? null : v >= s - 1e-9; }
    var verdicts = {
      avis_stables: auMoins(taux.avis_stables, SEUILS.avis_stables),
      accord_statuts: auMoins(taux.accord_statuts, SEUILS.accord_statuts),
      citations_verifiees: auMoins(taux.citations_verifiees, SEUILS.citations_verifiees),
      justesse_statuts: auMoins(taux.justesse_statuts, SEUILS.justesse_statuts),
      erreurs_graves: g.statuts_total ? g.erreurs_graves <= SEUILS.erreurs_graves : null,
      non_evalues_respectes: auMoins(taux.non_evalues_respectes, SEUILS.non_evalues_respectes),
      demontres_sans_citation: g.statuts_total ? g.demontres_sans_citation <= SEUILS.demontres_sans_citation : null
    };
    var tous = Object.keys(verdicts).map(function (k) { return verdicts[k]; });
    var global = tous.some(function (v) { return v === false; }) ? false : (tous.every(function (v) { return v === true; }) ? true : null);

    return { totaux: g, taux: taux, verdicts: verdicts, reussi: global, entretiens: parEntretien, seuils: SEUILS };
  }

  // Une ligne par critère et par passage, pour Excel (séparateur « ; », accents conservés).
  function versCsv(corpus, passages) {
    function cellule(v) {
      var s = v == null ? '' : String(v);
      return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var lignes = [['entretien', 'cas', 'passage', 'modele', 'critere', 'statut_attendu', 'statut_obtenu', 'identique', 'erreur_grave',
      'citation', 'citation_verifiee', 'retrograde', 'avis_attendu', 'avis_obtenu', 'erreur'].join(';')];
    corpus.entretiens.forEach(function (e) {
      passages.filter(function (p) { return p.id === e.id; }).forEach(function (p) {
        if (!p.ok) {
          lignes.push([e.id, e.cas, p.passage, '', '', '', '', '', '', '', '', '', e.reference.avis, '', p.erreur].map(cellule).join(';'));
          return;
        }
        e.criteres.forEach(function (nom, i) {
          var c = (p.analyse.criteres || [])[i] || {};
          var attendu = e.reference.criteres[nom].statut;
          var obtenu = c.statut || NE;
          lignes.push([e.id, e.cas, p.passage, p.modele || '', nom, attendu, obtenu, obtenu === attendu ? 'oui' : 'non',
            grave(obtenu, attendu) ? 'oui' : 'non', c.citation || '', c.citation_verifiee ? 'oui' : 'non', c.retrograde ? 'oui' : 'non',
            e.reference.avis, p.analyse.avis, ''].map(cellule).join(';'));
        });
      });
    });
    return '\ufeff' + lignes.join('\r\n') + '\r\n';
  }

  // Ordre des appels : passage 1 des 12 entretiens, puis passage 2, etc. (un arrêt en cours garde des passages complets).
  function planifier(corpus, nbPassages) {
    var plan = [];
    for (var p = 1; p <= nbPassages; p++) {
      corpus.entretiens.forEach(function (e) { plan.push({ id: e.id, passage: p }); });
    }
    return plan;
  }

  // Ce qu'on envoie à la fonction pour un entretien du corpus (jamais la grille de référence).
  function requete(e) {
    return { poste: e.poste, contrat: e.contrat, niveau: e.niveau, annonce: e.annonce, recruteur: 'Manon', criteres: e.criteres, transcription: e.transcription };
  }

  var M = { calculer: calculer, versCsv: versCsv, planifier: planifier, requete: requete, coutDollars: coutDollars, grave: grave, SEUILS: SEUILS, PRIX: PRIX };
  if (typeof module !== 'undefined' && module.exports) module.exports = M;
  else racine.JWMetriques = M;
})(typeof window !== 'undefined' ? window : this);
