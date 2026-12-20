// P4-21 edge cases: IST day boundaries, quiet-hour edges, stable ids, recipients, certification, balances.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())
const mod = await import('./collectionAlerts')

const QUIET = { enabled: true, start: '21:00', end: '09:00', appliesTo: 'automated' as const }
const ist = (date: string, hhmmss: string) => Date.parse(`${date}T${hhmmss}+05:30`)
const row = (over: Record<string, unknown> = {}) => ({ booking: 'V-7', customer: 'Asha', milestone: 'Slab', due: '2026-12-10', amount: 500000, paid: 100000, status: 'Due', execEmail: 'exe@x.com', bookingId: 'B-D1', customerId: 'c1', projectId: 'palm', rowKey: 'slab', needsCertification: false, ...over })
const paths = (prefix: string) => [...fake.current!.docs.keys()].filter(path => path.startsWith(prefix)).sort()
const notes = () => paths('notifications/').map(path => fake.current!.docs.get(path) as Record<string, unknown>)
const outbox = () => paths('mail_outbox/').map(path => fake.current!.docs.get(path) as Record<string, unknown>)
const runAt = (ms: number) => mod.runCollectionAlerts(fake.current!.db as never, new Date(ms))
const settings = (doc: Record<string, unknown>) => fake.current!.docs.set('shared_documents/crm_settings', { doc })
const access = (users: Record<string, unknown>[], extra: Record<string, unknown> = {}) => fake.current!.docs.set('shared_documents/access', { doc: { users, ...extra } })

beforeEach(() => {
  fake.current = createFake()
  fake.current.docs.set('crm_payments/P1', row())
})

describe('quietSendAfter edges', () => {
  it('21:00 IST exactly is inside the window and waits until 09:00 the next day', () => {
    expect(mod.quietSendAfter(ist('2026-12-20', '21:00:00'), QUIET)).toBe(ist('2026-12-21', '09:00:00'))
  })
  it('20:59 IST is outside', () => {
    expect(mod.quietSendAfter(ist('2026-12-20', '20:59:59'), QUIET)).toBe(0)
  })
  it('09:00 IST exactly is outside; 08:59 waits one minute', () => {
    expect(mod.quietSendAfter(ist('2026-12-21', '09:00:00'), QUIET)).toBe(0)
    expect(mod.quietSendAfter(ist('2026-12-21', '08:59:00'), QUIET)).toBe(ist('2026-12-21', '09:00:00'))
  })
  it('seconds inside the last quiet minute still land on 09:00:00, never earlier', () => {
    expect(mod.quietSendAfter(ist('2026-12-21', '08:59:59'), QUIET)).toBe(ist('2026-12-21', '09:00:00'))
    expect(mod.quietSendAfter(ist('2026-12-20', '21:00:30'), QUIET)).toBe(ist('2026-12-21', '09:00:00'))
  })
  it('midnight IST waits until 09:00 the same day', () => {
    expect(mod.quietSendAfter(ist('2026-12-21', '00:00:00'), QUIET)).toBe(ist('2026-12-21', '09:00:00'))
  })
  it('start equal to end means no quiet window at all', () => {
    for (const time of ['00:00:00', '09:00:00', '21:00:00', '23:59:00']) expect(mod.quietSendAfter(ist('2026-12-20', time), { ...QUIET, start: '09:00', end: '09:00' })).toBe(0)
  })
  it('a same-day window (10:00-18:00) holds only daytime', () => {
    const day = { ...QUIET, start: '10:00', end: '18:00' }
    expect(mod.quietSendAfter(ist('2026-12-20', '09:59:00'), day)).toBe(0)
    expect(mod.quietSendAfter(ist('2026-12-20', '10:00:00'), day)).toBe(ist('2026-12-20', '18:00:00'))
    expect(mod.quietSendAfter(ist('2026-12-20', '17:59:00'), day)).toBe(ist('2026-12-20', '18:00:00'))
    expect(mod.quietSendAfter(ist('2026-12-20', '18:00:00'), day)).toBe(0)
    expect(mod.quietSendAfter(ist('2026-12-20', '22:00:00'), day)).toBe(0)
  })
  it('a malformed time never produces a NaN or past sendAfter', () => {
    const out = mod.quietSendAfter(ist('2026-12-20', '22:00:00'), { ...QUIET, start: '9pm', end: 'x' })
    expect(Number.isFinite(out)).toBe(true)
  })
})

