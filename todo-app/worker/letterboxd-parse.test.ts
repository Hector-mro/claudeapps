// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  isChallenge,
  normTitle,
  normalizeUsername,
  parseFavorites,
  parseFilmPage,
  parseGrid,
  parseMemberSearch,
  parseRss,
} from './letterboxd-parse'

// Extrait d'un vrai flux (deux entrées de journal, puis une liste, sans film).
const RSS = `<?xml version='1.0' encoding='utf-8'?>
<rss version="2.0" xmlns:letterboxd="https://letterboxd.com" xmlns:tmdb="https://themoviedb.org">
	<channel>
		<title>Letterboxd - Romain Perin</title>
		<link>https://letterboxd.com/romain/</link>
			<item> <title>Mickey 17, 2025 - ★★½</title> <link>https://letterboxd.com/romain/film/mickey-17/</link> <pubDate>Sat, 19 Apr 2025 22:57:39 +1200</pubDate> <letterboxd:filmTitle>Mickey 17</letterboxd:filmTitle> <letterboxd:filmYear>2025</letterboxd:filmYear> <letterboxd:memberRating>2.5</letterboxd:memberRating> <tmdb:movieId>696506</tmdb:movieId> </item>
			<item> <title>Before the Devil Knows You&#039;re Dead, 2007</title> <link>https://letterboxd.com/romain/film/before-the-devil-knows-youre-dead/1/</link> <pubDate>Fri, 15 Jan 2016 09:28:22 +1300</pubDate> <letterboxd:filmTitle>Before the Devil Knows You&#039;re Dead</letterboxd:filmTitle> <letterboxd:filmYear>2007</letterboxd:filmYear> <tmdb:movieId>7972</tmdb:movieId> </item>
			<item> <title>Une liste</title> <link>https://letterboxd.com/romain/list/une-liste/</link> <pubDate>Fri, 15 Jan 2016 09:28:22 +1300</pubDate> </item>
	</channel>
</rss>`

describe('parseRss', () => {
  it('reads the display name and the film entries, skipping lists', () => {
    const feed = parseRss(RSS)
    expect(feed.displayName).toBe('Romain Perin')
    expect(feed.entries).toHaveLength(2)
    expect(feed.entries[0]).toMatchObject({ slug: 'mickey-17', title: 'Mickey 17', year: 2025, rating: 2.5, tmdb: 696506 })
    expect(feed.entries[0].at).toBe(Date.parse('Sat, 19 Apr 2025 22:57:39 +1200'))
  })

  it('keeps an unrated entry, decodes entities and reads the slug of a rewatch link', () => {
    const entry = parseRss(RSS).entries[1]
    expect(entry).toMatchObject({ slug: 'before-the-devil-knows-youre-dead', title: "Before the Devil Knows You're Dead", rating: null })
  })
})

describe('parseRss diary fields', () => {
  const item = (inner: string) => `<rss><channel><title>Letterboxd - Léa</title><item>${inner}</item></channel></rss>`
  it('reads the watched day, like, rewatch, review and a small poster', () => {
    const feed = parseRss(item(`<title>Heat, 1995 - ★★★★½</title><link>https://letterboxd.com/lea/film/heat/</link>
      <guid isPermaLink="false">letterboxd-review-123</guid><pubDate>Tue, 08 Dec 2026 21:00:00 +0100</pubDate>
      <letterboxd:watchedDate>2026-12-08</letterboxd:watchedDate><letterboxd:rewatch>Yes</letterboxd:rewatch>
      <letterboxd:filmTitle>Heat</letterboxd:filmTitle><letterboxd:filmYear>1995</letterboxd:filmYear>
      <letterboxd:memberRating>4.5</letterboxd:memberRating><letterboxd:memberLike>Yes</letterboxd:memberLike>
      <description><![CDATA[ <p><img src="https://a.ltrbxd.com/resized/film-poster/5/1/heat-0-600-0-900-crop.jpg?v=1"/></p> <p>La fusillade.</p> <p>Et le café &amp; De Niro.</p> ]]></description>`))
    expect(feed.entries[0]).toMatchObject({
      id: 'letterboxd-review-123', watched: '2026-12-08', rewatch: true, liked: true, spoiler: false,
      review: 'La fusillade.\n\nEt le café & De Niro.',
      poster: 'https://a.ltrbxd.com/resized/film-poster/5/1/heat-0-150-0-225-crop.jpg?v=1',
    })
  })

  it('has no review for a plain diary entry, and flags spoilers', () => {
    const watch = parseRss(item(`<link>https://letterboxd.com/lea/film/up/</link><guid>letterboxd-watch-9</guid>
      <letterboxd:filmTitle>Up</letterboxd:filmTitle><description><![CDATA[<p>Watched on Monday December 7, 2026.</p>]]></description>`)).entries[0]
    expect(watch).toMatchObject({ review: null, liked: false, rewatch: false, watched: null, poster: null })
    const spoiler = parseRss(item(`<link>https://letterboxd.com/lea/film/up/</link><guid>letterboxd-review-10</guid>
      <letterboxd:filmTitle>Up</letterboxd:filmTitle><description><![CDATA[<p><em>This review may contain spoilers.</em></p><p>Il meurt.</p>]]></description>`)).entries[0]
    expect(spoiler).toMatchObject({ review: 'Il meurt.', spoiler: true })
  })
})

