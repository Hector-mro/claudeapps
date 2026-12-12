// Lecture des pages Letterboxd, sans dépendance ni DOM : des expressions
// régulières sur le texte. Pures, donc testées sans réseau
// (letterboxd-parse.test.ts).
//
// Le flux RSS (`/<pseudo>/rss/`) est fait pour être lu par des programmes et
// répond toujours. Les pages HTML (grille de films, liste d'envies, profil,
// page d'un film) peuvent être protégées par un défi anti-robot : `isChallenge`
// le reconnaît, et le Worker cesse alors de les demander (il ne cherche pas à
// le contourner). Leur balisage a changé avec les années : chaque lecteur
// accepte l'ancienne forme (`data-film-slug`) et la nouvelle (`data-item-slug`).

export interface RssEntry {
  slug: string
  title: string
  year: number | null
  rating: number | null
  tmdb: number | null
  /** Date de publication (ms) : la plus récente l'emporte pour un même film. */
  at: number
  /** Identifiant de l'entrée de journal (guid, sinon lien) : un même film vu deux fois en a deux. */
  id: string
  /** Jour du visionnage, « AAAA-MM-JJ », tel que la personne l'a saisi ; null s'il manque. */
  watched: string | null
  rewatch: boolean
  liked: boolean
  /** Le texte de la critique (jusqu'à 6 000 caractères) ; null sans critique. */
  review: string | null
  spoiler: boolean
  /** L'affiche, en petit (a.ltrbxd.com) ; null si absente. */
  poster: string | null
}

export interface RssFeed {
  displayName: string | null
  entries: RssEntry[]
}

export interface GridItem {
  slug: string
  /** Code du lien court `boxd.it/<lid>`, celui de l'export : rapproche sans passer par le titre. */
  lid: string | null
  title: string | null
  year: number | null
  rating: number | null
}

export interface GridPage {
  items: GridItem[]
  hasNext: boolean
}

export interface FilmPage {
  title: string | null
  year: number | null
  avg: number | null
  /** Pays de production, noms anglais de Letterboxd dans son ordre ([] si la page n'en donne pas). */
  countries: string[]
  /** Langue principale (« English »), ou null. */
  language: string | null
}

export interface MemberHit {
  username: string
  displayName: string
}

const USERNAME_RE = /^[a-z0-9_]{2,30}$/

/** Un pseudo Letterboxd : lettres, chiffres, tiret bas. Rendu en minuscules, ou null. */
export function normalizeUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const u = value.trim().replace(/^@/, '').toLowerCase()
  return USERNAME_RE.test(u) ? u : null
}

/** Titre + année réduits à une forme comparable : « Amélie|2001 » → « amelie|2001 ». */
export function normTitle(title: string, year: number | null): string {
  const t = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return `${t}|${year ?? ''}`
}

export function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))
  return m ? decodeEntities(m[1]).trim() : null
}

function toYear(value: string | null | undefined): number | null {
  if (!value) return null
  const y = Number(value)
  return Number.isInteger(y) && y >= 1870 && y <= 2100 ? y : null
}

function toRating(value: number): number | null {
  return Number.isFinite(value) && value >= 0.5 && value <= 5 ? Math.round(value * 2) / 2 : null
}

