-- Ciné-club (unboxd) : index pour que la tâche toutes les 5 minutes ne parcoure pas
-- des tables entières (D1 gratuit : 5 millions de lignes lues par jour).
CREATE INDEX IF NOT EXISTS lb_films_avg_at ON lb_films (avg_at);
CREATE INDEX IF NOT EXISTS lb_ratings_film ON lb_ratings (film);
CREATE INDEX IF NOT EXISTS lb_watchlist_film ON lb_watchlist (film);
