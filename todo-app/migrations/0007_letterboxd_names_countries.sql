-- unboxd : noms choisis dans le groupe, pays et langue des films.

-- Le nom affiché pour ce membre dans ce groupe (« Léa » plutôt que « lea_92 ») ; NULL = celui de Letterboxd.
ALTER TABLE lb_group_members ADD COLUMN alias TEXT;

-- Pays de production (JSON : noms anglais de Letterboxd, dans son ordre) et langue
-- principale, lus sur la page du film. NULL = pas encore lus ; '[]' = page lue, rien d'indiqué.
ALTER TABLE lb_films ADD COLUMN countries TEXT;
ALTER TABLE lb_films ADD COLUMN language TEXT;
-- Les films dont le pays reste à lire : index partiel, pour ne pas parcourir toute la table à chaque passage.
CREATE INDEX lb_films_no_country ON lb_films (key) WHERE countries IS NULL;
