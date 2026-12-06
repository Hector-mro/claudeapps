// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { countsFor, parseReminderBody, planLexique, reminderPayload, type LexiqueSubscriber } from './lexique'

const PARIS = 'Europe/Paris'

/** `hour:minute` à Paris (UTC+1 en décembre), le `day` décembre 2026. */
function paris(hour: number, minute = 0, day = 6): number {
  return Date.UTC(2026, 11, day, hour - 1, minute)
}

function subscriber(overrides: Partial<LexiqueSubscriber> = {}): LexiqueSubscriber {
  return {
    endpoint: 'https://web.push.apple.com/abc',
    p256dh: 'key',
    auth: 'auth',
    timeZone: PARIS,
    hour: 20,
    days: [
      { date: '2026-12-06', due: 12, fresh: 5 },
      { date: '2026-12-07', due: 3, fresh: 20 },
    ],
    lastSentDate: null,
    ...overrides,
  }
}

describe('planLexique', () => {
  it("envoie à l'heure choisie, dans le fuseau du téléphone", () => {
    expect(planLexique([subscriber()], paris(19, 55)).messages).toHaveLength(0)
    const plan = planLexique([subscriber()], paris(20, 0))
    expect(plan.messages.map((m) => m.payload.body)).toEqual(['12 cartes à revoir et 5 nouvelles.'])
    expect(plan.messages[0].payload.badge).toBe(12)
    expect(plan.handled).toEqual([{ endpoint: 'https://web.push.apple.com/abc', date: '2026-12-06' }])
  })

  it('une seule fois par jour', () => {
    expect(planLexique([subscriber({ lastSentDate: '2026-12-06' })], paris(20, 5)).handled).toHaveLength(0)
  })

  it('rattrape un passage du cron manqué, pas au-delà de trois heures', () => {
    expect(planLexique([subscriber()], paris(22, 30)).messages).toHaveLength(1)
    expect(planLexique([subscriber()], paris(23, 5)).messages).toHaveLength(0)
  })

  it("ne dit rien quand il n'y a rien à réviser, mais compte le jour comme traité", () => {
    const plan = planLexique([subscriber({ days: [{ date: '2026-12-06', due: 0, fresh: 0 }] })], paris(20))
    expect(plan.messages).toHaveLength(0)
    expect(plan.handled).toHaveLength(1)
  })

  it('reprend le dernier jour connu quand le calendrier est ancien', () => {
    const plan = planLexique([subscriber()], paris(20, 0, 9))
    expect(plan.messages[0].payload.body).toBe('3 cartes à revoir et 20 nouvelles.')
  })
})

describe('reminderPayload', () => {
  it('accorde les nombres', () => {
    expect(reminderPayload({ date: '', due: 1, fresh: 0 })?.body).toBe('1 carte à revoir.')
    expect(reminderPayload({ date: '', due: 0, fresh: 1 })?.body).toBe('1 nouvelle carte vous attend.')
    expect(reminderPayload({ date: '', due: 0, fresh: 4 })?.body).toBe('4 nouvelles cartes vous attendent.')
    expect(reminderPayload({ date: '', due: 0, fresh: 0 })).toBeNull()
  })
})

describe('countsFor', () => {
  it("prend le jour même, sinon le plus récent d'avant, jamais un jour à venir", () => {
    const days = [
      { date: '2026-12-05', due: 1, fresh: 0 },
      { date: '2026-12-07', due: 9, fresh: 0 },
    ]
    expect(countsFor(days, '2026-12-06')?.due).toBe(1)
    expect(countsFor(days, '2026-12-04')).toBeNull()
  })
})

describe('parseReminderBody', () => {
  const valid = {
    endpoint: 'https://web.push.apple.com/QGx',
    keys: { p256dh: 'p', auth: 'a' },
    timeZone: PARIS,
    hour: 20,
    days: [{ date: '2026-12-06', due: 2, fresh: 0 }],
  }

  it('accepte un abonnement valide', () => {
    expect(parseReminderBody({ ...valid, welcome: true })).toEqual({ ...valid, welcome: true })
  })

  it("refuse une adresse qui n'est pas celle d'un service push", () => {
    expect(parseReminderBody({ ...valid, endpoint: 'https://example.com/x' })).toBeNull()
    expect(parseReminderBody({ ...valid, endpoint: 'http://web.push.apple.com/x' })).toBeNull()
    expect(parseReminderBody({ ...valid, endpoint: 'https://web.push.apple.com.evil.test/x' })).toBeNull()
    expect(parseReminderBody({ ...valid, endpoint: 'https://fcm.googleapis.com/fcm/send/x' })).not.toBeNull()
  })

  it('refuse une heure, un fuseau ou un calendrier invalides', () => {
    expect(parseReminderBody({ ...valid, hour: 24 })).toBeNull()
    expect(parseReminderBody({ ...valid, hour: 7.5 })).toBeNull()
    expect(parseReminderBody({ ...valid, timeZone: 'Mars/Olympus' })).toBeNull()
    expect(parseReminderBody({ ...valid, days: [{ date: 'demain', due: 1, fresh: 0 }] })).toBeNull()
    expect(parseReminderBody({ ...valid, days: [{ date: '2026-12-06', due: -1, fresh: 0 }] })).toBeNull()
    expect(parseReminderBody({ ...valid, days: Array(40).fill(valid.days[0]) })).toBeNull()
  })
})
