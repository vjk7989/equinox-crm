// Edge cases for P4-19a (certification, demands) and P4-19b (reminder emails, mailSend without a lead).
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

const { renderLetter, schedules } = vi.hoisted(() => ({
  renderLetter: vi.fn(async (..._args: unknown[]) => new Uint8Array([1, 2, 3])),
  schedules: [] as unknown[],
}))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (options: unknown, handler: unknown) => { schedules.push(options); return handler } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { certifyMilestone, runDemandDaily, createDemands, sendReminders } = await import('./demands')
const { recordReceipt, loadCollectionSettings } = await import('./receipts')
const { processMail } = await import('./mailSend')
const { emailKey } = await import('./mailLib')
const { blankContext } = await import('./waTriggerLib')
type Fn = (r: unknown) => Promise<any>
type Data = Record<string, any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const certify = (email: string, data: unknown) => (certifyMilestone as unknown as Fn)(as(email, data))
const at = (day: string) => Date.parse(`${day}T05:00:00Z`)
const run = (day: string) => runDemandDaily(fake.db, at(day))
const demands = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_demands/')).map(([path, data]): Data => ({ id: path.split("/")[1], ...data }))
const mails = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('mail_outbox/')).map(([path, data]): Data => ({ id: path.split("/")[1], ...data }))
const sha = (value: string) => createHash('sha1').update(value).digest('hex')
const settings = (bookings: Data) => fake.docs.set('shared_documents/crm_settings', { doc: { bookings, mail: { enabled: true } } })
const base = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', amount: 100000, paid: 0, status: 'Due' }

