# 🎞️ Unboxd

Les notes Letterboxd d'un groupe d'amis, comparées : la feuille « Statistiques
Letterboxd entre amis » devenue application, à ajouter à l'écran d'accueil.

## Usage

- **Groupes** : un groupe a un nom et des comptes Letterboxd. Chaque groupe a
  sa propre feuille, où seuls ses membres apparaissent.
- **Noms** : chacun apparaît sous son nom Letterboxd complet ; dans l'écran
  Membres, toucher un nom permet de le changer pour tout le groupe (vide :
  retour au nom Letterboxd).
- **Ajouter un membre** : taper un pseudo ou un nom ; la liste propose les
  comptes trouvés sur Letterboxd, on touche le bon. Un pseudo qui n'existe
  pas ne peut donc pas être ajouté.
- **Partager** : écran Membres → Partager. Ouvrir le lien ajoute le groupe à
  ce téléphone. Pas de compte : quiconque a le lien voit et modifie le groupe.
- **Hors ligne** : la dernière version reçue de chaque groupe reste lisible.

## Séances

L'écran d'ouverture d'un groupe : le journal Letterboxd récent de ses membres
(30 derniers jours, ou les 20 dernières séances s'il y en a peu), jour par
jour, avec l'affiche, la note, le cœur, le revisionnage et le début de la
critique, coupée à quatre lignes : la toucher l'affiche en entier (masquée si elle contient des spoilers). Chaque séance dit ce que le
groupe en sait déjà : notes des autres (en orange en cas de gros désaccord),
« dans les envies de… », premier du groupe à le voir, écart à la moyenne
Letterboxd. En tête, « Cette semaine » : combien de films, qui mène, films vus
par plusieurs, coup de cœur, plus gros désaccord, marathon, série de jours.
En bas, qui n'a rien vu depuis trois semaines. Calculé sur le téléphone
(`assets/feed.js`) à partir du flux RSS, relu toutes les 6 heures environ.

## Statistiques

Une page par analyse : on passe de l'une à l'autre en glissant le doigt, ou
en touchant son nom dans la barre d'onglets. Le glissement est le défilement
natif du navigateur (scroll-snap), sans JavaScript pendant le geste ; la page
ouverte est gardée dans l'adresse (`#/g/<id>/stats/<page>`).

Mêmes analyses que la feuille d'origine, calculées sur le téléphone
(`assets/stats.js`) :

1. **Profils de notation** : nombre de notes, moyenne, médiane, écart-type,
   part de 4★ et plus, répartition des demi-étoiles.
2. **Paires** : films communs, corrélation de Spearman, qui note plus haut,
   désaccord moyen ; les plus gros désaccords.
2 bis. **Mêmes notes** : pour chaque paire, combien de films notés exactement
   pareil sur combien en commun, et les 5 mieux notés sur Letterboxd ; à trois
   ou plus, les films notés pareil par tout le groupe.
3. **Face au public** : écart à la moyenne Letterboxd, test de Wilcoxon,
   pente, corrélation ; les avis les plus à contre-courant.
4. **Favoris** : ceux du profil (sinon les 4 mieux notés) et ce qu'en pensent
   les autres.
5. **Sévérité** : modèle mixte `note ~ personne + (1 | film)`, ajusté par
   maximum de vraisemblance, avec marge d'erreur.
6. **Époques** : notes par décennie de sortie.
6 bis. **Pays** : part de chaque pays (le premier listé par Letterboxd) et de
   chaque langue principale dans les films notés de chacun. Lus sur la page
   de chaque film, par le serveur ou par « Collecter ».
7. **Envies** : listes d'envies, envies communes, proximité (Jaccard),
   films à voir en priorité.

## D'où viennent les données

Le serveur est le Worker de Tâches (`../todo-app/worker/letterboxd.ts`),
qui garde les groupes et relit chaque membre une fois par semaine, tous la
même nuit (lundi, 3 h UTC) pour que les membres d'un groupe restent à la même
date :

- son **flux RSS** (`letterboxd.com/<pseudo>/rss/`) : ses 50 dernières
  entrées de journal. Il répond toujours, et il est relu toutes les 6 heures
  environ pour l'écran Séances ;
- les **pages de son profil** (tous ses films notés, sa liste d'envies, ses
  favoris) et la **page de chaque film** (moyenne Letterboxd, pays, langue),
  quand Letterboxd les laisse lire. Seuls les films vus par quelqu'un, ou
  voulus par au moins deux membres, ont leur page lue : un film qu'une seule
  personne veut voir n'en a pas besoin. Elles peuvent être protégées par un défi
  anti-robot : le serveur s'arrête alors un jour, sans chercher à le
  contourner ;
- le **favori « Collecter »**, lancé depuis letterboxd.com sur un ordinateur
  (écran Membres : glisser le bouton dans la barre de favoris). Il lit les
  mêmes pages dans le navigateur de la personne, au rythme d'une lecture
  (300 ms entre deux pages, 4 pages de films à la fois au plus), s'arrête au
  premier refus et envoie ce qu'il a lu au serveur ; si le navigateur bloque
  l'envoi, il télécharge un fichier .json à importer dans l'écran Membres ;
- son **export Letterboxd**, importé depuis l'écran Membres quand les pages
  restent fermées : sur letterboxd.com, *Settings → Data → Export your data*,
  puis « Importer » sur sa ligne (l'archive .zip entière, ou `ratings.csv` et
  `watchlist.csv`). L'archive est lue dans le téléphone ; seules les notes,
  la liste d'envies et les favoris sont envoyés. Les nouvelles notes s'y
  ajoutent ensuite chaque semaine par le flux.

La feuille indique pour qui seul le flux est lu.

## Fichiers

- `index.html`, `manifest.webmanifest`, `sw.js`, `icons/` : l'application
  installable ; `sw.js` met en cache l'application (réseau d'abord).
- `assets/app.js` : écrans et rendu ; `assets/api.js` : appels au serveur et
  mémoire du téléphone (`cineclub.groups`, `cineclub.group.<id>`) ;
  `assets/stats.js` : les calculs, purs ; `assets/feed.js` : l'écran Séances, pur aussi ; `assets/export.js` : lecture de
  l'export (ZIP et CSV, sans bibliothèque) ; `assets/collect.js` : le favori
  « Collecter », jamais chargé par l'application, qui en fait un lien
  `javascript:` par groupe.
- `assets/fonts/` : Source Serif 4 (licence OFL), pour les titres.
- `tests/stats.test.mjs`, `tests/feed.test.mjs` :
  `node --test letterboxd/tests/stats.test.mjs letterboxd/tests/feed.test.mjs`
  (lancé aussi avant chaque publication ; non publié).

En développement, `localStorage['cineclub.api'] = 'http://127.0.0.1:8787'`
fait parler l'application au Worker local (`npm run worker:dev` dans
`todo-app/`) ; `LETTERBOXD_ORIGIN` dans `todo-app/.dev.vars` peut le faire
lire un faux Letterboxd local.
