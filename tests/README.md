# Tests techniques de Jobwin (phase 0)

Deux branches, préparées le 19 décembre 2026, rien n'est en ligne :

| Branche | Contenu | Destination |
|---|---|---|
| `mesure-couts` | `jw-usage.js`, `netlify/functions/usage-log.js`, 6 lignes dans `app.html` | Peut aller sur le site après le feu vert d'Idriss |
| `tests-techniques` | `mesure-couts` + banc d'essai de l'avis de Manon + tous les tests | Aperçu de test seulement, jamais fusionnée dans `main` |

## 1. Mesure des coûts (`mesure-couts`)

Une ligne anonyme par parcours (pré-entretien, entretien complet), terminé ou abandonné, dans `funnel_events` (`event = 'usage'`).
Elle ne contient que des nombres : caractères lus à voix haute, appels et quantités de texte de l'IA, secondes d'écoute du micro, durée.
Aucun CV, aucune réponse, aucune voix, aucun e-mail, aucune adresse IP. `meta.env` vaut `prod` sur jobwin.fr, `test` ailleurs.

Pour revenir en arrière : retirer la ligne `<script src="/jw-usage.js">` de `app.html` suffit (les autres appels sont protégés et ne font rien sans elle).

## 2. Banc d'essai de l'avis de Manon (`tests-techniques`)

- `netlify/functions/avis-manon.js` : l'avis de fin d'entretien. Température 0, citations vérifiées mot à mot dans les répliques du candidat, avis global calculé à partir des statuts (jamais laissé à l'IA). Pas encore appelé par l'app.
- `tests/avis/corpus.json` : 12 entretiens fictifs et leur grille de référence, écrite avant tout test.
- `tests/avis/metriques.js` : calcul des résultats et des seuils.
- `test-avis.html` : page non référencée qui lance 12 analyses (1 passage) ou 60 (5 passages) et affiche les résultats. Moins de 1 $ de crédits IA pour le test complet.

Seuils : même avis à chaque passage pour les 12 entretiens ; statuts identiques d'un passage à l'autre à 95 % ou plus ; 100 % des citations retrouvées ; statuts identiques à la grille à 90 % ou plus ; zéro erreur grave (Démontré ↔ Non démontré) ; aucun sujet non abordé noté.

## Lancer les tests hors ligne

```
node --test tests/unit/*.test.js
```

Aucun appel réseau, aucune dépense : l'IA, Supabase et le navigateur sont simulés.
