// node --test letterboxd/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyse, median, mixedModel, pairs, prepare, ranks, sd, shortName, spearman, versusPublic, wilcoxon, decades, favorites, watchlists,
} from '../assets/stats.js';

const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

function group(members, films) {
  return {
    id: 'abcdefghijkm',
    name: 'Test',
    members: members.map((m) => ({ username: m.u, displayName: m.name, status: 'ok', profile: 'ok', favorites: m.fav ?? null, importedAt: null })),
    films: Object.fromEntries(Object.entries(films).map(([k, v]) => [k, v])),
    ratings: Object.fromEntries(members.map((m) => [m.u, Object.entries(m.r || {})])),
    watchlist: Object.fromEntries(members.map((m) => [m.u, m.w || []])),
  };
}

test('basic statistics', () => {
  assert.equal(median([3, 1, 2, 4]), 2.5);
  close(sd([2, 4, 4, 4, 5, 5, 7, 9]), 2.138);
  assert.deepEqual(ranks([10, 20, 20, 30]), [1, 2.5, 2.5, 4]);
  close(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  close(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
});

test('wilcoxon matches R’s normal approximation with continuity correction', () => {
  // wilcox.test(x, exact = FALSE) dans R : V = 33, p = 0,0423
  close(wilcoxon([1.1, -0.4, 2.3, 0.7, 1.5, -0.2, 0.9, 1.8]), 0.0423, 5e-4);
  assert.ok(Number.isNaN(wilcoxon([1, 2])));
});

test('short names use first names unless two people share one', () => {
  const all = [{ username: 'a', displayName: 'Max Durand' }, { username: 'b', displayName: 'Maxime Roy' }, { username: 'c', displayName: 'Max Lin' }];
  assert.equal(shortName(all[1], all), 'Maxime');
  assert.equal(shortName(all[0], all), 'Max Durand');
});

const films = {
  f1: ['Un', 2001, 3.5], f2: ['Deux', 1995, 4.0], f3: ['Trois', 2010, 3.0], f4: ['Quatre', 2019, 2.5],
  f5: ['Cinq', 1972, 4.2], f6: ['Six', 2022, null],
};

test('pairs: common films, who rates higher, mean disagreement', () => {
  const data = prepare(group([
    { u: 'a', name: 'Ana', r: { f1: 3, f2: 4, f3: 2, f4: 5 } },
    { u: 'b', name: 'Bob', r: { f1: 4, f2: 5, f3: 3, f4: 5 } },
  ], films));
  const [p] = pairs(data);
  assert.equal(p.n, 4);
  assert.equal(p.higher, 'Bob');
  close(p.by, 0.75);
  close(p.gap, 0.75);
});

test('versus public: gap, coverage and contrarian picks', () => {
  const data = prepare(group([{ u: 'a', name: 'Ana', r: { f1: 3, f2: 3, f3: 2, f4: 1, f5: 3, f6: 4 } }], films));
  const v = versusPublic(data);
  close(v.coverage, 5 / 6);
  const ana = v.people[0];
  assert.equal(ana.n, 5);
  close(ana.gap, mean([3 - 3.5, 3 - 4, 2 - 3, 1 - 2.5, 3 - 4.2]));
  // Cinq films, tous sous la moyenne : p ≈ 0,06, trop peu pour conclure.
  assert.equal(ana.verdict, 'dans la moyenne');
  assert.equal(ana.contrarian.length, 4);
  assert.equal(ana.contrarian[0].film.key, 'f4');
});

function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }

test('mixed model recovers constant offsets between people', () => {
  const keys = Array.from({ length: 40 }, (_, i) => `m${i}`);
  const fs = Object.fromEntries(keys.map((k, i) => [k, [k, 2000, null]]));
  const base = keys.map((_, i) => 2 + ((i * 7) % 5) * 0.5);
  const noise = (i, s) => (((i * 13 + s * 5) % 3) - 1) * 0.1;
  const r = (off, s) => Object.fromEntries(keys.map((k, i) => [k, base[i] + off + noise(i, s)]));
  const data = prepare(group([
    { u: 'a', name: 'Ana', r: r(0.5, 1) },
    { u: 'b', name: 'Bob', r: r(0, 2) },
    { u: 'c', name: 'Cal', r: r(-0.5, 3) },
  ], fs));
  const m = mixedModel(data);
  assert.equal(m.films, 40);
  const by = Object.fromEntries(m.people.map((p) => [p.name, p]));
  close(by.Ana.effect, 0.5, 0.05);
  close(by.Bob.effect, 0, 0.05);
  close(by.Cal.effect, -0.5, 0.05);
  assert.equal(by.Ana.reading, 'note plus haut que le groupe');
  assert.ok(by.Ana.margin > 0 && by.Ana.margin < 0.2);
});

test('mixed model needs films shared by two people', () => {
  const data = prepare(group([{ u: 'a', name: 'Ana', r: { f1: 3 } }, { u: 'b', name: 'Bob', r: { f2: 4 } }], films));
  assert.deepEqual(mixedModel(data).people, []);
});

test('favorites: no NaN when the person did not rate their own favourite', () => {
  const data = prepare(group([
    { u: 'a', name: 'Ana', r: { f1: 4 }, fav: ['f2', 'f1'] },
    { u: 'b', name: 'Bob', r: { f2: 3, f1: 3 } },
  ], films));
  const [ana] = favorites(data);
  assert.equal(ana.fromProfile, true);
  assert.equal(ana.othersCount, 2);
  close(ana.othersGap, -1);
  const fav2 = ana.films[0];
  assert.equal(fav2.own, null);
  assert.equal(fav2.diff, null);
});

test('favorites fall back on the best rated films', () => {
  const data = prepare(group([{ u: 'a', name: 'Ana', r: { f1: 5, f2: 5, f3: 2, f4: 4.5, f5: 1 } }], films));
  const [ana] = favorites(data);
  assert.equal(ana.fromProfile, false);
  // à 5 étoiles égales, f1 (moyenne 3,5) passe avant f2 (moyenne 4,0)
  assert.deepEqual(ana.films.map((f) => f.film.key), ['f1', 'f2', 'f4', 'f3']);
});

test('decades fill the gaps between the first and the last', () => {
  const data = prepare(group([{ u: 'a', name: 'Ana', r: { f5: 3, f1: 4 } }], films));
  const d = decades(data);
  assert.deepEqual(d.decades, [1970, 1980, 1990, 2000]);
  assert.deepEqual(d.people[0].cells.map((c) => c.count), [1, 0, 0, 1]);
});

test('watchlists: shared wants, Jaccard, priorities', () => {
  const data = prepare(group([
    { u: 'a', name: 'Ana', r: { f1: 4 }, w: ['f2', 'f3'] },
    { u: 'b', name: 'Bob', r: { f2: 5 }, w: ['f3', 'f4'] },
  ], films));
  const w = watchlists(data);
  assert.equal(w.common.length, 1);
  assert.deepEqual(w.common[0].names, ['Ana', 'Bob']);
  close(w.similar[0].jaccard, 1 / 3);
  assert.equal(w.priority[0].name, 'Ana');
  assert.equal(w.priority[0].films[0].film.key, 'f2');
});

test('analyse runs on an empty group', () => {
  const a = analyse(group([{ u: 'a', name: 'Ana' }], {}));
  assert.equal(a.summary.ratings, 0);
  assert.deepEqual(a.pairs, []);
});