/** Le slug d'un film dans un lien `…/film/<slug>/…`. */
export function slugFromLink(link: string): string | null {
  const m = link.match(/\/film\/([a-z0-9-]+)\//)
  return m ? m[1] : null
}

export function parseRss(xml: string): RssFeed {
  const channelTitle = tag(xml.split('<item>')[0], 'title')
  const displayName = channelTitle ? channelTitle.replace(/^Letterboxd\s*-\s*/, '').trim() || null : null
  const entries: RssEntry[] = []
  for (const chunk of xml.split('<item>').slice(1)) {
    const item = chunk.split('</item>')[0]
    const link = tag(item, 'link')
    const slug = link ? slugFromLink(link) : null
    const title = tag(item, 'letterboxd:filmTitle')
    // Les listes et autres publications n'ont pas de film : ignorées.
    if (!slug || !title) continue
    const rating = tag(item, 'letterboxd:memberRating')
    const tmdb = Number(tag(item, 'tmdb:movieId'))
    const pub = Date.parse(tag(item, 'pubDate') ?? '')
    const guid = tag(item, 'guid')
    const watched = tag(item, 'letterboxd:watchedDate')
    const description = tag(item, 'description') ?? ''
    const isReview = guid ? guid.includes('-review-') : true
    entries.push({
      slug,
      title,
      year: toYear(tag(item, 'letterboxd:filmYear')),
      rating: rating === null ? null : toRating(Number(rating)),
      tmdb: Number.isInteger(tmdb) && tmdb > 0 ? tmdb : null,
      at: Number.isFinite(pub) ? pub : 0,
      id: (guid || link || slug).slice(0, 120),
      watched: watched && /^\d{4}-\d{2}-\d{2}$/.test(watched) ? watched : null,
      rewatch: /^yes$/i.test(tag(item, 'letterboxd:rewatch') ?? ''),
      liked: /^yes$/i.test(tag(item, 'letterboxd:memberLike') ?? ''),
      review: isReview ? reviewText(description) : null,
      spoiler: /This review may contain spoilers/i.test(description),
      poster: posterUrl(description),
    })
  }
  return { displayName, entries }
}

/** Assez pour une critique entière ; au-delà, coupée (D1 garde le reste inutilement). */
const REVIEW_MAX = 6000

/** Le texte de la critique dans la description du flux : sans l'affiche, la mention « Watched on … » ni l'avertissement. */
export function reviewText(description: string): string | null {
  const paragraphs = description
    .replace(/<img\b[^>]*>/gi, '')
    .split(/<\/p>|<br\s*\/?>/i)
    .map((p) => p.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    .filter((p) => p && !/^(Re)?watched on /i.test(p) && !/^This review may contain spoilers\.?$/i.test(p))
  // Les paragraphes restent séparés : l'application les affiche tels quels (white-space: pre-line).
  const text = paragraphs.join('\n\n').trim()
  if (!text) return null
  return text.length > REVIEW_MAX ? `${text.slice(0, REVIEW_MAX - 1).replace(/\s+\S*$/, '')}…` : text
}

/** L'affiche de la description, demandée en petit format (150 × 225) plutôt qu'en 600 × 900. */
export function posterUrl(description: string): string | null {
  const m = description.match(/<img\b[^>]*\bsrc="(https:\/\/a\.ltrbxd\.com\/[^"\s]+)"/i)
  if (!m) return null
  return m[1].replace(/-0-\d+-0-\d+-crop\./, '-0-150-0-225-crop.').slice(0, 400)
}

/** Le défi anti-robot de Cloudflare (ou un refus) plutôt que la page demandée. */
export function isChallenge(status: number, headers: Headers, body: string): boolean {
  if (status === 403 || status === 429 || status === 503) return true
  if (headers.get('cf-mitigated')) return true
  return /<title>\s*Just a moment/i.test(body.slice(0, 2000))
}

function attr(chunk: string, names: string[]): string | null {
  for (const name of names) {
    const m = chunk.match(new RegExp(`${name}="([^"]*)"`))
    if (m) return decodeEntities(m[1])
  }
  return null
}

/** Découpe « Parasite (2019) » en titre et année. */
function splitNameYear(name: string): { title: string; year: number | null } {
  const m = name.match(/^(.*?)\s*\((\d{4})\)\s*$/)
  return m ? { title: m[1], year: toYear(m[2]) } : { title: name, year: null }
}

/** L'identifiant court : `data-postered-identifier` vaut le code, ou un JSON qui le contient (`"lid"`). */
function lidOf(chunk: string): string | null {
  const raw = attr(chunk, ['data-postered-identifier'])
  if (!raw) return null
  if (/^[A-Za-z0-9]{2,12}$/.test(raw)) return raw
  const m = raw.match(/"lid"\s*:\s*"([A-Za-z0-9]{2,12})"/)
  return m ? m[1] : null
}

/**
 * Une page de grille de films : `/<pseudo>/films/page/N/` (notes dans
 * `rated-N`, en demi-étoiles) ou `/<pseudo>/watchlist/page/N/`. `page` est
 * le numéro de cette page : une suite existe si un lien de pagination
 * (`.paginate-page`) mène plus loin, ou s'il y a un lien « suivant ».
 */
export function parseGrid(html: string, page = 1): GridPage {
  const items: GridItem[] = []
  const seen = new Set<string>()
  // Chaque affiche commence par un <li> ; on lit le morceau jusqu'au suivant.
  for (const chunk of html.split(/<li\b/).slice(1)) {
    const slug = attr(chunk, ['data-item-slug', 'data-film-slug'])
    if (!slug || !/^[a-z0-9-]+$/.test(slug) || seen.has(slug)) continue
    seen.add(slug)
    const full = attr(chunk, ['data-item-full-display-name', 'data-item-name'])
    const alt = chunk.match(/<img[^>]*\balt="([^"]*)"/)
    const named = full ? splitNameYear(full) : { title: alt ? decodeEntities(alt[1]) : null, year: null }
    const rated = chunk.match(/\brated-(\d{1,2})\b/)
    items.push({
      slug,
      lid: lidOf(chunk),
      title: named.title,
      year: named.year,
      rating: rated ? toRating(Number(rated[1]) / 2) : null,
    })
  }
  const pages = [...html.matchAll(/\/page\/(\d+)\/?"/g)].map((m) => Number(m[1]))
  const hasNext = /class="next"/.test(html) || /class="[^"]*\bpaginate-next\b/.test(html) || pages.some((n) => n > page)
  return { items, hasNext }
}

/** Les favoris de la page de profil, dans leur ordre. */
export function parseFavorites(html: string): string[] | null {
  const start = html.search(/id="favourites"|id="favorites"/)
  if (start < 0) return null
  const section = html.slice(start, start + 20000).split('</section>')[0]
  const slugs: string[] = []
  for (const m of section.matchAll(/data-(?:item|film)-slug="([a-z0-9-]+)"/g)) {
    if (!slugs.includes(m[1])) slugs.push(m[1])
  }
  return slugs.slice(0, 4)
}

export function parseFilmPage(html: string): FilmPage {
  const og = html.match(/<meta property="og:title" content="([^"]*)"/)
  const named = og ? splitNameYear(decodeEntities(og[1])) : { title: null, year: null }
  let avg: number | null = null
  const meta = html.match(/<meta name="twitter:data2" content="([\d.]+) out of 5"/)
  const ld = html.match(/"ratingValue"\s*:\s*([\d.]+)/)
  const raw = meta ? Number(meta[1]) : ld ? Number(ld[1]) : NaN
  if (Number.isFinite(raw) && raw > 0 && raw <= 5) avg = Math.round(raw * 100) / 100
  const countries = detailLinks(html, 'Countries|Country', 'country').slice(0, 6)
  const language = detailLinks(html, 'Primary Language|Language', 'language')[0] ?? firstLink(html, 'language')
  return { title: named.title, year: named.year, avg, countries, language }
}

