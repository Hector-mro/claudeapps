// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { nextWeeklySlot, parseAliases, parseCollect } from './letterboxd'

const film = (slug: string, rating: number | null = null) => ({ slug, lid: 'aB1', title: 'Titre', year: 2001, rating })

describe('parseCollect', () => {
  it('garde les membres du groupe, leurs films, envies et favoris', () => {
    const body = parseCollect({
      members: [{ username: '@Alice', complete: true, films: [film('heat', 4.5), film('alien')], watchlist: [film('ran')], favorites: ['heat', 'BAD SLUG', 'alien'] }],
      averages: [{ slug: 'heat', avg: 4.1234, title: 'Heat', year: 1995 }, { slug: 'alien', avg: 7 }],
    }, ['alice', 'bruno'])
    expect(body).not.toBeNull()
    expect(body!.members[0]).toMatchObject({ username: 'alice', complete: true, favorites: ['heat', 'alien'] })
    expect(body!.members[0].films.map((f) => [f.slug, f.rating])).toEqual([['heat', 4.5], ['alien', null]])
    expect(body!.members[0].watchlist!.map((f) => f.slug)).toEqual(['ran'])
    expect(body!.averages).toEqual([{ slug: 'heat', avg: 4.12, title: 'Heat', year: 1995, countries: null, language: null }])
  })

  it('une liste d’envies absente reste null, pour garder celle qui est connue', () => {
    const body = parseCollect({ members: [{ username: 'alice', complete: false, films: [film('heat', 3)] }] }, ['alice'])
    expect(body!.members[0].watchlist).toBeNull()
    expect(body!.members[0].complete).toBe(false)
  })

  it('refuse un membre qui n’est pas dans le groupe ou un corps invalide', () => {
    expect(parseCollect({ members: [{ username: 'zoe', films: [] }] }, ['alice'])).toBeNull()
    expect(parseCollect({ members: 'x' }, ['alice'])).toBeNull()
    expect(parseCollect(null, ['alice'])).toBeNull()
  })
})

describe('parseCollect: countries and language', () => {
  it('keeps a film page without average when it gives the countries', () => {
    const body = parseCollect({ members: [], averages: [
      { slug: 'new-film', avg: null, countries: ['France', 'Belgium', 42], language: 'French' },
      { slug: 'nothing', avg: null },
    ] }, ['alice'])
    expect(body!.averages).toEqual([{ slug: 'new-film', avg: null, title: null, year: null, countries: ['France', 'Belgium'], language: 'French' }])
  })
})

describe('nextWeeklySlot', () => {
  it('is the next Monday at 3:00 UTC, at least 12 hours ahead', () => {
    // Samedi 12 décembre 2026, 10 h UTC → lundi 14 décembre, 3 h UTC.
    expect(new Date(nextWeeklySlot(Date.UTC(2026, 11, 12, 10))).toISOString()).toBe('2026-12-14T03:00:00.000Z')
    // Lundi 14, 2 h : moins de 12 h avant le créneau → le lundi suivant.
    expect(new Date(nextWeeklySlot(Date.UTC(2026, 11, 14, 2))).toISOString()).toBe('2026-12-21T03:00:00.000Z')
    // Dimanche 13, 10 h : 17 h avant → ce lundi-là.
    expect(new Date(nextWeeklySlot(Date.UTC(2026, 11, 13, 10))).toISOString()).toBe('2026-12-14T03:00:00.000Z')
  })
})

describe('parseAliases', () => {
  it('keeps names of group members, trims them, and clears empty ones', () => {
    expect(parseAliases({ lea_92: '  Léa   Martin ', tom: '' }, ['lea_92', 'tom'])).toEqual([['lea_92', 'Léa Martin'], ['tom', null]])
    expect(parseAliases(undefined, ['tom'])).toEqual([])
  })

  it('refuses strangers, non-strings and long names', () => {
    expect(parseAliases({ max: 'Max' }, ['tom'])).toBeNull()
    expect(parseAliases({ tom: 3 }, ['tom'])).toBeNull()
    expect(parseAliases({ tom: 'x'.repeat(41) }, ['tom'])).toBeNull()
    expect(parseAliases(['tom'], ['tom'])).toBeNull()
  })
})
