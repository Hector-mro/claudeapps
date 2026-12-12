// node --test letterboxd/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from '../assets/stats.js';
import { buildFeed, daysBetween, weekFacts, diaryEntries } from '../assets/feed.js';

const NOW = Date.parse('2026-12-11T18:00:00');

function group(diary) {
  return {
    id: 'abcdefghijkm',
    name: 'Test',
    members: [
      { username: 'lea', displayName: 'Léa Martin', status: 'ok' },
      { username: 'tom', displayName: 'Tom', status: 'ok' },
      { username: 'max', displayName: 'Max', status: 'ok' },
    ],
    films: { heat: ['Heat', 1995, 3.9], up: ['Up', 2009, 4.0], cars: ['Cars', 2006, 3.0], alien: ['Alien', 1979, 4.2] },
    ratings: { lea: [['heat', 4.5], ['up', 4]], tom: [['heat', 2], ['cars', 5]], max: [] },
    watchlist: { lea: [], tom: [], max: ['up', 'heat'] },
    diary,
  };
}

// [pseudo, film, vu le, publié, note, aimé, revu, critique, spoiler, affiche]
const row = (u, f, day, r, extra = {}) => [u, f, day, Date.parse(`${day}T21:00:00`), r, extra.liked ? 1 : 0, extra.rewatch ? 1 : 0, extra.review ?? null, 0, extra.poster ?? null];

test('days between calendar keys', () => {
  assert.equal(daysBetween('2026-12-01', '2026-12-11'), 10);
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2);
});

test('no diary from an older server: null, not an empty feed', () => {
  const g = group(undefined);
  assert.equal(buildFeed(g, prepare(g), { now: NOW }), null);
});

test('entries are grouped by watched day, newest first, and annotated', () => {
  const g = group([
    row('lea', 'heat', '2026-12-10', 4.5, { liked: true, poster: 'https://a.ltrbxd.com/p.jpg' }),
    row('tom', 'cars', '2026-12-11', 5),
    row('lea', 'up', '2026-12-11', 4),
    row('tom', 'heat', '2026-12-09', 2),
    row('max', 'alien', '2026-12-08', 1),
  ]);
  const feed = buildFeed(g, prepare(g), { now: NOW });
  assert.equal(feed.older, true); // moins de 8 séances : les 20 dernières
  assert.deepEqual(feed.days.map((d) => [d.day, d.ago, d.entries.length]), [['2026-12-11', 0, 2], ['2026-12-10', 1, 1], ['2026-12-09', 2, 1], ['2026-12-08', 3, 1]]);
  const heat = feed.days[1].entries[0];
  assert.deepEqual(heat.notes.others, [{ name: 'Tom', rating: 2 }]);
  assert.deepEqual(heat.notes.wanted, ['Max']);
  assert.equal(heat.notes.clash.name, 'Tom');
  assert.equal(heat.notes.favorite, true);
  assert.equal(heat.poster, 'https://a.ltrbxd.com/p.jpg');
  const alien = feed.days[3].entries[0];
  assert.equal(alien.notes.first, true);
  assert.ok(alien.notes.vsPublic < -3);
});

test('week facts: summary, shared film, best, clash, marathon, streak', () => {
  const g = group([
    row('tom', 'up', '2026-12-11', 3),
    row('tom', 'alien', '2026-12-11', 4),
    row('tom', 'cars', '2026-12-11', 5),
    row('tom', 'heat', '2026-12-10', 2),
    row('tom', 'alien', '2026-12-09', 4, { rewatch: true }),
    row('lea', 'heat', '2026-12-07', 4.5),
  ]);
  const data = prepare(g);
  const facts = weekFacts(diaryEntries(g, data), data, '2026-12-11');
  const kinds = facts.map((f) => f.kind);
  assert.deepEqual(kinds, ['summary', 'shared', 'best', 'clash', 'marathon', 'streak']);
  assert.deepEqual(facts[0].top, { name: 'Tom', n: 5 });
  assert.deepEqual(facts[1].who.map((w) => w.name), ['Léa Martin', 'Tom']);
  assert.equal(facts[1].daysApart, 3);
  assert.equal(facts[4].n, 3);
  assert.equal(facts[5].n, 3);
});

test('quiet members are listed', () => {
  const g = group([row('lea', 'heat', '2026-12-10', 4.5), row('tom', 'cars', '2026-11-01', 5)]);
  const feed = buildFeed(g, prepare(g), { now: NOW });
  assert.deepEqual(feed.quiet.map((q) => q.name), ['Tom', 'Max']);
});