/** Les liens `/films/<kind>/…` de la rubrique `heading` de l'onglet « Details » d'une page de film. */
function detailLinks(html: string, heading: string, kind: string): string[] {
  const m = html.match(new RegExp(`<h3>\\s*<span>\\s*(?:${heading})\\s*</span>\\s*</h3>\\s*<div[^>]*>([\\s\\S]*?)</div>`))
  if (!m) return []
  const out: string[] = []
  for (const a of m[1].matchAll(new RegExp(`<a[^>]*href="/films/${kind}/[a-z0-9-]+/"[^>]*>([^<]{1,60})</a>`, 'g'))) {
    const name = decodeEntities(a[1]).trim()
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

function firstLink(html: string, kind: string): string | null {
  const a = html.match(new RegExp(`<a[^>]*href="/films/${kind}/[a-z0-9-]+/"[^>]*>([^<]{1,60})</a>`))
  return a ? decodeEntities(a[1]).trim() || null : null
}

/** Les résultats de `/s/search/members/<q>/`. */
export function parseMemberSearch(html: string): MemberHit[] {
  const hits: MemberHit[] = []
  for (const chunk of html.split(/<li\b/).slice(1)) {
    const link = chunk.match(/<a[^>]*href="\/([a-z0-9_]{2,30})\/"[^>]*class="[^"]*\bname\b[^"]*"[^>]*>([\s\S]*?)<\/a>/)
      ?? chunk.match(/<a[^>]*class="[^"]*\bname\b[^"]*"[^>]*href="\/([a-z0-9_]{2,30})\/"[^>]*>([\s\S]*?)<\/a>/)
    if (!link) continue
    const username = link[1]
    if (hits.some((h) => h.username === username)) continue
    const displayName = decodeEntities(link[2].replace(/<[^>]+>/g, '')).trim() || username
    hits.push({ username, displayName })
  }
  return hits
}
