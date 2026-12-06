// Rappel quotidien de Lexique (../lexique/), une autre application du même
// site. Elle n'a ni compte ni données sur ce serveur : quand on active le
// rappel, le téléphone envoie son abonnement push, l'heure choisie et un
// calendrier de nombres (cartes à revoir, nouvelles cartes, jour par jour),
// qu'il renvoie à chaque changement. Le cron (index.ts) envoie la notification
// à l'heure dite, seulement s'il y a quelque chose à réviser.
//
// Pas de code d'accès : l'adresse d'abonnement, que seul le téléphone connaît,
// identifie la ligne. Pour que ces routes ouvertes ne fassent pas du Worker un
// relais vers n'importe quelle adresse, seuls les services push connus sont
// acceptés, et le nombre de lignes est plafonné.
import { localDateKey } from '../src/notify'
import { vapidKeys, type NotificationPayload, type NotifyEnv } from './notifications'
import { sendPush, type PushTarget } from './webpush'

export interface LexiqueDay {
  date: string
  due: number
  fresh: number
}

export interface LexiqueReminderBody {
  endpoint: string
  keys: { p256dh: string; auth: string }
  timeZone: string
  hour: number
  days: LexiqueDay[]
  welcome: boolean
}

export interface LexiqueSubscriber extends PushTarget {
  timeZone: string
  hour: number
  days: LexiqueDay[]
  lastSentDate: string | null
}

export interface LexiquePlan {
  messages: { subscriber: LexiqueSubscriber; payload: NotificationPayload }[]
  /** Téléphones dont le rappel du jour est traité : envoyé, ou rien à réviser. */
  handled: { endpoint: string; date: string }[]
}

/** Un cron manqué ne fait pas sauter le rappel : il part au premier passage dans ces trois heures. */
const WINDOW_HOURS = 3
const TTL_SECONDS = 3 * 3600
const MAX_DAYS = 31
export const MAX_REMINDERS = 200

const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/]

export function isPushServiceEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(url.hostname))
}

function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100_000
}

function isDay(value: unknown): value is LexiqueDay {
  if (typeof value !== 'object' || value === null) return false
  const { date, due, fresh } = value as Record<string, unknown>
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && isCount(due) && isCount(fresh)
}

function isKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
}

export function parseReminderBody(value: unknown): LexiqueReminderBody | null {
  if (typeof value !== 'object' || value === null) return null
  const { endpoint, keys, timeZone, hour, days, welcome } = value as Record<string, unknown>
  if (!isPushServiceEndpoint(endpoint) || !isTimeZone(timeZone)) return null
  if (typeof keys !== 'object' || keys === null) return null
  const { p256dh, auth } = keys as Record<string, unknown>
  if (!isKey(p256dh) || !isKey(auth)) return null
  if (!Number.isInteger(hour) || (hour as number) < 0 || (hour as number) > 23) return null
  if (!Array.isArray(days) || days.length > MAX_DAYS || !days.every(isDay)) return null
  return { endpoint, keys: { p256dh, auth }, timeZone, hour: hour as number, days: days.map(({ date, due, fresh }) => ({ date, due, fresh })), welcome: welcome === true }
}

function localHour(nowMs: number, timeZone: string): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(nowMs))
}

/**
 * Les nombres du jour. Si le téléphone n'a pas renvoyé son calendrier depuis
 * longtemps, le dernier jour connu en donne une borne basse : les cartes à
 * revoir ne font que s'accumuler tant qu'on ne révise pas.
 */
export function countsFor(days: LexiqueDay[], today: string): LexiqueDay | null {
  let best: LexiqueDay | null = null
  for (const day of days) {
    if (day.date === today) return day
    if (day.date < today && (!best || day.date > best.date)) best = day
  }
  return best
}