describe('runCollectionAlerts: quiet hours from settings', () => {
  it('a malformed admin window falls back to the 21:00-09:00 default', async () => {
    settings({ whatsapp: { quietHours: { enabled: true, start: '25:00', end: '9' } } })
    await runAt(ist('2026-12-20', '22:00:00'))
    expect(outbox()[0].sendAfter).toBe(ist('2026-12-21', '09:00:00'))
  })
  it('an admin window with start equal to end sends at once', async () => {
    settings({ whatsapp: { quietHours: { enabled: true, start: '22:00', end: '22:00' } } })
    await runAt(ist('2026-12-20', '23:00:00'))
    expect(outbox()[0].sendAfter).toBe(0)
  })
  it('the in-app note is never delayed by quiet hours', async () => {
    await runAt(ist('2026-12-20', '21:00:00'))
    expect(notes()).toHaveLength(1)
    expect(notes()[0].at).toBe(new Date(ist('2026-12-20', '21:00:00')).toISOString())
  })
})

describe('runCollectionAlerts: once per row per IST day', () => {
  it('a row due today (IST) is not overdue at 23:59:59 IST, and is at 00:00 IST next day', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ due: '2026-12-20' }))
    expect(await runAt(ist('2026-12-20', '23:59:59'))).toBe(0)
    expect(await runAt(ist('2026-12-21', '00:00:00'))).toBe(1)
    expect(String(outbox()[0].body)).toContain('(1 day overdue)')
  })

  it('UTC midnight is not the day boundary: 00:30 and 23:30 IST on the same IST day alert once', async () => {
    expect(await runAt(ist('2026-12-20', '00:30:00'))).toBe(1)
    expect(await runAt(ist('2026-12-20', '23:30:00'))).toBe(0)
    expect(notes()).toHaveLength(1)
  })

  it('05:29 IST and 05:31 IST (either side of UTC midnight) are the same IST day', async () => {
    expect(await runAt(ist('2026-12-20', '05:29:00'))).toBe(1)
    expect(await runAt(ist('2026-12-20', '05:31:00'))).toBe(0)
  })

  it('23:59 and 00:01 IST are different days, so a second alert goes out', async () => {
    expect(await runAt(ist('2026-12-20', '23:59:00'))).toBe(1)
    expect(await runAt(ist('2026-12-21', '00:01:00'))).toBe(1)
    expect(notes()).toHaveLength(2)
    expect(outbox()).toHaveLength(2)
  })

  it('notification and email ids are stable and keyed by row, day and recipient', async () => {
    await runAt(ist('2026-12-20', '10:00:00'))
    const first = { notes: paths('notifications/'), mails: paths('mail_outbox/') }
    fake.current!.docs.clear()
    fake.current!.docs.set('crm_payments/P1', row())
    await runAt(ist('2026-12-20', '18:00:00'))
    expect(paths('notifications/')).toEqual(first.notes)
    expect(paths('mail_outbox/')).toEqual(first.mails)
    expect(first.notes[0]).toMatch(/^notifications\/coll-overdue-P1-2026-12-20-[0-9a-f]{12}$/)
    expect(first.mails[0]).toMatch(/^mail_outbox\/[0-9a-f]{40}$/)
    expect(outbox()[0].dedupeKey).toBe('coll-overdue-P1-2026-12-20:exe@x.com')
  })

  it('a re-run does not overwrite a note the user already read', async () => {
    await runAt(ist('2026-12-20', '10:00:00'))
    const path = paths('notifications/')[0]
    fake.current!.docs.set(path, { ...fake.current!.docs.get(path), read: true })
    await runAt(ist('2026-12-20', '11:00:00'))
    expect(fake.current!.docs.get(path)).toMatchObject({ read: true })
  })
})

