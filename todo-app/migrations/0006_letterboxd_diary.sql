-- unboxd : le journal récent des membres, pour l'écran « Séances ».
--
-- Une ligne par entrée du flux RSS (un film vu deux fois en a deux), gardée
-- 120 jours. Le flux est relu toutes les 6 heures environ, sans les pages du
-- profil.
CREATE TABLE lb_diary (
  username TEXT NOT NULL,
  -- guid de l'entrée (letterboxd-watch-…, letterboxd-review-…), sinon son lien.
  id TEXT NOT NULL,
  film TEXT NOT NULL,
  -- Jour du visionnage « AAAA-MM-JJ » saisi par la personne (peut manquer).
  watched TEXT,
  -- Date de publication de l'entrée (ms).
  at INTEGER NOT NULL,
  rating REAL,
  liked INTEGER NOT NULL DEFAULT 0,
  rewatch INTEGER NOT NULL DEFAULT 0,
  review TEXT,
  spoiler INTEGER NOT NULL DEFAULT 0,
  poster TEXT,
  PRIMARY KEY (username, id)
);
CREATE INDEX lb_diary_at ON lb_diary (username, at);
CREATE INDEX lb_diary_film ON lb_diary (film);
-- Relecture légère du flux : les membres lus il y a le plus longtemps.
CREATE INDEX lb_members_rss_at ON lb_members (rss_at);
