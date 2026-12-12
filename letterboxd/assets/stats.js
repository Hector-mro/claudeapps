/* unboxd — les calculs.
 *
 * Fonctions pures : elles prennent les données d'un groupe telles que le
 * serveur les envoie (todo-app/worker/letterboxd.ts, `GroupData`) et
 * rendent des nombres, sans rien afficher. Testées par tests/stats.test.mjs.
 *
 * Mêmes analyses que la feuille d'origine : profils de notation, paires,
 * écart à la moyenne Letterboxd (Wilcoxon), favoris, modèle mixte
 * (note ~ personne + (1 | film)), époques, listes d'envies.
 */

// ------------------------------------------------------------------ outils

export function mean(xs) {
  if (xs.length === 0) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

export function median(xs) {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Écart-type de l'échantillon (n − 1). */
export function sd(xs) {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) ** 2;
  return Math.sqrt(s / (xs.length - 1));
}

/** Rangs moyens (les ex æquo partagent la moyenne de leurs rangs), à partir de 1. */
export function ranks(xs) {
  const order = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const r = new Array(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[order[k][1]] = avg;
    i = j + 1;
  }
  return r;
}

export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return NaN;
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx === 0 || syy === 0 ? NaN : sxy / Math.sqrt(sxx * syy);
}

export function spearman(xs, ys) {
  return pearson(ranks(xs), ranks(ys));
}

/** Pente de la droite des moindres carrés de y en fonction de x. */
export function slope(xs, ys) {
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < xs.length; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
  }
  return sxx === 0 ? NaN : sxy / sxx;
}

/** Fonction de répartition de la loi normale (approximation d'Abramowitz et Stegun, 7.1.26). */
export function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Test des rangs signés de Wilcoxon (bilatéral), approximation normale avec
 * correction des ex æquo et de continuité, comme `wilcox.test` de R quand
 * l'échantillon a des ex æquo. Les différences nulles sont écartées.
 */
export function wilcoxon(diffs) {
  const d = diffs.filter((x) => x !== 0 && Number.isFinite(x));
  const n = d.length;
  if (n < 5) return NaN;
  const r = ranks(d.map(Math.abs));
  let wPlus = 0;
  for (let i = 0; i < n; i++) if (d[i] > 0) wPlus += r[i];
  const counts = new Map();
  for (const x of r) counts.set(x, (counts.get(x) || 0) + 1);
  let ties = 0;
  for (const t of counts.values()) ties += t ** 3 - t;
  const mu = (n * (n + 1)) / 4;
  const variance = (n * (n + 1) * (2 * n + 1)) / 24 - ties / 48;
  if (variance <= 0) return NaN;
  const diff = wPlus - mu;
  const z = (diff - 0.5 * Math.sign(diff)) / Math.sqrt(variance);
  return Math.min(1, 2 * (1 - normalCdf(Math.abs(z))));
}

/** Résout A x = b (pivot de Gauss partiel). Renvoie null si A est singulière. */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function inverse(A) {
  const n = A.length;
  const cols = [];
  for (let j = 0; j < n; j++) {
    const e = new Array(n).fill(0);
    e[j] = 1;
    const x = solve(A, e);
    if (!x) return null;
    cols.push(x);
  }
  return A.map((_, i) => cols.map((col) => col[i]));
}

// ------------------------------------------------------------------ données

/**
 * Prépare les données du serveur : membres dans l'ordre du groupe, notes par
 * personne (Map clé → note), films (Map clé → { title, year, avg }).
 */
export function prepare(group) {
  const films = new Map();
  for (const [key, [title, year, avg, countries, language]] of Object.entries(group.films || {})) {
    films.set(key, {
      key,
      title: title || 'Film sans titre',
      year: year ?? null,
      avg: avg ?? null,
      // null : pas encore lus ; [] : Letterboxd n'en indique pas.
      countries: Array.isArray(countries) ? countries : null,
      language: language ?? null,
    });
  }
  const people = group.members
    .filter((m) => m.status !== 'missing')
    .map((m) => {
      const ratings = new Map();
      for (const [key, r] of group.ratings[m.username] || []) if (films.has(key)) ratings.set(key, r);
      const watchlist = new Set((group.watchlist[m.username] || []).filter((k) => films.has(k)));
      return {
        username: m.username,
        name: memberName(m),
        ratings,
        watchlist,
        favorites: m.favorites ? m.favorites.filter((k) => films.has(k)) : null,
        member: m,
      };
    });
  return { people, films };
}