describe('runCollectionAlerts: which rows', () => {
  it('due exactly today is skipped; due yesterday alerts', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ due: '2026-12-20' }))
    fake.current!.docs.set('crm_payments/P2', row({ due: '2026-12-19' }))
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(1)
    expect(notes()[0].paymentId).toBe('P2')
  })

  it('balance boundary: paid == amount skips, paid == amount - 1 alerts; overpaid skips', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ amount: 1000, paid: 1000 }))
    fake.current!.docs.set('crm_payments/P2', row({ amount: 1000, paid: 999 }))
    fake.current!.docs.set('crm_payments/P3', row({ amount: 1000, paid: 1500 }))
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(1)
    expect(notes()[0].paymentId).toBe('P2')
  })

  it('non-numeric amounts count as 0 and never alert', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ amount: 'lots', paid: null }))
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(0)
  })

  it('a row that needs a certification is skipped until the cert exists, then alerts', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ needsCertification: true }))
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(0)
    fake.current!.docs.set('milestone_certs/palm_slab', { at: 1 })
    expect(await runAt(ist('2026-12-20', '11:00:00'))).toBe(1)
  })

  it('a cert for another project or row key does not count', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ needsCertification: true }))
    fake.current!.docs.set('milestone_certs/other_slab', { at: 1 })
    fake.current!.docs.set('milestone_certs/palm_plinth', { at: 1 })
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(0)
  })
})

describe('runCollectionAlerts: recipients', () => {
  it('an unknown role in the recipients adds nobody; the owner is still told', async () => {
    settings({ bookings: { overdueRecipients: ['no-such-role'] } })
    access([{ email: 'acc@x.com', roleId: 'accounts', status: 'Active' }])
    await runAt(ist('2026-12-20', '10:00:00'))
    expect(notes().map(n => n.toEmail)).toEqual(['exe@x.com'])
  })

  it('a role whose holders are inactive or removed adds nobody', async () => {
    settings({ bookings: { overdueRecipients: ['accounts'] } })
    access([{ email: 'gone@x.com', roleId: 'accounts', status: 'Inactive' }, { email: 'old@x.com', roleId: 'accounts', status: 'Active' }], { removed: ['old@x.com'] })
    await runAt(ist('2026-12-20', '10:00:00'))
    expect(notes().map(n => n.toEmail)).toEqual(['exe@x.com'])
  })

  // BUG collectionAlerts.ts:34 (resolveRecipients): any entry containing '@' is taken as an address, so 'boss@' or '@x.com'
  // becomes a notification and a queued email that can never be delivered. Fix: `if (value.includes('@')) { if (isValidEmail(value)) out.add(value) }`
  // using isValidEmail from './lib'.
  it('an invalid email in the recipients is ignored', async () => {
    settings({ bookings: { overdueRecipients: ['boss@', '@x.com', 'a b@x.com'] } })
    await runAt(ist('2026-12-20', '10:00:00'))
    expect(outbox().map(m => m.to)).toEqual(['exe@x.com'])
  })

  it('a deal with no owner still reaches the admin recipients', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ execEmail: '' }))
    settings({ bookings: { overdueRecipients: ['boss@x.com'] } })
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(1)
    expect(notes()[0].toEmail).toBe('boss@x.com')
  })

  it('a non-string owner is treated as no owner', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ execEmail: 42 }))
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(0)
  })

  it('an inactive owner is not told; nobody left means no alert', async () => {
    access([{ email: 'exe@x.com', roleId: 'executive', status: 'Inactive' }])
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(0)
  })

  it('owner and recipient that differ only by case get one note and one email', async () => {
    fake.current!.docs.set('crm_payments/P1', row({ execEmail: ' Boss@X.com ' }))
    settings({ bookings: { overdueRecipients: ['BOSS@x.com'] } })
    expect(await runAt(ist('2026-12-20', '10:00:00'))).toBe(1)
    expect(outbox().map(m => m.to)).toEqual(['boss@x.com'])
  })

  it('notes carry the collection_overdue kind and link back to the payment and booking', async () => {
    await runAt(ist('2026-12-20', '10:00:00'))
    expect(notes()[0]).toMatchObject({ kind: 'collection_overdue', paymentId: 'P1', bookingId: 'B-D1', leadId: '' })
  })
})