describe('parseGrid', () => {
  it('reads the classic poster markup with half-star ratings', () => {
    const html = `<ul class="poster-list">
      <li class="poster-container"><div class="film-poster" data-film-slug="parasite-2019"><img alt="Parasite" /></div>
        <p class="poster-viewingdata"><span class="rating -tiny rated-9">★★★★½</span></p></li>
      <li class="poster-container"><div class="film-poster" data-film-slug="cars"><img alt="Cars" /></div></li>
    </ul><div class="pagination"><a class="next" href="/x/films/page/2/">Older</a></div>`
    expect(parseGrid(html)).toEqual({
      items: [
        { slug: 'parasite-2019', lid: null, title: 'Parasite', year: null, rating: 4.5 },
        { slug: 'cars', lid: null, title: 'Cars', year: null, rating: null },
      ],
      hasNext: true,
    })
  })

  it('reads the newer react-component markup with the year in the display name', () => {
    const html = `<li class="griditem"><div class="react-component" data-component-class="LazyPoster"
      data-item-name="Amélie" data-item-full-display-name="Amélie (2001)" data-item-slug="amelie"></div>
      <span class="rating rated-10"></span></li>`
    expect(parseGrid(html)).toEqual({ items: [{ slug: 'amelie', lid: null, title: 'Amélie', year: 2001, rating: 5 }], hasNext: false })
  })

  it('reads the short-link identifier, plain or inside JSON', () => {
    const html = `<li class="griditem"><div data-item-name="Heat (1995)" data-item-slug="heat" data-postered-identifier="2a9q"></div></li>
      <li class="griditem"><div data-item-name="Up (2009)" data-item-slug="up"
        data-postered-identifier="{&quot;lid&quot;:&quot;1Xk4&quot;,&quot;uid&quot;:&quot;film:12345&quot;,&quot;type&quot;:&quot;film&quot;}"></div></li>`
    expect(parseGrid(html).items.map((i) => [i.slug, i.lid, i.year])).toEqual([['heat', '2a9q', 1995], ['up', '1Xk4', 2009]])
  })

  it('sees a further page in the numbered pagination, not on the last page', () => {
    const pagination = `<div class="paginate-pages"><ul>
      <li class="paginate-page"><a href="/x/films/">1</a></li>
      <li class="paginate-page paginate-current"><span>2</span></li>
      <li class="paginate-page"><a href="/x/films/page/3/">3</a></li></ul></div>`
    const item = '<li class="griditem"><div data-item-slug="cars"></div></li>'
    expect(parseGrid(item + pagination, 2).hasNext).toBe(true)
    expect(parseGrid(item + pagination, 3).hasNext).toBe(false)
  })

  it('finds nothing on an empty page', () => {
    expect(parseGrid('<main>Nothing here</main>')).toEqual({ items: [], hasNext: false })
  })
})