beforeEach(() => {
  fake.reset()
  renderLetter.mockReset()
  renderLetter.mockImplementation(async () => new Uint8Array([1, 2, 3]))
  vi.useRealTimers()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/adm2@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('allowlist/hr@x.com', { role: 'hr' })
  fake.docs.set('crm_bookings/B1', { number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed' })
  fake.docs.set('crm_bookings/B2', { number: 'B-2', customerId: 'C2', unitId: 'U1', status: 'confirmed' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@x.com' }] })
  fake.docs.set('crm_customers/C2', { applicants: [{ name: 'Sita', email: 's@x.com' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  fake.docs.set('crm_payments/P1', { ...base, milestone: 'Booking', due: '2026-12-25' })
})

describe('demandDaily schedule', () => {
  it('is scheduled at 08:00 Asia/Kolkata, one instance at a time', () => {
    expect(schedules).toContainEqual(expect.objectContaining({ schedule: '0 8 * * *', timeZone: 'Asia/Kolkata', maxInstances: 1 }))
  })
})

describe('certifyMilestone', () => {
  const refused: [string, unknown][] = [
    ['accounts (not in the default certify list)', as('acc@x.com', { projectId: 'regal', rowKey: 'slab' })],
    ['executive', as('exe@x.com', { projectId: 'regal', rowKey: 'slab' })],
    ['hr', as('hr@x.com', { projectId: 'regal', rowKey: 'slab' })],
    ['unauthenticated', { data: { projectId: 'regal', rowKey: 'slab' } }],
    ['unverified email', { auth: { token: { email: 'adm@x.com', email_verified: false } }, data: { projectId: 'regal', rowKey: 'slab' } }],
    ['portal customer', { auth: { token: { email: 'r@x.com', email_verified: true, customer: true, customerId: 'C1' } }, data: { projectId: 'regal', rowKey: 'slab' } }],
  ]
  it.each(refused)('refuses %s and writes no certificate', async (_label, request) => {
    await expect((certifyMilestone as unknown as Fn)(request)).rejects.toThrow()
    expect(fake.docs.has('milestone_certs/regal_slab')).toBe(false)
  })
  it.each([[{ projectId: '', rowKey: 'slab' }], [{ projectId: 'regal', rowKey: 'a/b' }], [{ projectId: '__x__', rowKey: 'slab' }], [{ projectId: 'regal' }], [null]])('refuses bad ids %j', async data => {
    await expect(certify('adm@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a second certification by another admin keeps the first one unchanged', async () => {
    await certify('adm@x.com', { projectId: 'regal', rowKey: 'slab', note: 'site visit' })
    const first = structuredClone(fake.docs.get('milestone_certs/regal_slab'))
    expect(await certify('adm2@x.com', { projectId: 'regal', rowKey: 'slab', note: 'other' })).toEqual({ id: 'regal_slab', already: true })
    expect(fake.docs.get('milestone_certs/regal_slab')).toEqual(first)
  })
  it('two certifications at once produce exactly one new certificate', async () => {
    const results = await Promise.all([certify('adm@x.com', { projectId: 'regal', rowKey: 'slab' }), certify('adm2@x.com', { projectId: 'regal', rowKey: 'slab' })])
    expect(results.map(result => result.already).sort()).toEqual([false, true])
  })
  // BUG demands.ts:30 and demands.ts:91 — the certificate id is `${projectId}_${rowKey}` unescaped, so certifying project
  // 'regal_phase' / key 'slab' also unlocks project 'regal' / key 'phase_slab'. Fix: encode both parts the way
  // numberingLib.counterId does (`encodeURIComponent(v).replace(/_/g, '%5F')`) in one shared helper used at both lines.
  it('a certificate for one project and key does not unlock a different pair that joins to the same id', async () => {
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-12-25', rowKey: 'phase_slab', needsCertification: true })
    await certify('adm@x.com', { projectId: 'regal_phase', rowKey: 'slab' })
    expect((await run('2026-12-20')).demands).toBe(0)
  })
})

describe('demands: certification gate', () => {
  it('a row gated by the admin map (no flag on the row) waits for its certificate, then is demanded', async () => {
    settings({ rowNeedsCertification: { plinth: true } })
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-12-25', rowKey: 'plinth' })
    expect((await run('2026-12-20')).demands).toBe(0)
    await certify('adm@x.com', { projectId: 'regal', rowKey: 'plinth' })
    expect((await run('2026-12-20')).demands).toBe(1)
  })
  it('a certificate for another project does not unlock the row', async () => {
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-12-25', rowKey: 'slab', needsCertification: true })
    await certify('adm@x.com', { projectId: 'other', rowKey: 'slab' })
    expect((await run('2026-12-20')).demands).toBe(0)
  })
  it('a row that needs certification but has no key or project is never demanded', async () => {
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-12-25', needsCertification: true })
    fake.docs.set('crm_payments/P2', { ...base, projectId: '', due: '2026-12-25', rowKey: 'slab', needsCertification: true })
    fake.docs.set('milestone_certs/_slab', { projectId: '', rowKey: 'slab' })
    expect((await run('2026-12-20')).demands).toBe(0)
  })
  it('the admin map set to false does not gate a row', async () => {
    settings({ rowNeedsCertification: { plinth: false } })
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-12-25', rowKey: 'plinth' })
    expect((await run('2026-12-20')).demands).toBe(1)
  })
})

describe('demands: which rows are due', () => {
  it('the window is today + the longest "before" offset: day 7 is in, day 8 is out', async () => {
    expect((await run('2026-12-17')).demands).toBe(0)
    expect((await run('2026-12-18')).demands).toBe(1)
  })
  it('with no "before" offsets only rows due today or earlier are demanded', async () => {
    settings({ reminders: { before: [], after: [1] } })
    expect((await run('2026-12-24')).demands).toBe(0)
    expect((await run('2026-12-25')).demands).toBe(1)
  })
  it('skips paid, settled, archived, booking-less and undated rows', async () => {
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-12-20', status: 'Paid', paid: 100000 })
    fake.docs.set('crm_payments/P2', { ...base, due: '2026-12-20', status: 'Due', paidPaise: 10000000 })
    fake.docs.set('crm_payments/P3', { ...base, due: '2026-12-20', archived: true })
    fake.docs.set('crm_payments/P4', { ...base, bookingId: '', due: '2026-12-20' })
    fake.docs.set('crm_payments/P5', { ...base, due: '' })
    fake.docs.set('crm_payments/P6', { ...base, due: '2026-12-20', status: 'Pending' })
    expect((await run('2026-12-20')).demands).toBe(0)
  })
  it('groups rows by booking and due date; the amount is the open balance; numbers run on', async () => {
    fake.docs.set('crm_payments/P2', { ...base, due: '2026-12-25', paidPaise: 2500000, status: 'Partial' })
    fake.docs.set('crm_payments/P3', { ...base, bookingId: 'B2', customerId: 'C2', due: '2026-12-25', status: 'Overdue' })
    expect((await run('2026-12-20')).demands).toBe(2)
    const [first, second] = demands()
    expect(first).toMatchObject({ bookingId: 'B1', paymentIds: ['P1', 'P2'], amountPaise: 10000000 + 7500000 })
    expect(second).toMatchObject({ bookingId: 'B2', paymentIds: ['P3'], customerId: 'C2' })
    expect([first.number, second.number].map(number => number.slice(-4))).toEqual(['0001', '0002'])
  })
  it('a long-overdue row is demanded once, not again on later runs', async () => {
    fake.docs.set('crm_payments/P1', { ...base, due: '2026-01-01', status: 'Overdue' })
    expect((await run('2026-12-20')).demands).toBe(1)
    expect((await run('2026-12-21')).demands).toBe(0)
    expect(demands()).toHaveLength(1)
  })
  it('demand numbers follow the IST financial year: 31 March 23:59:59 IST vs 1 April 00:00 IST', async () => {
    fake.docs.set('crm_payments/P1', { ...base, due: '2027-04-01' })
    await runDemandDaily(fake.db, Date.parse('2027-03-31T18:29:59Z'))
    fake.docs.set('crm_payments/P2', { ...base, due: '2027-04-05' })
    await runDemandDaily(fake.db, Date.parse('2027-03-31T18:30:00Z'))
    expect(demands().map(demand => demand.number)).toEqual([expect.stringMatching(/\/DEMAND\/2026-27\/0001$/), expect.stringMatching(/\/DEMAND\/2027-28\/0001$/)])
  })
  it('a failed letter keeps the demand; the next run attaches it and the reminder is not lost', async () => {
    renderLetter.mockRejectedValue(new Error('render down'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await run('2026-12-18')).toEqual({ demands: 1, reminders: 0 })
    errors.mockRestore()
    expect(demands()[0]).toMatchObject({ pdfPath: null, reminders: [] })
    renderLetter.mockImplementation(async () => new Uint8Array([1, 2, 3]))
    expect(await run('2026-12-19')).toEqual({ demands: 0, reminders: 1 })
    expect(mails()[0].dedupeKey).toBe(`${demands()[0].id}:b7`)
    expect(mails()[0].attachment.path).toBe(demands()[0].pdfPath)
  })
})

describe('reminders', () => {
  it('one mail each for before, on and after the due date, and nothing in between or after', async () => {
    settings({ reminders: { before: [3, 0], after: [2] } })
    const sentOn: string[] = []
    for (let day = 21; day <= 31; day++) {
      const date = `2026-12-${day}`
      if ((await run(date)).reminders) sentOn.push(date)
    }
    expect((await run('2027-02-15')).reminders).toBe(0)
    expect(sentOn).toEqual(['2026-12-22', '2026-12-25', '2026-12-27'])
    const id = demands()[0].id
    expect(mails().map(mail => mail.dedupeKey).sort()).toEqual([`${id}:a2`, `${id}:b0`, `${id}:b3`])
  })
  it('a 0-day offset in both lists sends one mail on the due date', async () => {
    settings({ reminders: { before: [0], after: [0] } })
    await run('2026-12-24')
    expect((await run('2026-12-25')).reminders).toBe(1)
    expect((await run('2026-12-25')).reminders).toBe(0)
    expect(mails()).toHaveLength(1)
  })
  it('after an outage past every offset only the last one is mailed; the rest are marked and never sent', async () => {
    await run('2026-12-18')
    expect((await run('2027-01-20')).reminders).toBe(1)
    const id = demands()[0].id
    expect(mails().map(mail => mail.dedupeKey).sort()).toEqual([`${id}:a15`, `${id}:b7`])
    expect([...demands()[0].reminders].sort()).toEqual(['a1', 'a15', 'a7', 'b1', 'b3', 'b7'].map(offset => `${id}:${offset}`).sort())
    expect((await run('2027-01-21')).reminders).toBe(0)
  })
  it('a demand paid by a real receipt between creation and the next reminder is closed and mails nothing more', async () => {
    await run('2026-12-18')
    expect(mails()).toHaveLength(1)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T05:00:00Z'))
    await (recordReceipt as unknown as Fn)(as('acc@x.com', { bookingId: 'B1', amount: '100000', mode: 'NEFT', reference: 'U1', receivedOn: '2026-12-19' }))
    vi.useRealTimers()
    expect((await run('2026-12-22')).reminders).toBe(0)
    expect(demands()[0]).toMatchObject({ status: 'paid' })
    expect((await run('2026-12-26')).reminders).toBe(0)
    expect(mails()).toHaveLength(1)
  })
  it('a partly paid demand stays open and keeps reminding', async () => {
    await run('2026-12-18')
    fake.docs.set('crm_payments/P1', { ...fake.docs.get('crm_payments/P1'), paidPaise: 100, status: 'Partial' })
    expect((await run('2026-12-22')).reminders).toBe(1)
    expect(demands()[0].status).toBe('open')
  })
  it('no email on the customer: nothing is mailed or lost; once an email is added the pending reminder goes out', async () => {
    fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: '' }] })
    expect((await run('2026-12-18')).reminders).toBe(0)
    expect(demands()[0].reminders).toEqual([])
    expect((await run('2026-12-22')).reminders).toBe(0)
    const id = demands()[0].id
    expect(demands()[0].reminders).toEqual([`${id}:b7`])
    fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi' }, { name: 'Co', email: ' Co@X.com ' }] })
    expect((await run('2026-12-22')).reminders).toBe(1)
    expect(mails()[0]).toMatchObject({ to: 'co@x.com', dedupeKey: `${id}:b3` })
  })
  it('a missing customer record is treated like a missing email, not a crash', async () => {
    fake.docs.delete('crm_customers/C1')
    expect(await run('2026-12-18')).toEqual({ demands: 1, reminders: 0 })
  })
  it('an outbox item already queued for the same key is not duplicated; the marker is still written', async () => {
    const loaded = await loadCollectionSettings(fake.db)
    await createDemands(fake.db, loaded, at('2026-12-18'))
    const id = demands()[0].id
    fake.docs.set(`mail_outbox/${sha(`${id}:b7`)}`, { status: 'sent', dedupeKey: `${id}:b7` })
    expect(await sendReminders(fake.db, loaded, at('2026-12-18'))).toBe(0)
    expect(mails()).toHaveLength(1)
    expect(demands()[0].reminders).toEqual([`${id}:b7`])
  })
  it('the queued reminder is a utility mail for the customer with the PDF and no lead', async () => {
    await run('2026-12-18')
    const [mail] = mails()
    const demand = demands()[0]
    expect(mail).toMatchObject({ customerId: 'C1', to: 'r@x.com', category: 'utility', status: 'queued', attachment: { path: demand.pdfPath, filename: `${demand.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` } })
    expect(mail.leadId).toBeUndefined()
    expect(mail.attachment.filename).toMatch(/^[A-Za-z0-9-]+\.pdf$/)
  })
})

describe('mailSend without a lead', () => {
  const NOW = Date.parse('2026-12-21T04:30:00Z')
  const send = () => vi.fn(async (..._args: unknown[]) => 'gm-1')
  const queue = (item: Data) => fake.docs.set('mail_outbox/m1', { category: 'utility', subject: 'Reminder', body: 'Dear {{name}}', context: blankContext({ name: 'Ravi' }), status: 'queued', sendAfter: 0, ...item })
  beforeEach(() => settings({}))

  it('the reminder written by demandDaily is sent from info@sterlitee.com with the PDF and no unsubscribe header', async () => {
    await runDemandDaily(fake.db, NOW)
    const [mail] = mails()
    const mailer = send()
    expect(await processMail(fake.db, mail.id, { now: NOW, send: mailer })).toBe('sent')
    const [from, to, , , attachments, options] = mailer.mock.calls[0] as [string, string, string, string, Data[], Data]
    expect([from, to]).toEqual(['info@sterlitee.com', 'r@x.com'])
    expect(attachments).toMatchObject([{ contentType: 'application/pdf', filename: mail.attachment.filename }])
    expect(options.headers).toBeUndefined()
    expect([...fake.docs.keys()].some(path => path.startsWith('lead_activities/'))).toBe(false)
  })
  it('an empty-string leadId counts as no lead', async () => {
    queue({ leadId: '', customerId: 'C1', to: 'r@x.com' })
    expect(await processMail(fake.db, 'm1', { now: NOW, send: send() })).toBe('sent')
  })
  it('an address without a customer and without a lead fails as no recipient', async () => {
    queue({ to: 'r@x.com' })
    const mailer = send()
    expect(await processMail(fake.db, 'm1', { now: NOW, send: mailer })).toBe('failed')
    expect(fake.docs.get('mail_outbox/m1')).toMatchObject({ reason: 'no_recipient' })
    expect(mailer).not.toHaveBeenCalled()
  })
  it('a blank address is held as a bad email, not sent', async () => {
    queue({ customerId: 'C1', to: '   ' })
    expect(await processMail(fake.db, 'm1', { now: NOW, send: send() })).toBe('held')
    expect(fake.docs.get('mail_outbox/m1')).toMatchObject({ reason: 'bad_email' })
  })
  it('an opted-out customer address is still held', async () => {
    fake.docs.set(`mail_optouts/${emailKey('r@x.com')}`, { at: 1 })
    queue({ customerId: 'C1', to: 'R@x.com' })
    expect(await processMail(fake.db, 'm1', { now: NOW, send: send() })).toBe('held')
    expect(fake.docs.get('mail_outbox/m1')).toMatchObject({ reason: 'opted_out' })
  })
  // BUG mailSend.ts:101 — with no lead the unsubscribe link and List-Unsubscribe header are dropped (mailSend.ts:118-125),
  // and the weekly marketing cap is skipped (mailSend.ts:66), yet a marketing item is still sent. Fix: after the
  // no_recipient check add `if (!item.leadId && item.category === 'marketing') return settle('failed', 'marketing_needs_lead')`.
  it('a marketing mail with no lead is never sent without an unsubscribe link', async () => {
    queue({ customerId: 'C1', to: 'r@x.com', category: 'marketing' })
    const mailer = send()
    await processMail(fake.db, 'm1', { now: NOW, send: mailer })
    expect(mailer).not.toHaveBeenCalled()
  })
})
