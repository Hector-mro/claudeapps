/* unboxd — l'écran « Séances » : le journal récent du groupe.
 *
 * Fonctions pures, comme stats.js : elles prennent le groupe tel que le
 * serveur l'envoie (`diary`, voir todo-app/worker/letterboxd.ts) et les
 * données préparées par `prepare`, et rendent des objets sans rien afficher.
 * Testées par tests/feed.test.mjs.
 *
 * Chaque séance est accompagnée de ce que le groupe en sait déjà (notes des
 * autres, envies, écart au public), et la semaine écoulée est résumée en
 * quelques « faits » : films vus en commun, coups de cœur, gros désaccords,
 * séries de jours, marathons.
 */

const DAY_MS = 24 * 3600 * 1000;

/** « AAAA-MM-JJ » du jour local d'un instant. */
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Nombre de jours entre deux clés « AAAA-MM-JJ » (b − a), sans souci d'heure d'été. */
export function daysBetween(a, b) {
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / DAY_MS);
}

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS);
  return t.toISOString().slice(0, 10);
}

/**
 * Les entrées du journal, enrichies. `data` vient de `prepare(group)`.
 * Renvoie null si le serveur n'envoie pas encore le journal.
 */
export function diaryEntries(group, data) {
  if (!Array.isArray(group.diary)) return null;
  const byUser = new Map(data.people.map((p) => [p.username, p]));
  const out = [];
  for (const row of group.diary) {
    const [username, key, watched, at, rating, liked, rewatch, review, spoiler, poster] = row;
    const person = byUser.get(username);
    const film = data.films.get(key);
    if (!person || !film) continue;
    out.push({
      person,
      film,
      day: watched || dayKey(at),
      at,
      rating: typeof rating === 'number' ? rating : null,
      liked: !!liked,
      rewatch: !!rewatch,
      review: review || null,
      spoiler: !!spoiler,
      poster: typeof poster === 'string' && poster.startsWith('https://a.ltrbxd.com/') ? poster : null,
    });
  }
  out.sort((a, b) => (a.day === b.day ? b.at - a.at : a.day < b.day ? 1 : -1));
  return out;
}

/** Ce que le groupe sait déjà du film d'une séance. */
export function annotate(entry, data) {
  const { person, film } = entry;
  const others = data.people
    .filter((p) => p !== person && p.ratings.has(film.key))
    .map((p) => ({ name: p.name, rating: p.ratings.get(film.key) }));
  const wanted = data.people.filter((p) => p !== person && p.watchlist.has(film.key)).map((p) => p.name);
  const r = entry.rating;
  let clash = null;
  if (r !== null) {
    for (const o of others) {
      const gap = Math.abs(o.rating - r);
      if (gap >= 2 && (!clash || gap > clash.gap)) clash = { name: o.name, rating: o.rating, gap };
    }
  }
  const vsPublic = r !== null && film.avg !== null && Math.abs(r - film.avg) >= 1.5 ? r - film.avg : null;
  return {
    others,
    wanted,
    ownWish: person.watchlist.has(film.key),
    first: others.length === 0 && !entry.rewatch,
    clash,
    vsPublic,
    favorite: (r !== null && r >= 4.5 && entry.liked) || r === 5,
  };
}

/**
 * Le fil : les séances des `days` derniers jours, groupées par jour, du plus
 * récent au plus ancien. S'il y en a trop peu, les 20 dernières quel que soit
 * leur âge, pour que l'écran ne soit pas vide après des vacances.
 */
export function buildFeed(group, data, { now = Date.now(), days = 30 } = {}) {
  const all = diaryEntries(group, data);
  if (all === null) return null;
  const today = dayKey(now);
  const from = addDays(today, -days + 1);
  let entries = all.filter((e) => e.day >= from && e.day <= today);
  const older = entries.length < 8;
  if (older) entries = all.slice(0, 20);
  for (const e of entries) e.notes = annotate(e, data);
  const byDay = [];
  for (const e of entries) {
    const last = byDay[byDay.length - 1];
    if (last && last.day === e.day) last.entries.push(e);
    else byDay.push({ day: e.day, ago: daysBetween(e.day, today), entries: [e] });
  }
  return {
    today,
    older,
    total: entries.length,
    days: byDay,
    facts: weekFacts(all, data, today),
    quiet: quietMembers(all, data, today),
  };
}

