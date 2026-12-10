// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseCollect } from './letterboxd'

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
    expect(body!.averages).toEqual([{ slug: 'heat', avg: 4.12, title: 'Heat', year: 1995 }])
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