/** Le nom choisi dans le groupe, sinon le nom affiché sur Letterboxd (en entier), sinon le pseudo. */
export function memberName(member) {
  return (member.alias || member.displayName || member.username).trim();
}

// ------------------------------------------------------------------ 1. profils

export const HALF_STARS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

export function profiles(data) {
  return data.people.map((p) => {
    const rs = [...p.ratings.values()];
    const dist = HALF_STARS.map((h) => rs.filter((r) => r === h).length);
    return {
      name: p.name,
      n: rs.length,
      mean: mean(rs),
      median: median(rs),
      sd: sd(rs),
      high: rs.length ? rs.filter((r) => r >= 4).length / rs.length : NaN,
      dist,
    };
  });
}

export function summary(data) {
  const distinct = new Set();
  let total = 0;
  for (const p of data.people) {
    total += p.ratings.size;
    for (const k of p.ratings.keys()) distinct.add(k);
  }
  const everyone = data.people.length >= 2 ? [...distinct].filter((k) => data.people.every((p) => p.ratings.has(k))).length : 0;
  return { people: data.people.map((p) => p.name), ratings: total, films: distinct.size, seenByAll: everyone };
}

// ------------------------------------------------------------------ 2. paires

/** Sous ce seuil d'écart moyen, aucun des deux ne note plus haut. */
export const TIE = 0.025;

export function pairs(data) {
  const out = [];
  const ps = data.people;
  for (let i = 0; i < ps.length; i++) {
    for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i];
      const b = ps[j];
      const xs = [];
      const ys = [];
      for (const [k, r] of a.ratings) {
        if (b.ratings.has(k)) {
          xs.push(r);
          ys.push(b.ratings.get(k));
        }
      }
      if (xs.length === 0) continue;
      const diff = mean(xs.map((x, k) => x - ys[k]));
      out.push({
        a: a.name,
        b: b.name,
        n: xs.length,
        rho: xs.length >= 3 ? spearman(xs, ys) : NaN,
        higher: Math.abs(diff) < TIE ? null : diff > 0 ? a.name : b.name,
        by: Math.abs(diff),
        gap: mean(xs.map((x, k) => Math.abs(x - ys[k]))),
      });
    }
  }
  return out.sort((x, y) => y.n - x.n || x.a.localeCompare(y.a));
}

/**
 * Les films notés exactement pareil : pour chaque paire, combien sur combien
 * de films communs, et les `top` mieux notés sur Letterboxd ; puis, à trois
 * ou plus, les films vus et notés pareil par tout le groupe.
 */
export function sameRatings(data, top = 5) {
  const byAvg = (x, y) => (y.film.avg ?? -1) - (x.film.avg ?? -1) || x.film.title.localeCompare(y.film.title);
  const out = { pairs: [], all: null };
  const ps = data.people;
  for (let i = 0; i < ps.length; i++) {
    for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i];
      const b = ps[j];
      let n = 0;
      const same = [];
      for (const [k, r] of a.ratings) {
        if (!b.ratings.has(k)) continue;
        n++;
        if (b.ratings.get(k) === r) same.push({ film: data.films.get(k), rating: r });
      }
      if (n === 0) continue;
      out.pairs.push({ a: a.name, b: b.name, n, same: same.length, share: same.length / n, films: same.sort(byAvg).slice(0, top) });
    }
  }
  out.pairs.sort((x, y) => y.share - x.share || y.same - x.same || x.a.localeCompare(y.a));
  const rated = ps.filter((p) => p.ratings.size > 0);
  if (rated.length >= 3) {
    let n = 0;
    const same = [];
    for (const [k, r] of rated[0].ratings) {
      if (!rated.every((p) => p.ratings.has(k))) continue;
      n++;
      if (rated.every((p) => p.ratings.get(k) === r)) same.push({ film: data.films.get(k), rating: r });
    }
    out.all = { people: rated.length, n, same: same.length, films: same.sort(byAvg).slice(0, top) };
  }
  return out;
}

