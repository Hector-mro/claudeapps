# 📖 Lexique

Comprendre un mot anglais ou espagnol pendant une lecture, et l'apprendre
ensuite en cartes recto / verso à répétition espacée.

## Usage

- **Chercher** : choisir la langue (le choix est retenu), taper le mot,
  Entrée. La traduction française s'affiche, avec la nature du mot, des
  exemples traduits, puis la définition dans la langue du mot. Une forme
  conjuguée ou au pluriel (« hablaba », « barked ») mène directement au mot
  de base (« hablar », « bark »).
- **Apprendre** : un geste ajoute le mot à la liste de sa langue, avec un
  verso déjà rempli (premières traductions, un exemple, la définition
  d'origine). « Modifier la carte » permet de le retoucher.
- **Réviser** : une liste par langue, le nombre de cartes à revoir et de
  nouvelles. Afficher la réponse, puis *À revoir*, *Difficile*, *Bien* ou
  *Facile* ; l'intervalle suivant est écrit sous chaque bouton. Au clavier :
  espace pour retourner, 1 à 4 pour répondre.
- **Lien direct** : `lexique/?q=hechizo&l=es` ouvre la recherche sur ce mot
  (utile pour un raccourci iOS), `lexique/?v=reviser` ouvre les listes.

## Sources

Interrogées depuis le navigateur, sans clé ni serveur :

1. **Wiktionnaire** (fr.wiktionary.org) : ses articles sur les mots anglais
   et espagnols donnent des définitions en français — la traduction.
2. **Wiktionary** anglais / **Wikcionario** : la définition dans la langue
   du mot ; sert aussi à retrouver le mot de base d'une forme fléchie.
3. **MyMemory** : traduction automatique, seulement quand aucun dictionnaire
   n'a d'entrée (expression de plusieurs mots, mot rare).

La recherche demande donc du réseau ; les révisions, non.

## Répétition espacée

Façon SM-2 (Anki simplifié) : deux étapes d'apprentissage (1 min, 10 min)
revues dans la séance, puis des intervalles en jours multipliés par la
facilité de la carte (2,5 au départ). Un oubli renvoie la carte en
réapprentissage et divise son intervalle par deux. 20 nouvelles cartes par
jour et par liste au plus.

## Données

Tout reste dans le `localStorage` de l'appareil (clé `lexique.v1`). Sur
iPhone, ajouter Lexique à l'écran d'accueil (Partager → Sur l'écran
d'accueil) : Safari peut effacer les données d'un site simplement visité
après quelques jours sans visite, pas celles d'une application installée.
L'export / import JSON (écran Réviser) sert de sauvegarde et de passage
d'un appareil à l'autre.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `assets/lookup.js` | interrogation et lecture des dictionnaires |
| `assets/store.js` | cartes, planification, historique, sauvegarde |
| `assets/app.js` | interface |
| `assets/styles.css` | styles (clair / sombre selon le système) |
| `sw.js` | hors ligne : réseau d'abord pour le code, cache en repli |