/** Les faits marquants des 7 derniers jours, les plus parlants d'abord. */
export function weekFacts(all, data, today) {
  const from = addDays(today, -6);
  const week = all.filter((e) => e.day >= from && e.day <= today);
  const facts = [];
  if (week.length === 0) return facts;

  // Résumé : combien, qui, quelle moyenne.
  const count = new Map();
  for (const e of week) count.set(e.person.name, (count.get(e.person.name) || 0) + 1);
  const rated = week.filter((e) => e.rating !== null);
  const mean = rated.length ? rated.reduce((s, e) => s + e.rating, 0) / rated.length : null;
  const ranking = [...count.entries()].sort((a, b) => b[1] - a[1]);
  facts.push({ kind: 'summary', films: week.length, people: count.size, mean, top: ranking[0][1] >= 2 && (ranking.length === 1 || ranking[0][1] > ranking[1][1]) ? { name: ranking[0][0], n: ranking[0][1] } : null });

  // Un même film vu par plusieurs personnes dans le mois : séance commune ?
  const month = all.filter((e) => daysBetween(e.day, today) < 30);
  const byFilm = new Map();
  for (const e of month) {
    const list = byFilm.get(e.film.key) || [];
    if (!list.some((x) => x.person === e.person)) list.push(e);
    byFilm.set(e.film.key, list);
  }
  const shared = [...byFilm.values()]
    .filter((list) => list.length >= 2 && list.some((e) => e.day >= from))
    .sort((a, b) => b.length - a.length || (a[0].day < b[0].day ? 1 : -1));
  for (const list of shared.slice(0, 2)) {
    const daysApart = Math.abs(daysBetween(list[list.length - 1].day, list[0].day));
    facts.push({ kind: 'shared', film: list[0].film, who: list.map((e) => ({ name: e.person.name, rating: e.rating })).reverse(), daysApart });
  }

  // Coup de cœur : la meilleure note de la semaine (aimée de préférence).
  const best = [...rated].sort((a, b) => b.rating - a.rating || Number(b.liked) - Number(a.liked) || b.at - a.at)[0];
  if (best && best.rating >= 4) facts.push({ kind: 'best', entry: best });

  // Le plus gros désaccord avec la note d'un autre membre.
  let clash = null;
  for (const e of rated) {
    for (const p of data.people) {
      if (p === e.person || !p.ratings.has(e.film.key)) continue;
      const gap = Math.abs(p.ratings.get(e.film.key) - e.rating);
      if (gap >= 2 && (!clash || gap > clash.gap)) clash = { entry: e, other: { name: p.name, rating: p.ratings.get(e.film.key) }, gap };
    }
  }
  if (clash) facts.push({ kind: 'clash', ...clash });

  // Marathon : 3 films ou plus le même jour.
  const perDay = new Map();
  for (const e of week) {
    const k = `${e.person.username}|${e.day}`;
    perDay.set(k, { person: e.person, day: e.day, n: (perDay.get(k)?.n || 0) + 1 });
  }
  const marathon = [...perDay.values()].filter((x) => x.n >= 3).sort((a, b) => b.n - a.n)[0];
  if (marathon) facts.push({ kind: 'marathon', name: marathon.person.name, n: marathon.n, day: marathon.day });

  // Série : jours d'affilée avec au moins un film, jusqu'à aujourd'hui ou hier.
  let streak = null;
  for (const p of data.people) {
    const daysSeen = new Set(all.filter((e) => e.person === p).map((e) => e.day));
    let start = daysSeen.has(today) ? today : addDays(today, -1);
    let n = 0;
    while (daysSeen.has(start)) { n++; start = addDays(start, -1); }
    if (n >= 3 && (!streak || n > streak.n)) streak = { name: p.name, n };
  }
  if (streak) facts.push({ kind: 'streak', ...streak });

  return facts;
}

/** Les membres sans séance depuis 3 semaines (mais qui en ont déjà eu dans le journal reçu). */
export function quietMembers(all, data, today) {
  const last = new Map();
  for (const e of all) if (!last.has(e.person)) last.set(e.person, e.day);
  return data.people
    .filter((p) => !last.has(p) || daysBetween(last.get(p), today) >= 21)
    .map((p) => ({ name: p.name, days: last.has(p) ? daysBetween(last.get(p), today) : null }));
}