export function disagreements(data, limit = 10) {
  const out = [];
  for (const film of data.films.values()) {
    const notes = data.people.filter((p) => p.ratings.has(film.key)).map((p) => ({ name: p.name, rating: p.ratings.get(film.key) }));
    if (notes.length < 2) continue;
    const rs = notes.map((n) => n.rating);
    const range = Math.max(...rs) - Math.min(...rs);
    if (range > 0) out.push({ film, range, notes });
  }
  return out
    .sort((x, y) => y.range - x.range || y.notes.length - x.notes.length || x.film.title.localeCompare(y.film.title))
    .slice(0, limit);
}

// ------------------------------------------------------------------ 3. écart au public

export function versusPublic(data) {
  let withAvg = 0;
  let rated = 0;
  const people = data.people.map((p) => {
    const mine = [];
    const pub = [];
    const items = [];
    for (const [k, r] of p.ratings) {
      rated++;
      const avg = data.films.get(k).avg;
      if (avg === null) continue;
      withAvg++;
      mine.push(r);
      pub.push(avg);
      items.push({ film: data.films.get(k), rating: r, avg, diff: r - avg });
    }
    const diffs = mine.map((r, i) => r - pub[i]);
    const p_ = wilcoxon(diffs);
    const gap = mean(diffs);
    return {
      name: p.name,
      n: mine.length,
      gap,
      p: p_,
      verdict: !(p_ < 0.05) ? 'dans la moyenne' : gap < 0 ? 'sous-note' : 'sur-note',
      slope: mine.length >= 3 ? slope(pub, mine) : NaN,
      r: pearson(pub, mine),
      // Les avis les plus à contre-courant : deux plus bas, deux plus hauts.
      contrarian: items.length >= 4
        ? [...items.sort((x, y) => x.diff - y.diff).slice(0, 2), ...items.slice(-2)]
        : [],
    };
  });
  return { people, coverage: rated ? withAvg / rated : NaN };
}

// ------------------------------------------------------------------ 4. favoris

export function favorites(data) {
  return data.people.map((p) => {
    let keys = p.favorites && p.favorites.length ? p.favorites : null;
    const fromProfile = keys !== null;
    if (!keys) {
      // Pas de favoris connus : ses 4 films les mieux notés, à note égale ceux qu'il place le plus au-dessus du public.
      keys = [...p.ratings.entries()]
        .sort((x, y) => {
          if (y[1] !== x[1]) return y[1] - x[1];
          const ax = data.films.get(x[0]).avg;
          const ay = data.films.get(y[0]).avg;
          return (ay === null ? 0 : y[1] - ay) - (ax === null ? 0 : x[1] - ax);
        })
        .slice(0, 4)
        .map((e) => e[0]);
    }
    let count = 0;
    const gaps = [];
    const films = keys.map((k) => {
      const film = data.films.get(k);
      const own = p.ratings.has(k) ? p.ratings.get(k) : null;
      const others = data.people
        .filter((o) => o !== p && o.ratings.has(k))
        .map((o) => ({ name: o.name, rating: o.ratings.get(k) }));
      count += others.length;
      if (own !== null) for (const o of others) gaps.push(o.rating - own);
      return { film, own, others, diff: own !== null && film.avg !== null ? own - film.avg : null };
    });
    return { name: p.name, fromProfile, films, othersCount: count, othersGap: gaps.length ? mean(gaps) : null };
  });
}

// ------------------------------------------------------------------ 5. modèle mixte

/**
 * note ~ personne + (1 | film), sur les films notés par au moins deux
 * personnes du groupe. Estimation par maximum de vraisemblance (algorithme
 * EM sur les deux variances, moindres carrés généralisés pour les effets
 * personne). L'effet d'une personne est son écart à la moyenne des effets :
 * « tant d'étoiles au-dessus du groupe, à film égal ». Marge : 1,96 erreur-type.
 */
