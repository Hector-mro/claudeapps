// unboxd (../letterboxd/), une autre application du même site :
// statistiques Letterboxd entre amis. Ce module garde les groupes et les
// données Letterboxd de leurs membres, et les rafraîchit chaque semaine.
//
// Pas de compte ni de code d'accès : un groupe s'ouvre par son identifiant
// aléatoire, que le lien de partage transmet. Les routes sont donc ouvertes,
// avec des plafonds (groupes, membres, lignes importées) pour qu'on ne puisse
// pas en abuser.
//
// D'où viennent les données :
// - le flux RSS du membre (`/<pseudo>/rss/`) : ses 50 dernières entrées de
//   journal, avec note, titre, année. Il répond toujours, c'est la base ;
// - les pages de son profil (tous ses films notés, sa liste d'envies, ses
//   favoris) et la page de chaque film (moyenne Letterboxd), quand Letterboxd
//   les laisse lire : elles peuvent être derrière un défi anti-robot. Dans ce
//   cas le Worker s'arrête là (pause d'un jour) sans chercher à le contourner ;
// - l'export Letterboxd du membre (paramètres → « Export your data »), importé
//   depuis l'application : l'historique complet quand les pages restent fermées.
//
// Le cron (index.ts) appelle `runLetterboxd` toutes les cinq minutes, sur son
// propre déclencheur pour ne jamais retarder les notifications de Tâches. Chaque
// passage avance un peu, avec un budget de requêtes : la relecture complète
// d'un membre s'étale sur plusieurs passages (état dans `lb_members.crawl`).
import {
  isChallenge,
  normTitle,
  normalizeUsername,
  parseFavorites,
  parseFilmPage,
  parseGrid,
  parseMemberSearch,
  parseRss,
  type GridItem,
  type MemberHit,
  type RssEntry,
} from './letterboxd-parse'

export interface LetterboxdEnv {
  DB: D1Database
  /** Développement seulement (`.dev.vars`) : un faux Letterboxd local, pour les liens courts aussi. */
  LETTERBOXD_ORIGIN?: string
}

let SITE = 'https://letterboxd.com'
let SHORT = 'https://boxd.it'

function configure(env: LetterboxdEnv): void {
  SITE = env.LETTERBOXD_ORIGIN || 'https://letterboxd.com'
  SHORT = env.LETTERBOXD_ORIGIN ? `${env.LETTERBOXD_ORIGIN}/boxd` : 'https://boxd.it'
}
const USER_AGENT = 'Mozilla/5.0 (compatible; cineclub-stats/1.0)'

const WEEK_MS = 7 * 24 * 3600 * 1000
const DAY_MS = 24 * 3600 * 1000
const HOUR_MS = 3600 * 1000
/** Le flux d'un membre (son journal récent) est relu au moins aussi souvent, sans les pages du profil. */
const FEED_MAX_AGE_MS = 6 * HOUR_MS
/** Le journal récent (écran « Séances ») est gardé ce temps-là, puis effacé par le ménage du jour. */
const DIARY_KEEP_MS = 120 * DAY_MS
/** Ce que la lecture d'un groupe en renvoie. */
const DIARY_SENT_MS = 60 * DAY_MS
/** Moyenne Letterboxd relue au plus une fois par mois. */
const AVG_MAX_AGE_MS = 30 * DAY_MS
/** Films jamais lus examinés par passage du cron, pour écarter ceux qu'une seule personne veut voir. */
const CLASSIFY_BATCH = 200
/** Après un refus de Letterboxd, plus aucune page HTML pendant ce délai. */
const BLOCK_PAUSE_MS = DAY_MS

export const MAX_GROUPS = 300
export const MAX_MEMBERS = 30
const MAX_NAME = 60
const MAX_IMPORT_ROWS = 15000
const MAX_PAGES = 80

/** Requêtes vers Letterboxd par passage du cron (les comptes gratuits en permettent 50, D1 compris). */
const BUDGET = { rss: 4, html: 6, short: 4 }

type Json = (body: unknown, status?: number) => Response

interface MemberRow {
  username: string
  display_name: string | null
  favorites: string | null
  status: string
  profile: string
  rss_at: number | null
  profile_at: number | null
  imported_at: number | null
  next_sync_at: number
  crawl: string | null
}

interface Crawl {
  started: number
  phase: 'rss' | 'profile' | 'films' | 'watchlist'
  page: number
  /** Films notés et envies vus pendant cette relecture. */
  rated: number
  wanted: number
}

interface FilmUpsert {
  key: string
  boxd?: string | null
  title: string
  year: number | null
  tmdb?: number | null
}

// ------------------------------------------------------------------ routes

const GROUP_ID_RE = /^[a-z0-9]{12}$/

export function newGroupId(): string {
  const alphabet = 'abcdefghijkmnopqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/g, ' ').trim()
  return name.length >= 1 && name.length <= MAX_NAME ? name : null
}

/** `{ pseudo: "Nom" | null }` → [[pseudo, nom | null]] pour les membres du groupe ; null si mal formé. */
export function parseAliases(value: unknown, members: string[]): [string, string | null][] | null {
  if (value === undefined) return []
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const out: [string, string | null][] = []
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const u = normalizeUsername(key)
    if (!u || !members.includes(u)) return null
    if (raw === null || raw === '') {
      out.push([u, null])
      continue
    }
    if (typeof raw !== 'string') return null
    const alias = raw.replace(/\s+/g, ' ').trim()
    if (alias.length > 40) return null
    out.push([u, alias || null])
  }
  return out.length <= MAX_MEMBERS ? out : null
}

function usernames(value: unknown): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_MEMBERS) return null
  const out: string[] = []
  for (const v of value) {
    const u = normalizeUsername(v)
    if (!u) return null
    if (!out.includes(u)) out.push(u)
  }
  return out
}

/**
 * Les routes `/api/lb/…`. Renvoie null pour un autre chemin. Une erreur de D1
 * devient une réponse 500 avec les en-têtes CORS, lisible par l'application.
 */
export async function handleLetterboxd(
  request: Request,
  env: LetterboxdEnv,
  ctx: ExecutionContext,
  pathname: string,
  json: Json,
): Promise<Response | null> {
  if (!pathname.startsWith('/api/lb/')) return null
  configure(env)
  try {
    return await route(request, env, ctx, pathname, json)
  } catch (error) {
    console.error('letterboxd route failed', pathname, error)
    return json({ error: 'server_error' }, 500)
  }
}