describe('parseFavorites', () => {
  it('reads up to four slugs from the favourites section only', () => {
    const html = `<section id="favourites"><ul>
      <li><div data-film-slug="captain-fantastic"></div></li><li><div data-item-slug="the-velvet-queen"></div></li>
      </ul></section><section><div data-film-slug="not-a-favourite"></div></section>`
    expect(parseFavorites(html)).toEqual(['captain-fantastic', 'the-velvet-queen'])
  })

  it('says unknown when the section is missing', () => {
    expect(parseFavorites('<html></html>')).toBeNull()
  })
})

describe('parseFilmPage', () => {
  it('reads title, year and the Letterboxd average', () => {
    const html = `<meta property="og:title" content="Parasite (2019)" /><meta name="twitter:data2" content="4.51 out of 5" />`
    expect(parseFilmPage(html)).toEqual({ title: 'Parasite', year: 2019, avg: 4.51, countries: [], language: null })
  })

  it('falls back on the JSON-LD rating, and has no average for an unrated film', () => {
    expect(parseFilmPage('<script>{"aggregateRating":{"ratingValue":3.953}}</script>').avg).toBe(3.95)
    expect(parseFilmPage('<meta property="og:title" content="Obscure (2024)" />').avg).toBeNull()
  })
})

describe('parseMemberSearch', () => {
  it('reads username and display name of each result', () => {
    const html = `<ul class="results">
      <li><a class="avatar" href="/romain/"><img alt="Romain Perin"/></a><h3 class="title-3"><a class="name" href="/romain/">Romain Perin</a></h3></li>
      <li><a href="/romain_b/" class="name">Romain <b>B.</b></a></li>
    </ul>`
    expect(parseMemberSearch(html)).toEqual([
      { username: 'romain', displayName: 'Romain Perin' },
      { username: 'romain_b', displayName: 'Romain B.' },
    ])
  })
})

describe('helpers', () => {
  it('normalizes usernames', () => {
    expect(normalizeUsername(' @Romain ')).toBe('romain')
    expect(normalizeUsername('a')).toBeNull()
    expect(normalizeUsername('../etc')).toBeNull()
  })

  it('normalizes titles so the export matches the feed', () => {
    expect(normTitle('Amélie', 2001)).toBe(normTitle('amelie', 2001))
    expect(normTitle('Kiki’s Delivery Service', 1989)).toBe('kiki s delivery service|1989')
    expect(normTitle('Up', null)).toBe('up|')
  })

  it('recognizes the anti-bot challenge', () => {
    expect(isChallenge(403, new Headers(), '')).toBe(true)
    expect(isChallenge(200, new Headers({ 'cf-mitigated': 'challenge' }), '')).toBe(true)
    expect(isChallenge(200, new Headers(), '<html><head><title>Just a moment...</title>')).toBe(true)
    expect(isChallenge(200, new Headers(), '<html><head><title>Parasite</title>')).toBe(false)
  })
})

describe('parseFilmPage countries and language', () => {
  const details = (countries: string, language: string) => `<meta property="og:title" content="Amélie (2001)" />
    <h3><span>${countries.includes(' ') ? 'Countries' : 'Country'}</span></h3> <div class="text-sluglist">
    ${countries.split(' ').map((c) => `<a href="/films/country/${c.toLowerCase()}/" class="text-slug"> ${c} </a>`).join(' ')} </div>
    <h3><span>Primary Language</span></h3> <div class="text-sluglist"> <a href="/films/language/${language.toLowerCase()}/" class="text-slug">${language}</a> </div>
    <h3><span>Spoken Languages</span></h3> <div class="text-sluglist"> <a href="/films/language/german/" class="text-slug">German</a> </div>`

  it('reads every country in order and the primary language only', () => {
    expect(parseFilmPage(details('France Germany', 'French'))).toMatchObject({ countries: ['France', 'Germany'], language: 'French' })
    expect(parseFilmPage(details('USA', 'English'))).toMatchObject({ countries: ['USA'], language: 'English' })
  })

  it('gives empty details when the page has none', () => {
    expect(parseFilmPage('<html></html>')).toMatchObject({ countries: [], language: null })
  })
})