export function reminderPayload({ due, fresh }: LexiqueDay): NotificationPayload | null {
  if (due + fresh === 0) return null
  const cards = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`
  let body: string
  if (due && fresh) body = `${cards(due, 'carte à revoir', 'cartes à revoir')} et ${cards(fresh, 'nouvelle', 'nouvelles')}.`
  else if (due) body = `${cards(due, 'carte à revoir', 'cartes à revoir')}.`
  else body = `${cards(fresh, 'nouvelle carte vous attend', 'nouvelles cartes vous attendent')}.`
  return { title: 'Lexique', body, tag: 'lexique-rappel', badge: due }
}

export function planLexique(subscribers: LexiqueSubscriber[], nowMs: number): LexiquePlan {
  const plan: LexiquePlan = { messages: [], handled: [] }
  for (const subscriber of subscribers) {
    const hour = localHour(nowMs, subscriber.timeZone)
    if (hour < subscriber.hour || hour >= subscriber.hour + WINDOW_HOURS) continue
    const today = localDateKey(nowMs, subscriber.timeZone)
    if (subscriber.lastSentDate === today) continue
    plan.handled.push({ endpoint: subscriber.endpoint, date: today })
    const counts = countsFor(subscriber.days, today)
    const payload = counts && reminderPayload(counts)
    if (payload) plan.messages.push({ subscriber, payload })
  }
  return plan
}

interface ReminderRow {
  endpoint: string
  p256dh: string
  auth: string
  time_zone: string
  hour: number
  days: string
  last_sent_date: string | null
}

function toSubscriber(row: ReminderRow): LexiqueSubscriber[] {
  let days: unknown
  try {
    days = JSON.parse(row.days)
  } catch {
    return []
  }
  if (!Array.isArray(days)) return []
  return [{
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    timeZone: row.time_zone,
    hour: row.hour,
    days: days.filter(isDay),
    lastSentDate: row.last_sent_date,
  }]
}

/** Un passage du cron. */
export async function runLexique(env: NotifyEnv, nowMs: number): Promise<void> {
  const vapid = vapidKeys(env)
  if (!vapid) return
  const { results } = await env.DB.prepare(
    'SELECT endpoint, p256dh, auth, time_zone, hour, days, last_sent_date FROM lexique_reminders',
  ).all<ReminderRow>()
  const plan = planLexique(results.flatMap(toSubscriber), nowMs)
  if (plan.handled.length === 0) return
  const sent = await Promise.all(plan.messages.map((m) => sendPush(m.subscriber, m.payload, vapid, TTL_SECONDS)))
  const gone = plan.messages.filter((_, i) => sent[i] === 'gone').map((m) => m.subscriber.endpoint)
  // Noté même si l'envoi a échoué : mieux vaut un rappel manqué qu'un rappel toutes les 5 minutes.
  const writes = [
    env.DB.prepare(
      `UPDATE lexique_reminders SET last_sent_date = s.date
       FROM (SELECT json_extract(value, '$.endpoint') AS endpoint, json_extract(value, '$.date') AS date
             FROM json_each(?1)) AS s
       WHERE lexique_reminders.endpoint = s.endpoint`,
    ).bind(JSON.stringify(plan.handled)),
  ]
  if (gone.length > 0) {
    writes.push(
      env.DB.prepare('DELETE FROM lexique_reminders WHERE endpoint IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(gone)),
    )
  }
  await env.DB.batch(writes)
}

/** `full` : le plafond de lignes est atteint et ce téléphone n'en a pas déjà une. */
export async function saveReminder(env: NotifyEnv, body: LexiqueReminderBody, nowMs: number): Promise<'ok' | 'full'> {
  const row = await env.DB.prepare(
    'SELECT (SELECT COUNT(*) FROM lexique_reminders) AS n, EXISTS (SELECT 1 FROM lexique_reminders WHERE endpoint = ?1) AS known',
  )
    .bind(body.endpoint)
    .first<{ n: number; known: number }>()
  if (row && !row.known && row.n >= MAX_REMINDERS) return 'full'
  await env.DB.prepare(
    `INSERT INTO lexique_reminders (endpoint, p256dh, auth, time_zone, hour, days, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (endpoint) DO UPDATE SET
       p256dh = excluded.p256dh, auth = excluded.auth, time_zone = excluded.time_zone,
       hour = excluded.hour, days = excluded.days, updated_at = excluded.updated_at`,
  )
    .bind(body.endpoint, body.keys.p256dh, body.keys.auth, body.timeZone, body.hour, JSON.stringify(body.days), nowMs)
    .run()
  if (body.welcome) {
    const vapid = vapidKeys(env)
    const payload: NotificationPayload = {
      title: 'Lexique',
      body: `Rappel activé : chaque jour à ${body.hour} h, s'il y a des cartes à réviser.`,
      tag: 'lexique-bienvenue',
    }
    if (vapid) await sendPush({ endpoint: body.endpoint, ...body.keys }, payload, vapid, 300)
  }
  return 'ok'
}

export async function deleteReminder(env: NotifyEnv, endpoint: string): Promise<void> {
  await env.DB.prepare('DELETE FROM lexique_reminders WHERE endpoint = ?1').bind(endpoint).run()
}