async function route(request: Request, env: LetterboxdEnv, ctx: ExecutionContext, pathname: string, json: Json): Promise<Response> {
  const now = Date.now()
  const db = env.DB
  const method = request.method

  if (pathname === '/api/lb/search' && method === 'GET') {
    const q = new URL(request.url).searchParams.get('q') ?? ''
    return json(await searchMembers(db, q, now))
  }

  if (pathname === '/api/lb/groups' && method === 'POST') {
    const body = await readBody(request)
    const name = cleanName(body?.name)
    const members = usernames(body?.members)
    if (!name || !members) return json({ error: 'bad_request' }, 400)
    const count = await db.prepare('SELECT COUNT(*) AS n FROM lb_groups').first<{ n: number }>()
    if ((count?.n ?? 0) >= MAX_GROUPS) return json({ error: 'full' }, 503)
    const id = newGroupId()
    await db.batch([
      db.prepare('INSERT INTO lb_groups (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)').bind(id, name, now),
      ...addMembersStatements(db, id, members, 0),
    ])
    if (members.length > 0) ctx.waitUntil(readFeedsNow(db, members, now))
    return json({ id })
  }

  const m = pathname.match(/^\/api\/lb\/groups\/([a-z0-9]{12})(?:\/(update|delete|refresh|import|collect))?$/)
  if (!m || !GROUP_ID_RE.test(m[1])) return json({ error: 'not_found' }, 404)
  const id = m[1]
  const action = m[2] ?? null
  const group = await db.prepare('SELECT id, name, updated_at FROM lb_groups WHERE id = ?1').bind(id).first<{ id: string; name: string; updated_at: number }>()
  if (!group) return json({ error: 'not_found' }, 404)

  if (action === null && method === 'GET') return json(await readGroup(db, group))

  if (method !== 'POST') return json({ error: 'not_found' }, 404)

  if (action === 'delete') {
    await db.batch([
      db.prepare('DELETE FROM lb_group_members WHERE group_id = ?1').bind(id),
      db.prepare('DELETE FROM lb_groups WHERE id = ?1').bind(id),
    ])
    return json({ ok: true })
  }

  const current = (await db.prepare('SELECT username FROM lb_group_members WHERE group_id = ?1').bind(id).all<{ username: string }>()).results.map((r) => r.username)

  if (action === 'update') {
    const body = await readBody(request)
    const name = body?.name === undefined ? group.name : cleanName(body.name)
    const add = usernames(body?.add)
    const remove = usernames(body?.remove)
    const aliases = parseAliases(body?.aliases, current)
    if (!name || !add || !remove || !aliases) return json({ error: 'bad_request' }, 400)
    const fresh = add.filter((u) => !current.includes(u))
    if (current.length - remove.filter((u) => current.includes(u)).length + fresh.length > MAX_MEMBERS) {
      return json({ error: 'too_many_members' }, 400)
    }
    const maxPos = await db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM lb_group_members WHERE group_id = ?1').bind(id).first<{ p: number }>()
    await db.batch([
      db.prepare('UPDATE lb_groups SET name = ?2, updated_at = ?3 WHERE id = ?1').bind(id, name, now),
      db.prepare('DELETE FROM lb_group_members WHERE group_id = ?1 AND username IN (SELECT value FROM json_each(?2))').bind(id, JSON.stringify(remove)),
      ...addMembersStatements(db, id, fresh, (maxPos?.p ?? -1) + 1),
      ...aliases.map(([u, alias]) => db.prepare('UPDATE lb_group_members SET alias = ?3 WHERE group_id = ?1 AND username = ?2').bind(id, u, alias)),
    ])
    if (fresh.length > 0) ctx.waitUntil(readFeedsNow(db, fresh, now))
    return json(await readGroup(db, { ...group, name, updated_at: now }))
  }

  if (action === 'refresh') {
    // Relire bientôt les membres qui ne l'ont pas été depuis une heure ; le flux tout de suite.
    const stale = (
      await db
        .prepare(
          `SELECT m.username FROM lb_members m JOIN lb_group_members g ON g.username = m.username
           WHERE g.group_id = ?1 AND (m.rss_at IS NULL OR m.rss_at < ?2)`,
        )
        .bind(id, now - HOUR_MS)
        .all<{ username: string }>()
    ).results.map((r) => r.username)
    if (stale.length > 0) {
      await db
        .prepare('UPDATE lb_members SET next_sync_at = ?2 WHERE crawl IS NULL AND username IN (SELECT value FROM json_each(?1))')
        .bind(JSON.stringify(stale), now)
        .run()
      ctx.waitUntil(readFeedsNow(db, stale, now))
    }
    return json({ ok: true, refreshing: stale.length })
  }

  if (action === 'import') {
    const body = await readBody(request)
    const username = normalizeUsername(body?.username)
    if (!username || !current.includes(username)) return json({ error: 'bad_request' }, 400)
    const parsed = parseImport(body)
    if (!parsed) return json({ error: 'bad_request' }, 400)
    const counts = await importExport(db, username, parsed, now)
    return json({ ok: true, ...counts })
  }

  if (action === 'collect') {
    const parsed = parseCollect(await readBody(request), current)
    if (!parsed) return json({ error: 'bad_request' }, 400)
    return json({ ok: true, ...(await storeCollect(db, parsed, now)) })
  }

  return json({ error: 'not_found' }, 404)
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const body: unknown = await request.json().catch(() => null)
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function addMembersStatements(db: D1Database, groupId: string, members: string[], firstPosition: number): D1PreparedStatement[] {
  if (members.length === 0) return []
  const list = JSON.stringify(members)
  return [
    db.prepare('INSERT OR IGNORE INTO lb_members (username) SELECT value FROM json_each(?1)').bind(list),
    db
      .prepare(
        `INSERT OR IGNORE INTO lb_group_members (group_id, username, position)
         SELECT ?1, value, ?2 + key FROM json_each(?3)`,
      )
      .bind(groupId, firstPosition, list),
  ]
}

// ------------------------------------------------------------------ lecture d'un groupe

export interface GroupData {
  id: string
  name: string
  updatedAt: number
  members: {
    username: string
    displayName: string | null
    /** Le nom choisi pour ce membre dans ce groupe, ou null. */
    alias: string | null
    status: string
    profile: string
    rssAt: number | null
    profileAt: number | null
    importedAt: number | null
    syncing: boolean
    favorites: string[] | null
  }[]
  /** clé → [titre, année, moyenne Letterboxd, pays (null = pas encore lus), langue principale] */
  films: Record<string, [string, number | null, number | null, string[] | null, string | null]>
  /** pseudo → [[clé du film, note], …] */
  ratings: Record<string, [string, number][]>
  /** pseudo → [clé du film, …] */
  watchlist: Record<string, string[]>
  /**
   * Le journal des 60 derniers jours, du plus récent au plus ancien :
   * [pseudo, clé du film, jour vu « AAAA-MM-JJ » | null, publié (ms), note | null,
   *  aimé 0/1, revu 0/1, critique | null, spoiler 0/1, affiche | null]
   */
  diary: DiaryRow[]
}

export type DiaryRow = [string, string, string | null, number, number | null, number, number, string | null, number, string | null]

async function readGroup(db: D1Database, group: { id: string; name: string; updated_at: number }): Promise<GroupData> {
  const since = Date.now() - DIARY_SENT_MS
  const [members, ratings, watchlist, films, diary] = await db.batch([
    db
      .prepare(
        `SELECT m.*, g.alias AS alias FROM lb_group_members g JOIN lb_members m ON m.username = g.username
         WHERE g.group_id = ?1 ORDER BY g.position`,
      )
      .bind(group.id),
    db
      .prepare(
        `SELECT r.username, r.film, r.rating FROM lb_ratings r
         JOIN lb_group_members g ON g.username = r.username WHERE g.group_id = ?1`,
      )
      .bind(group.id),
    db
      .prepare(
        `SELECT w.username, w.film FROM lb_watchlist w
         JOIN lb_group_members g ON g.username = w.username WHERE g.group_id = ?1`,
      )
      .bind(group.id),
    db
      .prepare(
        `SELECT f.key, f.title, f.year, f.avg, f.countries, f.language FROM lb_films f WHERE f.key IN (
           SELECT r.film FROM lb_ratings r JOIN lb_group_members g ON g.username = r.username WHERE g.group_id = ?1
           UNION SELECT w.film FROM lb_watchlist w JOIN lb_group_members g ON g.username = w.username WHERE g.group_id = ?1
           UNION SELECT d.film FROM lb_diary d JOIN lb_group_members g ON g.username = d.username WHERE g.group_id = ?1 AND d.at >= ?2
           UNION SELECT j.value FROM lb_group_members g JOIN lb_members m ON m.username = g.username, json_each(m.favorites) j
             WHERE g.group_id = ?1 AND m.favorites IS NOT NULL)`,
      )
      .bind(group.id, since),
    db
      .prepare(
        `SELECT d.username, d.film, d.watched, d.at, d.rating, d.liked, d.rewatch, d.review, d.spoiler, d.poster
         FROM lb_diary d JOIN lb_group_members g ON g.username = d.username
         WHERE g.group_id = ?1 AND d.at >= ?2 ORDER BY d.at DESC LIMIT 600`,
      )
      .bind(group.id, since),
  ])
  const out: GroupData = { id: group.id, name: group.name, updatedAt: group.updated_at, members: [], films: {}, ratings: {}, watchlist: {}, diary: [] }
  for (const row of members.results as unknown as (MemberRow & { alias: string | null })[]) {
    out.members.push({
      username: row.username,
      displayName: row.display_name,
      alias: row.alias,
      status: row.status,
      profile: row.profile,
      rssAt: row.rss_at,
      profileAt: row.profile_at,
      importedAt: row.imported_at,
      syncing: row.crawl !== null || row.rss_at === null,
      favorites: row.favorites ? (JSON.parse(row.favorites) as string[]) : null,
    })
    out.ratings[row.username] = []
    out.watchlist[row.username] = []
  }
  for (const r of ratings.results as { username: string; film: string; rating: number }[]) out.ratings[r.username]?.push([r.film, r.rating])
  for (const w of watchlist.results as { username: string; film: string }[]) out.watchlist[w.username]?.push(w.film)
  for (const f of films.results as { key: string; title: string; year: number | null; avg: number | null; countries: string | null; language: string | null }[]) {
    out.films[f.key] = [f.title, f.year, f.avg, f.countries === null ? null : (JSON.parse(f.countries) as string[]), f.language]
  }
  type D = { username: string; film: string; watched: string | null; at: number; rating: number | null; liked: number; rewatch: number; review: string | null; spoiler: number; poster: string | null }
  for (const d of diary.results as D[]) {
    out.diary.push([d.username, d.film, d.watched, d.at, d.rating, d.liked, d.rewatch, d.review, d.spoiler, d.poster])
  }
  return out
}

// ------------------------------------------------------------------ recherche de membres

async function searchMembers(db: D1Database, raw: string, now: number): Promise<{ results: (MemberHit & { known: boolean })[]; searched: boolean }> {
  const q = raw.trim().replace(/^@/, '').toLowerCase().slice(0, 40)
  if (q.length < 2) return { results: [], searched: false }
  const results: (MemberHit & { known: boolean })[] = []
  const push = (hit: MemberHit, known: boolean) => {
    if (results.length < 10 && !results.some((r) => r.username === hit.username)) results.push({ ...hit, known })
  }

  // 1. Les membres déjà connus (d'autres groupes) : sans réseau.
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`
  const known = await db
    .prepare(
      `SELECT username, display_name FROM lb_members WHERE status = 'ok'
       AND (username LIKE ?1 ESCAPE '\\' OR lower(display_name) LIKE ?1 ESCAPE '\\') ORDER BY username LIMIT 5`,
    )
    .bind(like)
    .all<{ username: string; display_name: string | null }>()
  for (const k of known.results) push({ username: k.username, displayName: k.display_name ?? k.username }, true)

  // 2. Le pseudo exact : son flux RSS dit s'il existe, et le nom affiché.
  const exact = normalizeUsername(q)
  if (exact && !results.some((r) => r.username === exact)) {
    const feed = await fetchFeed(exact)
    if (feed.kind === 'ok') push({ username: exact, displayName: feed.feed.displayName ?? exact }, false)
  }

  // 3. La recherche de Letterboxd, si elle se laisse lire.
  let searched = false
  if (!(await htmlPaused(db, now))) {
    const page = await fetchHtml(`${SITE}/s/search/members/${encodeURIComponent(q)}/`)
    if (page.kind === 'ok') {
      searched = true
      for (const hit of parseMemberSearch(page.html)) push(hit, false)
    } else if (page.kind === 'blocked') await pauseHtml(db, now)
  }
  return { results, searched }
}

// ------------------------------------------------------------------ réseau

type FeedResult = { kind: 'ok'; feed: ReturnType<typeof parseRss> } | { kind: 'missing' } | { kind: 'error' }
type HtmlResult = { kind: 'ok'; html: string } | { kind: 'missing' } | { kind: 'blocked' } | { kind: 'error' }

async function fetchFeed(username: string): Promise<FeedResult> {
  try {
    const res = await fetch(`${SITE}/${username}/rss/`, { headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml' } })
    if (res.status === 404) return { kind: 'missing' }
    if (!res.ok) return { kind: 'error' }
    const xml = await res.text()
    if (!xml.includes('<rss')) return { kind: 'error' }
    return { kind: 'ok', feed: parseRss(xml) }
  } catch {
    return { kind: 'error' }
  }
}

async function fetchHtml(url: string): Promise<HtmlResult> {
  try {
    const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'text/html' } })
    const html = await res.text()
    if (res.status === 404) return { kind: 'missing' }
    if (isChallenge(res.status, res.headers, html)) return { kind: 'blocked' }
    if (!res.ok) return { kind: 'error' }
    return { kind: 'ok', html }
  } catch {
    return { kind: 'error' }
  }
}

/** `https://boxd.it/<code>` (liens de l'export) redirige vers `/film/<slug>/` : on lit seulement la redirection. */
async function resolveShortLink(code: string): Promise<string | null | 'error'> {
  try {
    const res = await fetch(`${SHORT}/${code}`, { redirect: 'manual', headers: { 'user-agent': USER_AGENT } })
    const location = res.headers.get('location') ?? ''
    const m = location.match(/\/film\/([a-z0-9-]+)\/?$/)
    if (m) return m[1]
    return res.status === 404 ? null : 'error'
  } catch {
    return 'error'
  }
}

async function htmlPaused(db: D1Database, now: number): Promise<boolean> {
  const row = await db.prepare("SELECT value FROM lb_meta WHERE key = 'html_paused_until'").first<{ value: string }>()
  return row !== null && Number(row.value) > now
}

async function pauseHtml(db: D1Database, now: number): Promise<void> {
  await db
    .prepare("INSERT INTO lb_meta (key, value) VALUES ('html_paused_until', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(String(now + BLOCK_PAUSE_MS))
    .run()
}

// ------------------------------------------------------------------ écriture

function filmStatement(db: D1Database, films: FilmUpsert[]): D1PreparedStatement {
  const rows = films.map((f) => ({ key: f.key, title: f.title, year: f.year, norm: normTitle(f.title, f.year), tmdb: f.tmdb ?? null, boxd: f.boxd ?? null }))
  // Un titre sans année (grille ancienne) ne remplace pas un titre daté.
  return db
    .prepare(
      `INSERT INTO lb_films (key, title, year, norm, tmdb, boxd)
       SELECT json_extract(value, '$.key'), json_extract(value, '$.title'), json_extract(value, '$.year'),
              json_extract(value, '$.norm'), json_extract(value, '$.tmdb'), json_extract(value, '$.boxd')
       FROM json_each(?1) WHERE true
       ON CONFLICT (key) DO UPDATE SET
         title = CASE WHEN excluded.year IS NULL AND lb_films.year IS NOT NULL THEN lb_films.title ELSE excluded.title END,
         norm = CASE WHEN excluded.year IS NULL AND lb_films.year IS NOT NULL THEN lb_films.norm ELSE excluded.norm END,
         year = COALESCE(excluded.year, lb_films.year),
         tmdb = COALESCE(excluded.tmdb, lb_films.tmdb),
         boxd = COALESCE(excluded.boxd, lb_films.boxd)
       WHERE (excluded.year IS NOT NULL AND (lb_films.title IS NOT excluded.title OR lb_films.year IS NOT excluded.year))
          OR (lb_films.year IS NULL AND lb_films.title IS NOT excluded.title)
          OR (excluded.tmdb IS NOT NULL AND lb_films.tmdb IS NOT excluded.tmdb)
          OR (excluded.boxd IS NOT NULL AND lb_films.boxd IS NOT excluded.boxd)`,
    )
    .bind(JSON.stringify(rows))
}

/**
 * Un film vu par quelqu'un (noté, au journal, en favori) ou voulu par deux
 * personnes : sa page est lue pour sa moyenne et ses pays. Ceux qu'une seule
 * personne veut voir ne le sont pas, pour épargner Letterboxd et le cron. Ils
 * gardent `avg_at = 0` (« pas lu exprès ») hors des index de lecture.
 */
const READABLE = `(EXISTS (SELECT 1 FROM lb_ratings r WHERE r.film = lb_films.key)
  OR EXISTS (SELECT 1 FROM lb_diary d WHERE d.film = lb_films.key)
  OR lb_films.key IN (SELECT j.value FROM lb_members m, json_each(m.favorites) j WHERE m.favorites IS NOT NULL)
  OR (SELECT COUNT(*) FROM lb_watchlist w WHERE w.film = lb_films.key) >= 2)`

/** Ces films viennent d'être vus : s'ils avaient été écartés, leur page est à lire. */
function wakeStatement(db: D1Database, keys: string[]): D1PreparedStatement {
  return db
    .prepare('UPDATE lb_films SET avg_at = NULL WHERE +avg_at = 0 AND key IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(keys))
}

/**
 * Une note ne remplace la précédente que si elle est au moins aussi récente :
 * `updated_at` est la date de l'entrée du journal (flux), de la note (export)
 * ou de la lecture du profil, qui donne l'état présent.
 */
function ratingStatement(db: D1Database, username: string, rows: { film: string; rating: number; at: number }[], source: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO lb_ratings (username, film, rating, source, updated_at)
       SELECT ?1, json_extract(value, '$.film'), json_extract(value, '$.rating'), ?2, json_extract(value, '$.at')
       FROM json_each(?3) WHERE true
       ON CONFLICT (username, film) DO UPDATE SET
         rating = excluded.rating, source = excluded.source, updated_at = excluded.updated_at
       WHERE excluded.updated_at >= lb_ratings.updated_at
         AND (excluded.updated_at > lb_ratings.updated_at OR lb_ratings.rating IS NOT excluded.rating OR lb_ratings.source IS NOT excluded.source)`,
    )
    .bind(username, source, JSON.stringify(rows))
}

function watchlistStatement(db: D1Database, username: string, films: string[], source: string, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO lb_watchlist (username, film, source, updated_at)
       SELECT ?1, value, ?2, ?3 FROM json_each(?4) WHERE true
       ON CONFLICT (username, film) DO UPDATE SET source = excluded.source, updated_at = excluded.updated_at`,
    )
    .bind(username, source, at, JSON.stringify(films))
}

/** Le flux RSS d'un membre : nom affiché, existence du compte, dernières notes. */
async function storeFeed(db: D1Database, username: string, feed: FeedResult, now: number): Promise<void> {
  if (feed.kind === 'error') return
  if (feed.kind === 'missing') {
    await db.prepare("UPDATE lb_members SET status = 'missing', rss_at = ?2 WHERE username = ?1").bind(username, now).run()
    return
  }
  // Plusieurs entrées pour un même film (revisionnages) : la plus récente compte.
  const latest = new Map<string, (typeof feed.feed.entries)[number]>()
  for (const e of feed.feed.entries) {
    const prev = latest.get(e.slug)
    if (!prev || e.at > prev.at) latest.set(e.slug, e)
  }
  const entries = [...latest.values()]
  const rated = entries.filter((e) => e.rating !== null).map((e) => ({ film: e.slug, rating: e.rating as number, at: e.at }))
  const statements = [
    db
      .prepare("UPDATE lb_members SET status = 'ok', display_name = COALESCE(?2, display_name), rss_at = ?3 WHERE username = ?1")
      .bind(username, feed.feed.displayName, now),
  ]
  if (entries.length > 0) statements.push(filmStatement(db, entries.map((e) => ({ key: e.slug, title: e.title, year: e.year, tmdb: e.tmdb }))))
  if (rated.length > 0) statements.push(ratingStatement(db, username, rated, 'rss'))
  const recent = feed.feed.entries.filter((e) => e.at >= now - DIARY_KEEP_MS)
  if (recent.length > 0) statements.push(diaryStatement(db, username, recent))
  if (entries.length > 0) statements.push(wakeStatement(db, entries.map((e) => e.slug)))
  await db.batch(statements)
}

/** Les entrées récentes du journal : ajoutées, ou mises à jour si la personne les a modifiées. */
function diaryStatement(db: D1Database, username: string, entries: RssEntry[]): D1PreparedStatement {
  const rows = entries.map((e) => ({
    id: e.id, film: e.slug, watched: e.watched, at: e.at, rating: e.rating,
    liked: e.liked ? 1 : 0, rewatch: e.rewatch ? 1 : 0, review: e.review, spoiler: e.spoiler ? 1 : 0, poster: e.poster,
  }))
  return db
    .prepare(
      `INSERT INTO lb_diary (username, id, film, watched, at, rating, liked, rewatch, review, spoiler, poster)
       SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.film'), json_extract(value, '$.watched'),
              json_extract(value, '$.at'), json_extract(value, '$.rating'), json_extract(value, '$.liked'),
              json_extract(value, '$.rewatch'), json_extract(value, '$.review'), json_extract(value, '$.spoiler'),
              json_extract(value, '$.poster')
       FROM json_each(?2) WHERE true
       ON CONFLICT (username, id) DO UPDATE SET
         watched = excluded.watched, rating = excluded.rating, liked = excluded.liked, rewatch = excluded.rewatch,
         review = excluded.review, spoiler = excluded.spoiler, poster = excluded.poster
       WHERE lb_diary.watched IS NOT excluded.watched OR lb_diary.rating IS NOT excluded.rating
          OR lb_diary.liked IS NOT excluded.liked OR lb_diary.rewatch IS NOT excluded.rewatch
          OR lb_diary.review IS NOT excluded.review OR lb_diary.spoiler IS NOT excluded.spoiler
          OR lb_diary.poster IS NOT excluded.poster`,
    )
    .bind(username, JSON.stringify(rows))
}

/** Juste après l'ajout d'un membre ou une demande d'actualisation : son flux, tout de suite. */
async function readFeedsNow(db: D1Database, members: string[], now: number): Promise<void> {
  for (const username of members.slice(0, 10)) {
    try {
      await storeFeed(db, username, await fetchFeed(username), now)
    } catch (error) {
      console.error('letterboxd feed not stored', username, error)
    }
  }
}

function gridFilms(items: GridItem[]): FilmUpsert[] {
  return items.map((i) => ({ key: i.slug, title: i.title ?? i.slug.replace(/-/g, ' '), year: i.year, boxd: i.lid }))
}

// ------------------------------------------------------------------ import de l'export Letterboxd

export interface ImportRow {
  name: string
  year: number | null
  uri: string | null
  rating: number | null
  date: number
}

export interface ImportBody {
  ratings: ImportRow[]
  /** null : l'export envoyé n'avait pas de liste d'envies, celle connue reste. */
  watchlist: ImportRow[] | null
  favorites: string[] | null
}

function boxdCode(uri: string | null): string | null {
  const m = uri?.match(/boxd\.it\/([A-Za-z0-9]+)/)
  return m ? m[1] : null
}

function parseRows(value: unknown, withRating: boolean): ImportRow[] | null {
  if (!Array.isArray(value) || value.length > MAX_IMPORT_ROWS) return null
  const rows: ImportRow[] = []
  for (const v of value) {
    if (typeof v !== 'object' || v === null) return null
    const r = v as Record<string, unknown>
    if (typeof r.name !== 'string' || r.name.length === 0 || r.name.length > 300) return null
    const year = typeof r.year === 'number' && Number.isInteger(r.year) ? r.year : null
    const uri = typeof r.uri === 'string' && r.uri.length < 200 ? r.uri : null
    const rating = typeof r.rating === 'number' && r.rating >= 0.5 && r.rating <= 5 ? Math.round(r.rating * 2) / 2 : null
    if (withRating && rating === null) continue
    const date = typeof r.date === 'number' && Number.isFinite(r.date) ? r.date : 0
    rows.push({ name: r.name, year, uri, rating, date })
  }
  return rows
}

export function parseImport(body: Record<string, unknown> | null): ImportBody | null {
  if (!body) return null
  const ratings = parseRows(body.ratings ?? [], true)
  const watchlist = body.watchlist === undefined ? null : parseRows(body.watchlist, false)
  if (!ratings || (body.watchlist !== undefined && !watchlist)) return null
  let favorites: string[] | null = null
  if (Array.isArray(body.favorites)) {
    favorites = body.favorites.filter((f): f is string => typeof f === 'string' && f.length < 200).slice(0, 4)
  }
  return { ratings, watchlist, favorites }
}

/**
 * Rapproche chaque ligne d'un film connu (même titre, même année) ; sinon le
 * film prend la clé `boxd:<code>` du lien court, que le cron résout ensuite.
 */
async function importExport(db: D1Database, username: string, body: ImportBody, now: number): Promise<{ ratings: number; watchlist: number }> {
  const all = [...body.ratings, ...(body.watchlist ?? [])]
  const norms = [...new Set(all.map((r) => normTitle(r.name, r.year)))]
  const codes = [...new Set([...all.map((r) => boxdCode(r.uri)), ...(body.favorites ?? []).map(boxdCode)].filter((c): c is string => c !== null))]
  // Le code court connu (lu dans une grille) est le rapprochement le plus sûr.
  const byCode = new Map<string, string>()
  for (let i = 0; i < codes.length; i += 2000) {
    const rows = await db
      .prepare('SELECT key, boxd FROM lb_films WHERE boxd IN (SELECT value FROM json_each(?1))')
      .bind(JSON.stringify(codes.slice(i, i + 2000)))
      .all<{ key: string; boxd: string }>()
    for (const r of rows.results) byCode.set(r.boxd, r.key)
  }
  const known = new Map<string, string>()
  // Par paquets : la liste peut être longue.
  for (let i = 0; i < norms.length; i += 2000) {
    const rows = await db
      .prepare(`SELECT key, norm FROM lb_films WHERE norm IN (SELECT value FROM json_each(?1)) ORDER BY key LIKE 'boxd:%'`)
      .bind(JSON.stringify(norms.slice(i, i + 2000)))
      .all<{ key: string; norm: string }>()
    for (const r of rows.results) if (!known.has(r.norm)) known.set(r.norm, r.key)
  }
  const newFilms = new Map<string, FilmUpsert>()
  const byUri = new Map<string, string>()
  const keyOf = (row: ImportRow): string | null => {
    const norm = normTitle(row.name, row.year)
    const code = boxdCode(row.uri)
    let key = (code ? byCode.get(code) : undefined) ?? known.get(norm) ?? null
    if (!key && code) {
      key = `boxd:${code}`
      newFilms.set(key, { key, title: row.name, year: row.year, boxd: code })
    }
    if (key && code) byUri.set(code, key)
    return key
  }
  const ratings = body.ratings.flatMap((r) => {
    const film = keyOf(r)
    return film ? [{ film, rating: r.rating as number, at: r.date }] : []
  })
  const wanted = [...new Set((body.watchlist ?? []).flatMap((r) => keyOf(r) ?? []))]
  const favorites = body.favorites?.flatMap((uri) => {
    const code = boxdCode(uri)
    if (!code) return []
    const key = byUri.get(code) ?? byCode.get(code) ?? `boxd:${code}`
    if (key.startsWith('boxd:')) newFilms.set(key, { key, title: '', year: null, boxd: code })
    return [key]
  })

  const statements: D1PreparedStatement[] = []
  const films = [...newFilms.values()]
  for (let i = 0; i < films.length; i += 2000) {
    // Un film déjà connu sous cette clé garde son titre (INSERT OR IGNORE).
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO lb_films (key, title, year, norm, boxd)
           SELECT json_extract(value, '$.key'), json_extract(value, '$.title'), json_extract(value, '$.year'),
                  json_extract(value, '$.norm'), json_extract(value, '$.boxd')
           FROM json_each(?1)`,
        )
        .bind(JSON.stringify(films.slice(i, i + 2000).map((f) => ({ ...f, norm: normTitle(f.title, f.year) })))),
    )
  }
  // L'export remplace l'import précédent ; les notes plus récentes (flux, profil) restent.
  statements.push(db.prepare("DELETE FROM lb_ratings WHERE username = ?1 AND source = 'import'").bind(username))
  for (let i = 0; i < ratings.length; i += 3000) statements.push(ratingStatement(db, username, ratings.slice(i, i + 3000), 'import'))
  if (body.watchlist) statements.push(db.prepare('DELETE FROM lb_watchlist WHERE username = ?1').bind(username))
  if (wanted.length > 0) statements.push(watchlistStatement(db, username, wanted, 'import', now))
  statements.push(
    db
      .prepare('UPDATE lb_members SET imported_at = ?2, favorites = COALESCE(?3, favorites) WHERE username = ?1')
      .bind(username, now, favorites && favorites.length > 0 ? JSON.stringify(favorites) : null),
  )
  const seen = [...ratings.map((r) => r.film), ...(favorites ?? [])]
  for (let i = 0; i < seen.length; i += 3000) statements.push(wakeStatement(db, seen.slice(i, i + 3000)))
  await db.batch(statements)
  return { ratings: ratings.length, watchlist: wanted.length }
}

// ------------------------------------------------------------------ collecte depuis le navigateur

// Le bouton « Collecter » (../letterboxd/assets/collect.js) lit, dans le
// navigateur de quelqu'un ouvert sur letterboxd.com, les pages que le Worker ne
// peut pas lire : tous les films notés, la liste d'envies, les favoris, et la
// moyenne des films. Il les envoie ici, directement ou par un fichier importé
// dans l'application. Seuls les membres du groupe sont acceptés.

export interface CollectFilm {
  slug: string
  lid: string | null
  title: string
  year: number | null
  rating: number | null
}

export interface CollectMember {
  username: string
  /** Toutes les pages ont été lues : ce qui manque n'est plus noté. */
  complete: boolean
  films: CollectFilm[]
  watchlist: CollectFilm[] | null
  favorites: string[] | null
}

export interface CollectBody {
  members: CollectMember[]
  averages: { slug: string; avg: number | null; title: string | null; year: number | null; countries: string[] | null; language: string | null }[]
}

const SLUG_RE = /^[a-z0-9-]{1,120}$/

function collectFilms(value: unknown, withRating: boolean): CollectFilm[] | null {
  if (!Array.isArray(value) || value.length > MAX_IMPORT_ROWS) return null
  const out: CollectFilm[] = []
  for (const v of value) {
    if (typeof v !== 'object' || v === null) return null
    const f = v as Record<string, unknown>
    if (typeof f.slug !== 'string' || !SLUG_RE.test(f.slug)) return null
    const title = typeof f.title === 'string' && f.title.length > 0 && f.title.length <= 300 ? f.title : f.slug.replace(/-/g, ' ')
    const year = typeof f.year === 'number' && Number.isInteger(f.year) && f.year > 1870 && f.year < 2100 ? f.year : null
    const lid = typeof f.lid === 'string' && /^[A-Za-z0-9]{2,12}$/.test(f.lid) ? f.lid : null
    const rating = withRating && typeof f.rating === 'number' && f.rating >= 0.5 && f.rating <= 5 ? Math.round(f.rating * 2) / 2 : null
    out.push({ slug: f.slug, lid, title, year, rating })
  }
  return out
}

/** Le corps d'une collecte, ou null s'il est mal formé ou nomme quelqu'un hors du groupe. */
export function parseCollect(body: Record<string, unknown> | null, groupMembers: string[]): CollectBody | null {
  if (!body || !Array.isArray(body.members) || body.members.length > MAX_MEMBERS) return null
  const members: CollectMember[] = []
  for (const v of body.members) {
    if (typeof v !== 'object' || v === null) return null
    const m = v as Record<string, unknown>
    const username = normalizeUsername(m.username)
    if (!username || !groupMembers.includes(username)) return null
    const films = collectFilms(m.films ?? [], true)
    const watchlist = m.watchlist == null ? null : collectFilms(m.watchlist, false)
    if (!films || (m.watchlist != null && !watchlist)) return null
    const favorites = Array.isArray(m.favorites)
      ? m.favorites.filter((s): s is string => typeof s === 'string' && SLUG_RE.test(s)).slice(0, 4)
      : null
    members.push({ username, complete: m.complete === true, films, watchlist, favorites })
  }
  const averages: CollectBody['averages'] = []
  if (body.averages !== undefined) {
    if (!Array.isArray(body.averages) || body.averages.length > MAX_IMPORT_ROWS) return null
    for (const v of body.averages) {
      if (typeof v !== 'object' || v === null) return null
      const a = v as Record<string, unknown>
      if (typeof a.slug !== 'string' || !SLUG_RE.test(a.slug)) continue
      const avg = typeof a.avg === 'number' && a.avg > 0 && a.avg <= 5 ? Math.round(a.avg * 100) / 100 : null
      const countries = Array.isArray(a.countries)
        ? a.countries.filter((c): c is string => typeof c === 'string' && c.length > 0 && c.length <= 60).slice(0, 6)
        : null
      const language = typeof a.language === 'string' && a.language.length > 0 && a.language.length <= 60 ? a.language : null
      if (avg === null && countries === null) continue
      averages.push({
        slug: a.slug,
        avg,
        countries,
        language,
        title: typeof a.title === 'string' && a.title.length <= 300 ? a.title : null,
        year: typeof a.year === 'number' && Number.isInteger(a.year) ? a.year : null,
      })
    }
  }
  return { members, averages }
}

async function storeCollect(db: D1Database, body: CollectBody, now: number): Promise<{ members: number; ratings: number; averages: number }> {
  let ratings = 0
  for (const m of body.members) {
    const u = m.username
    const statements: D1PreparedStatement[] = []
    const films = [...m.films, ...(m.watchlist ?? [])]
    for (let i = 0; i < films.length; i += 1500) {
      statements.push(filmStatement(db, films.slice(i, i + 1500).map((f) => ({ key: f.slug, title: f.title, year: f.year, boxd: f.lid }))))
    }
    const rated = m.films.filter((f) => f.rating !== null).map((f) => ({ film: f.slug, rating: f.rating as number, at: now }))
    ratings += rated.length
    // Une note inchangée n'est pas réécrite : une collecte refaite chaque semaine
    // n'écrit que ce qui a bougé (D1 gratuit : 100 000 lignes écrites par jour).
    for (let i = 0; i < rated.length; i += 3000) {
      statements.push(
        db
          .prepare(
            `INSERT INTO lb_ratings (username, film, rating, source, updated_at)
             SELECT ?1, json_extract(value, '$.film'), json_extract(value, '$.rating'), 'profile', ?2
             FROM json_each(?3) WHERE true
             ON CONFLICT (username, film) DO UPDATE SET
               rating = excluded.rating, source = excluded.source, updated_at = excluded.updated_at
             WHERE excluded.updated_at >= lb_ratings.updated_at AND lb_ratings.rating IS NOT excluded.rating`,
          )
          .bind(u, now, JSON.stringify(rated.slice(i, i + 3000))),
      )
    }
    if (m.complete) {
      // Même prudence que la lecture par le Worker : effacer les notes que la
      // collecte n'a pas vues seulement si elle en a trouvé au moins la moitié.
      const before = await db.prepare('SELECT COUNT(*) AS n FROM lb_ratings WHERE username = ?1').bind(u).first<{ n: number }>()
      if (rated.length > 0 && rated.length >= (before?.n ?? 0) / 2) {
        statements.push(
          db
            .prepare("DELETE FROM lb_ratings WHERE username = ?1 AND source != 'rss' AND film NOT IN (SELECT value FROM json_each(?2))")
            .bind(u, JSON.stringify(rated.map((r) => r.film))),
        )
      }
      statements.push(db.prepare("UPDATE lb_members SET profile = 'ok', profile_at = ?2 WHERE username = ?1").bind(u, now))
    }
    if (m.watchlist) {
      const wanted = JSON.stringify(m.watchlist.map((f) => f.slug))
      statements.push(db.prepare('DELETE FROM lb_watchlist WHERE username = ?1 AND film NOT IN (SELECT value FROM json_each(?2))').bind(u, wanted))
      statements.push(
        db
          .prepare(
            `INSERT INTO lb_watchlist (username, film, source, updated_at)
             SELECT ?1, value, 'profile', ?2 FROM json_each(?3) WHERE true
             ON CONFLICT (username, film) DO NOTHING`,
          )
          .bind(u, now, wanted),
      )
    }
    if (m.favorites && m.favorites.length > 0) {
      statements.push(db.prepare('UPDATE lb_members SET favorites = ?2 WHERE username = ?1').bind(u, JSON.stringify(m.favorites)))
    }
    const seen = [...rated.map((r) => r.film), ...(m.favorites ?? [])]
    for (let i = 0; i < seen.length; i += 3000) statements.push(wakeStatement(db, seen.slice(i, i + 3000)))
    if (statements.length > 0) await db.batch(statements)
  }
  if (body.averages.length > 0) {
    // Seulement les films déjà connus : une collecte ne crée pas de film par sa moyenne.
    await db
      .prepare(
        `UPDATE lb_films SET
           avg = COALESCE((SELECT json_extract(value, '$.avg') FROM json_each(?1) WHERE json_extract(value, '$.slug') = lb_films.key), avg),
           countries = COALESCE((SELECT json(json_extract(value, '$.countries')) FROM json_each(?1) WHERE json_extract(value, '$.slug') = lb_films.key), countries),
           language = COALESCE((SELECT json_extract(value, '$.language') FROM json_each(?1) WHERE json_extract(value, '$.slug') = lb_films.key), language),
           title = COALESCE((SELECT json_extract(value, '$.title') FROM json_each(?1) WHERE json_extract(value, '$.slug') = lb_films.key), title),
           year = COALESCE((SELECT json_extract(value, '$.year') FROM json_each(?1) WHERE json_extract(value, '$.slug') = lb_films.key), year),
           avg_at = ?2
         WHERE key IN (SELECT json_extract(value, '$.slug') FROM json_each(?1))`,
      )
      .bind(JSON.stringify(body.averages), now)
      .run()
  }
  // Les films de l'export en attente de leur slug : une grille vient peut-être de donner leur code.
  await db.batch([
    db.prepare(
      `UPDATE lb_films SET avg_at = NULL WHERE key LIKE 'boxd:%'
       AND substr(key, 6) IN (SELECT boxd FROM lb_films WHERE boxd IS NOT NULL AND key NOT LIKE 'boxd:%')`,
    ),
  ])
  return { members: body.members.length, ratings, averages: body.averages.length }
}

// ------------------------------------------------------------------ cron

interface Budget {
  rss: number
  html: number
  short: number
}

/**
 * Un passage du cron. Dans l'ordre : ménage des membres sans groupe, relecture
 * des membres dont le tour est venu (flux, puis profil page par page), puis,
 * avec le budget restant, les liens courts de l'export et les moyennes.
 */
export async function runLetterboxd(env: LetterboxdEnv, now: number): Promise<void> {
  configure(env)
  const db = env.DB
  const budget: Budget = { ...BUDGET }
  try {
    await dailyCleanup(db, now)
    let paused = await htmlPaused(db, now)
    const due = await db
      .prepare('SELECT * FROM lb_members WHERE next_sync_at <= ?1 ORDER BY next_sync_at LIMIT 6')
      .bind(now)
      .all<MemberRow>()
    for (const member of due.results) {
      if (budget.rss <= 0 && budget.html <= 0) break
      const result = await advanceMember(db, member, budget, paused, now)
      if (result === 'blocked') {
        await pauseHtml(db, now)
        paused = true
      }
    }
    if (budget.rss > 0) await refreshFeeds(db, budget, now)
    if (budget.short > 0) await resolveShortLinks(db, budget, now)
    if (!paused && budget.html > 0) {
      if ((await refreshAverages(db, budget, now)) === 'blocked') await pauseHtml(db, now)
    }
  } catch (error) {
    console.error('letterboxd cron failed', error)
  }
}

/**
 * Entre deux relectures complètes (une par semaine), le flux seul, toutes les
 * 6 heures environ : c'est lui qui nourrit l'écran « Séances ». Une requête
 * par membre, qui répond toujours ; lecture par l'index de rss_at.
 */
async function refreshFeeds(db: D1Database, budget: Budget, now: number): Promise<void> {
  const due = await db
    .prepare(
      `SELECT username FROM lb_members WHERE rss_at < ?1 AND status = 'ok' AND crawl IS NULL
         AND EXISTS (SELECT 1 FROM lb_group_members g WHERE g.username = lb_members.username)
       ORDER BY rss_at LIMIT ?2`,
    )
    .bind(now - FEED_MAX_AGE_MS, budget.rss)
    .all<{ username: string }>()
  for (const { username } of due.results) {
    if (budget.rss <= 0) return
    budget.rss--
    const feed = await fetchFeed(username)
    if (feed.kind === 'error') {
      // Letterboxd indisponible : on ne réessaie qu'au prochain créneau (rss_at avance quand même).
      await db.prepare('UPDATE lb_members SET rss_at = ?2 WHERE username = ?1').bind(username, now - FEED_MAX_AGE_MS + HOUR_MS).run()
      continue
    }
    await storeFeed(db, username, feed, now)
  }
}

/**
 * La prochaine relecture complète : le lundi suivant à 3 h UTC (au moins 12 h
 * plus tard), la même pour tout le monde. Les membres d'un groupe sont ainsi
 * relus ensemble, la même nuit, plutôt que chacun à son propre jour.
 */
export function nextWeeklySlot(now: number): number {
  const from = new Date(now + 12 * HOUR_MS)
  const slot = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 3)
  const day = new Date(slot).getUTCDay() // 0 = dimanche, 1 = lundi
  let next = slot + ((8 - day) % 7) * DAY_MS
  if (next < from.getTime()) next += WEEK_MS
  return next
}

/** Avance la relecture d'un membre autant que le budget le permet. */
async function advanceMember(db: D1Database, member: MemberRow, budget: Budget, paused: boolean, now: number): Promise<'ok' | 'blocked'> {
  const u = member.username
  let crawl: Crawl = member.crawl ? (JSON.parse(member.crawl) as Crawl) : { started: now, phase: 'rss', page: 1, rated: 0, wanted: 0 }
  const save = (c: Crawl | null, extra: D1PreparedStatement[] = []) =>
    db.batch([
      db.prepare('UPDATE lb_members SET crawl = ?2, next_sync_at = ?3 WHERE username = ?1').bind(u, c ? JSON.stringify(c) : null, c ? now : nextWeeklySlot(now)),
      ...extra,
    ])

  if (crawl.phase === 'rss') {
    if (budget.rss <= 0) return 'ok'
    budget.rss--
    const feed = await fetchFeed(u)
    await storeFeed(db, u, feed, now)
    if (feed.kind === 'missing') {
      await save(null)
      return 'ok'
    }
    if (feed.kind === 'error') {
      // Letterboxd indisponible : on réessaiera dans une heure.
      await db.prepare('UPDATE lb_members SET next_sync_at = ?2 WHERE username = ?1').bind(u, now + HOUR_MS).run()
      return 'ok'
    }
    crawl = { ...crawl, phase: 'profile' }
    await save(crawl)
  }

  // Pages HTML : sautées tant que Letterboxd les refuse. Le flux suffit alors jusqu'à la semaine suivante.
  if (paused) {
    await save(null)
    return 'ok'
  }

  while (budget.html > 0) {
    budget.html--
    const url =
      crawl.phase === 'profile' ? `${SITE}/${u}/`
      : crawl.phase === 'films' ? `${SITE}/${u}/films/page/${crawl.page}/`
      : `${SITE}/${u}/watchlist/page/${crawl.page}/`
    const page = await fetchHtml(url)
    if (page.kind === 'blocked') {
      // Un profil déjà lu (collecte depuis le navigateur) le reste : seule la date dit son âge.
      await save(null, [db.prepare("UPDATE lb_members SET profile = CASE WHEN profile = 'ok' THEN 'ok' ELSE 'blocked' END WHERE username = ?1").bind(u)])
      return 'blocked'
    }
    if (page.kind === 'error') {
      // Réessayer ce même pas au prochain passage.
      await save(crawl)
      return 'ok'
    }
    const html = page.kind === 'ok' ? page.html : ''

    if (crawl.phase === 'profile') {
      const favorites = parseFavorites(html)
      const extra: D1PreparedStatement[] = []
      if (favorites && favorites.length > 0) {
        extra.push(db.prepare('UPDATE lb_members SET favorites = ?2 WHERE username = ?1').bind(u, JSON.stringify(favorites)))
        extra.push(wakeStatement(db, favorites))
      }
      crawl = { ...crawl, phase: 'films', page: 1 }
      await save(crawl, extra)
      continue
    }

    const grid = parseGrid(html, crawl.page)
    const extra: D1PreparedStatement[] = []
    if (grid.items.length > 0) {
      extra.push(filmStatement(db, gridFilms(grid.items)))
      if (crawl.phase === 'films') {
        const rated = grid.items.filter((i) => i.rating !== null).map((i) => ({ film: i.slug, rating: i.rating as number, at: now }))
        if (rated.length > 0) extra.push(ratingStatement(db, u, rated, 'profile'), wakeStatement(db, rated.map((r) => r.film)))
        crawl = { ...crawl, rated: crawl.rated + rated.length }
      } else {
        extra.push(watchlistStatement(db, u, grid.items.map((i) => i.slug), 'profile', now))
        crawl = { ...crawl, wanted: crawl.wanted + grid.items.length }
      }
    }
    const more = grid.items.length > 0 && grid.hasNext && crawl.page < MAX_PAGES
    if (more) {
      crawl = { ...crawl, page: crawl.page + 1 }
      await save(crawl, extra)
      continue
    }
    if (crawl.phase === 'films') {
      // Lecture complète : ce qui n'a pas été revu n'est plus noté. Par prudence,
      // seulement si la lecture a trouvé au moins la moitié des notes déjà connues.
      const before = await db.prepare('SELECT COUNT(*) AS n FROM lb_ratings WHERE username = ?1').bind(u).first<{ n: number }>()
      if (crawl.rated > 0 && crawl.rated >= (before?.n ?? 0) / 2) {
        extra.push(db.prepare('DELETE FROM lb_ratings WHERE username = ?1 AND updated_at < ?2 AND source != ?3').bind(u, crawl.started, 'rss'))
      }
      if (crawl.rated > 0 || page.kind === 'ok') {
        extra.push(db.prepare("UPDATE lb_members SET profile = 'ok', profile_at = ?2 WHERE username = ?1").bind(u, now))
      }
      crawl = { ...crawl, phase: 'watchlist', page: 1 }
      await save(crawl, extra)
      continue
    }
    // Fin de la liste d'envies : elle remplace la précédente, si elle a bien été lue
    // (une page 404 ne vide pas la liste importée).
    if (crawl.wanted > 0 || page.kind === 'ok') {
      extra.push(db.prepare('DELETE FROM lb_watchlist WHERE username = ?1 AND updated_at < ?2').bind(u, crawl.started))
    }
    await save(null, extra)
    return 'ok'
  }
  return 'ok'
}

/**
 * Le ménage parcourt des tables entières : une fois par jour seulement, pas à
 * chaque passage (D1 gratuit compte chaque ligne lue).
 */
async function dailyCleanup(db: D1Database, now: number): Promise<void> {
  const last = await db.prepare("SELECT value FROM lb_meta WHERE key = 'cleanup_at'").first<{ value: string }>()
  if (last && now - Number(last.value) < DAY_MS) return
  await db.batch([
    db.prepare("INSERT INTO lb_meta (key, value) VALUES ('cleanup_at', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(String(now)),
    db.prepare('DELETE FROM lb_ratings WHERE username NOT IN (SELECT username FROM lb_group_members)'),
    db.prepare('DELETE FROM lb_watchlist WHERE username NOT IN (SELECT username FROM lb_group_members)'),
    db.prepare('DELETE FROM lb_diary WHERE username NOT IN (SELECT username FROM lb_group_members) OR at < ?1').bind(now - DIARY_KEEP_MS),
    db.prepare('DELETE FROM lb_members WHERE username NOT IN (SELECT username FROM lb_group_members)'),
    db.prepare(
      `DELETE FROM lb_films WHERE NOT EXISTS (SELECT 1 FROM lb_ratings r WHERE r.film = lb_films.key)
         AND NOT EXISTS (SELECT 1 FROM lb_watchlist w WHERE w.film = lb_films.key)
         AND NOT EXISTS (SELECT 1 FROM lb_diary d WHERE d.film = lb_films.key)
         AND NOT EXISTS (SELECT 1 FROM lb_members m, json_each(m.favorites) j WHERE j.value = lb_films.key)`,
    ),
    // Les films qu'une seule personne veut voir ne sont plus relus ; ceux qui
    // ont été vus depuis, ou voulus par une deuxième personne, reviennent.
    db.prepare(`UPDATE lb_films SET avg_at = 0 WHERE avg_at > 0 AND key NOT LIKE 'boxd:%' AND NOT ${READABLE}`),
    db.prepare(`UPDATE lb_films SET avg_at = NULL WHERE avg_at = 0 AND key NOT LIKE 'boxd:%' AND ${READABLE}`),
  ])
}

/** Les films de l'export (`boxd:<code>`) retrouvent leur slug, et fusionnent avec le film déjà connu. */
async function resolveShortLinks(db: D1Database, budget: Budget, now: number): Promise<void> {
  const pending = await db
    .prepare(
      `SELECT key FROM lb_films WHERE key >= 'boxd:' AND key < 'boxd;' AND (avg_at IS NULL OR avg_at < ?1)
       LIMIT ?2`,
    )
    .bind(now - DAY_MS, budget.short)
    .all<{ key: string }>()
  for (const { key } of pending.results) {
    const code = key.slice('boxd:'.length)
    // Une grille lue depuis a pu donner ce code : fusion sans requête.
    const seen = await db.prepare("SELECT key FROM lb_films WHERE boxd = ?1 AND key NOT LIKE 'boxd:%'").bind(code).first<{ key: string }>()
    if (seen) {
      await mergeFilm(db, key, seen.key)
      continue
    }
    if (budget.short <= 0) return
    budget.short--
    const slug = await resolveShortLink(code)
    if (slug === 'error' || slug === null) {
      // Réessayer demain (avg_at sert ici de date de tentative).
      await db.prepare('UPDATE lb_films SET avg_at = ?2 WHERE key = ?1').bind(key, now).run()
      continue
    }
    await mergeFilm(db, key, slug)
  }
}

/** Remplace partout la clé `from` par `to`. Si une personne a noté les deux, la note la plus récente reste. */
async function mergeFilm(db: D1Database, from: string, to: string): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO lb_films (key, title, year, norm, tmdb, avg, avg_at)
         SELECT ?2, title, year, norm, tmdb, NULL, NULL FROM lb_films WHERE key = ?1`,
      )
      .bind(from, to),
    db
      .prepare(
        `DELETE FROM lb_ratings WHERE film = ?2 AND EXISTS (
           SELECT 1 FROM lb_ratings r WHERE r.film = ?1 AND r.username = lb_ratings.username AND r.updated_at > lb_ratings.updated_at)`,
      )
      .bind(from, to),
    db.prepare('UPDATE OR IGNORE lb_ratings SET film = ?2 WHERE film = ?1').bind(from, to),
    db.prepare('DELETE FROM lb_ratings WHERE film = ?1').bind(from),
    db.prepare('UPDATE OR IGNORE lb_watchlist SET film = ?2 WHERE film = ?1').bind(from, to),
    db.prepare('DELETE FROM lb_watchlist WHERE film = ?1').bind(from),
    db.prepare('UPDATE lb_diary SET film = ?2 WHERE film = ?1').bind(from, to),
    db.prepare('UPDATE lb_members SET favorites = replace(favorites, ?1, ?2) WHERE favorites LIKE ?3').bind(JSON.stringify(from), JSON.stringify(to), `%${from}%`),
    db.prepare('UPDATE lb_films SET boxd = COALESCE(boxd, (SELECT boxd FROM lb_films WHERE key = ?1)) WHERE key = ?2').bind(from, to),
    db.prepare('DELETE FROM lb_films WHERE key = ?1').bind(from),
  ])
}

/** La moyenne et les pays des films vus (ou voulus par deux personnes), d'abord ceux qui n'ont jamais été lus. */
async function refreshAverages(db: D1Database, budget: Budget, now: number): Promise<'ok' | 'blocked'> {
  // D'abord les films jamais lus, puis les plus anciens : des lectures par
  // l'index de avg_at, qui ne lisent que les lignes retenues. Les films nouveaux
  // qu'une seule personne veut voir sont d'abord écartés (avg_at = 0), par
  // paquets, pour ne pas les relire à chaque passage. Les films que plus
  // personne ne regarde sont effacés par le ménage du jour.
  const [, missing] = await db.batch<{ key: string }>([
    db
      .prepare(
        `UPDATE lb_films SET avg_at = 0 WHERE key IN (
           SELECT key FROM lb_films WHERE avg_at IS NULL AND key NOT LIKE 'boxd:%' LIMIT ?1)
         AND NOT ${READABLE}`,
      )
      .bind(CLASSIFY_BATCH),
    db.prepare("SELECT key FROM lb_films WHERE avg_at IS NULL AND key NOT LIKE 'boxd:%' LIMIT ?1").bind(budget.html),
  ])
  const keys = missing.results.map((r) => r.key)
  if (keys.length < budget.html) {
    // Puis les films lus avant que le pays le soit (index partiel lb_films_no_country).
    const noCountry = await db
      .prepare("SELECT key FROM lb_films INDEXED BY lb_films_no_country WHERE countries IS NULL AND avg_at > 0 AND key NOT LIKE 'boxd:%' LIMIT ?1")
      .bind(budget.html)
      .all<{ key: string }>()
    for (const r of noCountry.results) if (keys.length < budget.html && !keys.includes(r.key)) keys.push(r.key)
  }
  if (keys.length < budget.html) {
    const stale = await db
      .prepare("SELECT key FROM lb_films WHERE avg_at > 0 AND avg_at < ?1 AND key NOT LIKE 'boxd:%' ORDER BY avg_at LIMIT ?2")
      .bind(now - AVG_MAX_AGE_MS, budget.html - keys.length)
      .all<{ key: string }>()
    keys.push(...stale.results.map((r) => r.key))
  }
  for (const key of keys) {
    if (budget.html <= 0) break
    budget.html--
    const page = await fetchHtml(`${SITE}/film/${key}/`)
    if (page.kind === 'blocked') return 'blocked'
    if (page.kind === 'error') continue
    const film = page.kind === 'ok' ? parseFilmPage(page.html) : { title: null, year: null, avg: null, countries: [], language: null }
    await db
      .prepare(
        `UPDATE lb_films SET avg = COALESCE(?2, avg), avg_at = ?3,
           title = CASE WHEN ?4 IS NOT NULL THEN ?4 ELSE title END,
           year = COALESCE(?5, year),
           norm = CASE WHEN ?4 IS NOT NULL THEN ?6 ELSE norm END,
           countries = ?7, language = ?8
         WHERE key = ?1`,
      )
      .bind(key, film.avg, now, film.title, film.year, film.title ? normTitle(film.title, film.year) : null, JSON.stringify(film.countries), film.language)
      .run()
  }
  return 'ok'
}