export function mixedModel(data) {
  const byFilm = new Map();
  data.people.forEach((p, idx) => {
    for (const [k, r] of p.ratings) {
      if (!byFilm.has(k)) byFilm.set(k, []);
      byFilm.get(k).push([idx, r]);
    }
  });
  const groups = [...byFilm.values()].filter((g) => g.length >= 2);
  const involved = [...new Set(groups.flatMap((g) => g.map((x) => x[0])))].sort((a, b) => a - b);
  if (involved.length < 2) return { films: groups.length, people: [] };
  const col = new Map(involved.map((idx, c) => [idx, c]));
  const P = involved.length;
  const N = groups.reduce((s, g) => s + g.length, 0);

  // Départ : moyennes de chacun, variances raisonnables.
  let beta = involved.map((idx) => mean(groups.flatMap((g) => g.filter((x) => x[0] === idx).map((x) => x[1]))));
  let sigma2 = 0.4;
  let tau2 = 0.3;
  let cov = null;
  for (let iter = 0; iter < 200; iter++) {
    const A = Array.from({ length: P }, () => new Array(P).fill(0));
    const b = new Array(P).fill(0);
    for (const g of groups) {
      const k = tau2 / (sigma2 + g.length * tau2);
      const sumY = g.reduce((s, x) => s + x[1], 0);
      for (const [idx, y] of g) {
        const c = col.get(idx);
        A[c][c] += 1 / sigma2;
        b[c] += (y - k * sumY) / sigma2;
        for (const [idx2] of g) A[c][col.get(idx2)] -= k / sigma2;
      }
    }
    const next = solve(A, b);
    if (!next) return { films: groups.length, people: [] };
    beta = next;
    cov = A;
    // EM : effets films attendus et variances.
    let t = 0;
    let s = 0;
    for (const g of groups) {
      const k = tau2 / (sigma2 + g.length * tau2);
      const res = g.map(([idx, y]) => y - beta[col.get(idx)]);
      const u = k * res.reduce((a, x) => a + x, 0);
      t += u * u + k * sigma2;
      s += res.reduce((a, x) => a + (x - u) ** 2, 0) + g.length * k * sigma2;
    }
    const tau2n = Math.max(t / groups.length, 1e-6);
    const sigma2n = Math.max(s / N, 1e-6);
    const done = Math.abs(tau2n - tau2) < 1e-7 && Math.abs(sigma2n - sigma2) < 1e-7;
    tau2 = tau2n;
    sigma2 = sigma2n;
    if (done) break;
  }
  const V = inverse(cov);
  const avgBeta = mean(beta);
  const people = involved.map((idx, c) => {
    // Variance de β_c − moyenne(β) : c' V c avec c = e_c − 1/P.
    let v = 0;
    for (let i = 0; i < P; i++) {
      for (let j = 0; j < P; j++) {
        const ci = (i === c ? 1 : 0) - 1 / P;
        const cj = (j === c ? 1 : 0) - 1 / P;
        v += ci * V[i][j] * cj;
      }
    }
    const effect = beta[c] - avgBeta;
    const margin = 1.96 * Math.sqrt(Math.max(v, 0));
    return {
      name: data.people[idx].name,
      effect,
      margin,
      reading: Math.abs(effect) <= margin ? 'pas d’écart net' : effect > 0 ? 'note plus haut que le groupe' : 'note plus bas que le groupe',
    };
  });
  people.sort((x, y) => y.effect - x.effect);
  return { films: groups.length, people, sigma: Math.sqrt(sigma2), tau: Math.sqrt(tau2) };
}

// ------------------------------------------------------------------ 6. époques

