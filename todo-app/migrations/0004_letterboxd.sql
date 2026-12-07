-- Ciné-club (../letterboxd/, voir worker/letterboxd.ts) : statistiques
-- Letterboxd entre amis.
--
-- Pas de compte : un groupe s'ouvre par son identifiant aléatoire, transmis
-- par lien. Les données des membres sont publiques sur Letterboxd ; le Worker
-- les relit chaque semaine (flux RSS, et pages du profil quand Letterboxd les
-- laisse lire), ou on les importe depuis l'export Letterboxd.

CREATE TABLE lb_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE lb_group_members (
  group_id TEXT NOT NULL,
  username TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (group_id, username)
);
CREATE INDEX lb_group_members_username ON lb_group_members (username);

-- Un compte Letterboxd, partagé par tous les groupes où il figure.
CREATE TABLE lb_members (
  username TEXT PRIMARY KEY,
  display_name TEXT,
  -- JSON : clés de films (lb_films.key) des favoris du profil ; NULL = inconnus.
  favorites TEXT,
  -- 'pending' | 'ok' (le compte existe) | 'missing' (le flux répond 404).
  status TEXT NOT NULL DEFAULT 'pending',
  -- 'none' (pas encore lu) | 'ok' (historique complet lu) | 'blocked' (Letterboxd refuse la lecture des pages).
  profile TEXT NOT NULL DEFAULT 'none',
  rss_at INTEGER,
  profile_at INTEGER,
  imported_at INTEGER,
  next_sync_at INTEGER NOT NULL DEFAULT 0,
  -- JSON : où en est la lecture des pages du profil, d'un passage du cron au suivant.
  crawl TEXT
);

-- Un film. `key` est son identifiant Letterboxd (slug) quand on le connaît,
-- sinon `boxd:<code>` (lien court de l'export), fusionné plus tard.
CREATE TABLE lb_films (
  key TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  year INTEGER,
  -- Titre et année normalisés : rapprocher les films de l'export de ceux du flux.
  norm TEXT NOT NULL,
  -- Code du lien court boxd.it (l'« lid » des grilles, l'identifiant de l'export).
  boxd TEXT,
  tmdb INTEGER,
  -- Moyenne Letterboxd (sur 5) ; avg_at : dernière tentative de lecture.
  avg REAL,
  avg_at INTEGER
);
CREATE INDEX lb_films_norm ON lb_films (norm);
CREATE INDEX lb_films_boxd ON lb_films (boxd);

CREATE TABLE lb_ratings (
  username TEXT NOT NULL,
  film TEXT NOT NULL,
  rating REAL NOT NULL,
  -- 'rss' | 'profile' | 'import'
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, film)
);

CREATE TABLE lb_watchlist (
  username TEXT NOT NULL,
  film TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, film)
);

-- Petits réglages du Worker : clé → valeur (ex. pause après un refus de Letterboxd).
CREATE TABLE lb_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
