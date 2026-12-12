-- Les films qu'une seule personne veut voir ne sont plus lus (avg_at = 0) :
-- l'index des films sans pays ne garde que les films déjà lus au moins une
-- fois (avg_at > 0), ceux qui n'ont jamais été lus passant par lb_films_avg_at.
DROP INDEX IF EXISTS lb_films_no_country;
CREATE INDEX lb_films_no_country ON lb_films (key) WHERE countries IS NULL AND avg_at > 0;