export function decades(data) {
  const all = new Set();
  const per = data.people.map((p) => {
    const counts = new Map();
    for (const k of p.ratings.keys()) {
      const y = data.films.get(k).year;
      if (!y) continue;
      const d = Math.floor(y / 10) * 10;
      all.add(d);
      counts.set(d, (counts.get(d) || 0) + 1);
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    return { name: p.name, counts, total };
  });
  const list = [...all].sort((a, b) => a - b);
  // Les décennies se suivent, même vides au milieu.
  const rows = [];
  if (list.length) for (let d = list[0]; d <= list[list.length - 1]; d += 10) rows.push(d);
  return {
    decades: rows,
    people: per.map((p) => ({
      name: p.name,
      total: p.total,
      cells: rows.map((d) => ({ count: p.counts.get(d) || 0, share: p.total ? (p.counts.get(d) || 0) / p.total : 0 })),
      // Décennie médiane de ce qu'il a noté.
      median: p.total ? median([...p.counts.entries()].flatMap(([d, n]) => new Array(n).fill(d))) : NaN,
    })),
  };
}

// ------------------------------------------------------------------ pays et langues

/**
 * Part de chaque pays (le premier listé par Letterboxd, donc le principal pour
 * une coproduction) et de chaque langue principale dans les films notés de
 * chacun. Les `top` plus fréquents du groupe ont leur ligne, le reste va dans
 * « autres ». `coverage` : part des films notés dont la page a été lue.
 */
export function origins(data, top = 7) {
  const notes = [];
  let total = 0;
  for (const p of data.people) {
    for (const k of p.ratings.keys()) {
      total++;
      const f = data.films.get(k);
      if (f.countries !== null) notes.push({ person: p, film: f });
    }
  }
  function table(pick) {
    const count = new Map();
    for (const n of notes) {
      const v = pick(n.film);
      if (v) count.set(v, (count.get(v) || 0) + 1);
    }
    const order = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const keep = order.slice(0, order.length > top + 1 ? top : top + 1).map(([v]) => v);
    const rows = [...keep, ...(order.length > keep.length ? [null] : [])];
    const people = data.people.map((p) => {
      const mine = notes.filter((n) => n.person === p && pick(n.film));
      const cells = rows.map((v) => {
        const c = mine.filter((n) => (v === null ? !keep.includes(pick(n.film)) : pick(n.film) === v)).length;
        return { count: c, share: mine.length ? c / mine.length : 0 };
      });
      return { name: p.name, total: mine.length, cells };
    });
    return { rows, people };
  }
  return {
    coverage: total ? notes.length / total : NaN,
    countries: table((f) => f.countries[0] || null),
    languages: table((f) => f.language),
  };
}

// ------------------------------------------------------------------ 7. listes d'envies

export function watchlists(data) {
  const people = data.people.filter((p) => p.watchlist.size > 0 || p.member.profile === 'ok' || p.member.importedAt);
  const perPerson = people.map((p) => {
    const keys = [...p.watchlist];
    const avgs = keys.map((k) => data.films.get(k).avg).filter((a) => a !== null);
    return {
      name: p.name,
      count: keys.length,
      shared: keys.filter((k) => people.some((o) => o !== p && o.watchlist.has(k))).length,
      seen: keys.filter((k) => data.people.some((o) => o !== p && o.ratings.has(k))).length,
      avg: avgs.length ? mean(avgs) : NaN,
    };
  });

  const wanted = new Map();
  for (const p of people) for (const k of p.watchlist) {
    if (!wanted.has(k)) wanted.set(k, []);
    wanted.get(k).push(p.name);
  }
  const common = [...wanted.entries()]
    .filter(([, names]) => names.length >= 2)
    .map(([k, names]) => ({
      film: data.films.get(k),
      names,
      seen: data.people.filter((p) => p.ratings.has(k)).map((p) => ({ name: p.name, rating: p.ratings.get(k) })),
    }))
    .sort((x, y) => y.names.length - x.names.length || (y.film.avg ?? 0) - (x.film.avg ?? 0))
    .slice(0, 15);

  const similar = [];
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const a = people[i].watchlist;
      const b = people[j].watchlist;
      let inter = 0;
      for (const k of a) if (b.has(k)) inter++;
      if (inter === 0) continue;
      similar.push({ a: people[i].name, b: people[j].name, n: inter, jaccard: inter / (a.size + b.size - inter) });
    }
  }
  similar.sort((x, y) => y.jaccard - x.jaccard || y.n - x.n);

  const priority = people.map((p) => ({
    name: p.name,
    films: [...p.watchlist]
      .map((k) => {
        const notes = data.people.filter((o) => o !== p && o.ratings.has(k)).map((o) => ({ name: o.name, rating: o.ratings.get(k) }));
        return { film: data.films.get(k), notes, score: notes.length ? mean(notes.map((n) => n.rating)) : NaN };
      })
      .filter((f) => f.notes.length > 0)
      .sort((x, y) => y.score - x.score || y.notes.length - x.notes.length)
      .slice(0, 3),
  })).filter((p) => p.films.length > 0);

  return { people: perPerson, common, similar, priority };
}

/** Toutes les sections d'un coup. */
export function analyse(group) {
  const data = prepare(group);
  return {
    data,
    summary: summary(data),
    profiles: profiles(data),
    pairs: pairs(data),
    disagreements: disagreements(data),
    versus: versusPublic(data),
    favorites: favorites(data),
    mixed: mixedModel(data),
    decades: decades(data),
    watchlists: watchlists(data),
    same: sameRatings(data),
    origins: origins(data),
  };
}
