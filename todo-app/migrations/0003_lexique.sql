-- Rappel quotidien de Lexique (../lexique/, voir worker/lexique.ts).
--
-- Une ligne par téléphone qui a activé le rappel. Lexique n'a pas de compte :
-- l'adresse d'abonnement, que seul ce téléphone connaît, sert d'identifiant.
-- `days` est le calendrier que l'application calcule et renvoie à chaque
-- changement : pour les jours qui viennent, combien de cartes seront à revoir
-- et combien de nouvelles attendent. Aucun mot n'est envoyé, seulement des
-- nombres.
CREATE TABLE lexique_reminders (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  -- Heure locale du rappel, 0 à 23.
  hour INTEGER NOT NULL,
  -- JSON : [{ "date": "2026-12-06", "due": 12, "fresh": 5 }, …]
  days TEXT NOT NULL,
  -- Date locale (YYYY-MM-DD) du dernier rappel traité pour ce téléphone.
  last_sent_date TEXT,
  updated_at INTEGER NOT NULL
);
