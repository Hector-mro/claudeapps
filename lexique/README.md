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

Chaque résultat, et chaque carte retournée en révision, a aussi un lien
vers **WordReference** : il n'offre pas d'API utilisable depuis une page
web, le lien ouvre donc simplement l'article dans le navigateur.

La recherche demande donc du réseau ; les révisions, non.

## Répétition espacée

Façon SM-2 (Anki), avec un **niveau** par carte :

- une carte nouvelle passe par deux étapes d'apprentissage (1 min, 10 min) ;
- ensuite, chaque bonne réponse multiplie l'intervalle par la facilité de la
  carte (2,5 au départ, entre 1,3 et 3) et par un bonus de niveau : le
  niveau monte à chaque révision réussie d'affilée, et le bonus va de ×1
  (niveau 0) à ×1,4 (niveau 5). Une carte bien installée s'espace donc de
  plus en plus vite : 1 j, 3 j, 8 j, 3 semaines, 2 mois, 7 mois… (deux ans
  au plus) ;
- un oubli renvoie la carte en réapprentissage, divise son intervalle par
  deux et remet son niveau à zéro.

Dans une séance, une carte passe **deux fois au plus**. Ratée, elle revient
en fin de séance, une fois toutes les autres cartes vues, et jamais avant le
délai affiché sous le bouton (« 10 min ») ; si plus aucune carte n'est prête,
la séance s'arrête et dit quand la suivante le sera. À ce second passage, si elle est encore ratée,
elle est reprise le lendemain. La séance s'arrête quand plus aucune carte
n'est à revoir avant le lendemain : on ne peut pas tourner en boucle.
Les journées changent à 4 h du matin. 20 nouvelles cartes par jour et par
liste au plus.

## Rappel quotidien

Écran Réviser › Rappel quotidien : une notification chaque jour à l'heure
choisie, seulement s'il y a des cartes à revoir ou des nouvelles qui
attendent (« 12 cartes à revoir et 5 nouvelles. »). Toucher la notification
ouvre les listes ; le chiffre sur l'icône donne les cartes à revoir.

Sur iPhone, il faut l'application ajoutée à l'écran d'accueil (iOS 16.4 et
plus) : Safari seul ne reçoit pas de notifications.

L'envoi est fait par le serveur de l'application Tâches
(`todo-app/worker/lexique.ts`). Le téléphone lui confie son abonnement push,
l'heure choisie et, pour les trois semaines à venir, le nombre de cartes à
revoir et de nouvelles jour par jour — des nombres, jamais les mots. Ce
calendrier est renvoyé à chaque changement (`assets/reminder.js`).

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
| `assets/reminder.js` | rappel quotidien : abonnement push, calendrier envoyé au serveur |
| `assets/app.js` | interface |
| `assets/styles.css` | styles (clair / sombre selon le système) |
| `sw.js` | hors ligne (réseau d'abord, cache en repli) ; affiche le rappel |
