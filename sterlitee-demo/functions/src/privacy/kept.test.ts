// What an erase lists, clears or leaves in the records outside the lead's own.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string, public details?: unknown) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
const erase = await import('./erase')
const person = await import('./person')
const { recordTaskHistory, withoutErased } = await import('../tasks/history')
const { runCollectionAlerts } = await import('../collectionAlerts')
const { keptGroups } = await import('../../../src/privacy/eraseText')

const PHONE = '9876543210'
const call = (fn: unknown, data: unknown) => (fn as (request: unknown) => Promise<any>)({ auth: authed('adm@x.com'), data })
const put = (path: string, data: object) => void fake.current!.docs.set(path, structuredClone(data) as never)
const requests = () => [...fake.current!.docs].filter(([path]) => path.startsWith('privacy_requests/')).map(([, value]) => value as any)
const plan = async () => {
  await call(erase.privacyEraseRequest, { phone: PHONE, reason: 'asked' })
  return requests()[0].plan as { kept: string[]; why: Record<string, string>; entries: { c: string; id: string; f: string[] }[] }
}

beforeEach(() => {
  fake.current = createFake()
  put('allowlist/adm@x.com', { role: 'admin' })
  put('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', name: 'Adm', roleId: 'admin', status: 'Active' }] } })
  put('crm_leads/l1', { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, status: 'new' })
  put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE, email: 'a@y.com' }], leadId: 'l1' })
  put('crm_bookings/b1', { customerId: 'c1', unitId: 'V1', status: 'cancelled' })
})

const booking = { bookingId: 'b1' }
const said = { note: `Ring ${PHONE}` }

describe('records outside the lead', () => {
  it.each<[string, object, RegExp]>([
    ['crm_design_changes/x', booking, /change request is kept.*by hand/],
    ['crm_design_changes/y', said, /change request is kept/],
    ['crm_service_requests/x', { customerId: 'c1' }, /service request is kept/],
    ['crm_tasks/x', { ...said, leadId: '' }, /task is kept/],
    ['approvals/x', { subjectId: 'b1' }, /approval is kept/],
    ['approvals/y', said, /approval is kept/],
    ['workflow_runs/x', said, /workflow is kept/],
    ['crm_payments/x', booking, /payment record is kept by law/],
    ['crm_receipts/x', { customerId: 'c1' }, /receipt is kept by law/],
    ['crm_demands/x', booking, /payment demand is kept by law/],
    ['crm_refunds/x', booking, /refund record is kept by law/],
    ['crm_documents/x', booking, /document issued to them is kept by law/],
    ['crm_bank_lines/x', { narration: `UPI ${PHONE}` }, /bank statement line is kept by law/],
    ['unit_events/x', { unitId: 'V1' }, /villa history entry is kept/],
    ['work_reports/x', said, /work report is kept/],
    ['shared_documents/leads', said, /older shared copy is kept/],
  ])('%s is listed as kept', async (path, row, reason) => {
    put(path, row)
    const found = await plan()
    expect(found.kept).toContain(path)
    expect(found.why[path]).toMatch(reason)
  })

  it('leaves out what is tied to someone else', async () => {
    const others = ['crm_payments/o', 'crm_tasks/o', 'approvals/o', 'unit_events/o', 'crm_design_changes/o']
    for (const path of others) put(path, { bookingId: 'b9', customerId: 'c9', subjectId: 'z', unitId: 'V9', leadId: '' })
    const found = await plan()
    for (const path of others) expect(found.kept).not.toContain(path)
  })

  it('a customer with forty payments gets one line', async () => {
    for (let at = 0; at < 40; at += 1) put(`crm_payments/p${at}`, booking)
    const found = await plan()
    expect(keptGroups(found.kept, found.why).filter(group => group.count === 40)).toHaveLength(1)
  })

  it('reads past the first page', async () => {
    for (let at = 0; at < 650; at += 1) put(`crm_design_changes/x${String(at).padStart(4, '0')}`, booking)
    const found = await plan()
    const [group] = keptGroups(found.kept, found.why, found.more).filter(one => one.label === keptGroups(['crm_design_changes/x'])[0].label)
    expect(group.count).toBe(650)
    expect(found.kept.length).toBe(500)
    expect(group.rest).toBeGreaterThan(0)
  })

  it('clears the words of a staff alert tied to them, and lists one that only names them', async () => {
    put('notifications/a', { leadId: '', customerId: 'c1', title: 'Overdue payment: Asha Rao' })
    put('mail_outbox/a', { leadId: '', customerId: 'c1', staff: true, to: 'adm@x.com', subject: 'Overdue payment: Asha Rao', body: 'owes', context: {} })
    put('mail_outbox/other', { leadId: '', customerId: 'c1', to: 'spouse@y.com', subject: 'For the other applicant', body: 'hello' })
    put('notifications/b', { leadId: '', title: `Ring ${PHONE}` })
    const found = await plan()
    expect(found.entries).toContainEqual({ c: 'notifications', id: 'a', f: ['title'] })
    expect(found.entries).toContainEqual({ c: 'mail_outbox', id: 'a', f: ['subject', 'body'] })
    expect(found.entries.some(entry => entry.id === 'other')).toBe(false)
    expect(found.kept).toContain('notifications/b')
  })
})

describe('what holds no accounts', () => {
  it('is cleared when tied by id: notes under their deal, missing papers, their repeating task', async () => {
    put('crm_customers/c1', { leadId: 'l1', applicants: [{ name: 'Asha Rao', phone: PHONE }] })
    put('crm_deals/d1', { leadId: 'l1', customer: 'Asha Rao' })
    put('crm_deals/d1/negotiations/n1', { note: 'Asha wants less' })
    put('crm_documents/doc', { bookingId: 'b1', kycMissing: ['Asha Rao: PAN'] })
    put('task_recurrences/r1', { title: 'Call Asha Rao', leadId: 'l1', paused: false })
    const found = await plan()
    expect(found.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ c: 'crm_deals/d1/negotiations', id: 'n1', f: ['note'] }),
      expect.objectContaining({ c: 'crm_documents', id: 'doc', f: ['kycMissing'] }),
      expect.objectContaining({ c: 'task_recurrences', id: 'r1', f: ['title'] }),
    ]))
    expect(found.kept).toContain('crm_documents/doc')
    expect(found.unresolved).toEqual([])
  })

  it('is only listed when found by text, and a running repeating task leaves the erase incomplete', async () => {
    put('crm_tasks/office', { title: 'Door', leadId: '' })
    put('crm_tasks/office/comments/m1', { text: 'Asha Rao rang' })
    put('crm_tasks/other/comments/m1', { text: 'Natasha Raoji rang' })
    put('user_views/u1', { views: [{ id: '1', filters: { q: PHONE } }] })
    put('task_recurrences/r2', { title: 'Call\nAsha  Rao', leadId: '', paused: false })
    put('task_recurrences/r3', { title: 'Call Asha Rao', leadId: '', paused: true })
    const found = await plan()
    expect(found.kept).toEqual(expect.arrayContaining(['crm_tasks/office', 'user_views/u1', 'task_recurrences/r2', 'task_recurrences/r3']))
    expect(found.kept).not.toContain('crm_tasks/other')
    expect(found.entries.filter(entry => entry.c !== 'crm_leads')).toEqual([])
    expect(found.why['task_recurrences/r2']).toContain('goes on making tasks with this name')
    expect(found.why['task_recurrences/r3']).not.toContain('goes on')
    expect(Object.keys(found.running)).toEqual(['task_recurrences/r2'])
  })

  it.each<[string, object, RegExp]>([
    ['crm_commissions/x', { bookingId: 'b1' }, /commission record is kept by law/],
    ['crm_units/x', { restriction: { reason: `for ${PHONE}` } }, /villa record is kept/],
    ['wa_stats/2026-01-05', { recipients: { [`91${PHONE}`]: true } }, /sending limit/],
    [`wa_optouts/${PHONE}`, { phoneKey: PHONE }, /no message is ever sent to this number again/],
    ['notifications/old', { leadId: '', title: 'Asha Rao: payment overdue' }, /staff alert is kept/],
  ])('%s is listed as kept', async (path, row, reason) => {
    put(path, row)
    expect((await plan()).why[path]).toMatch(reason)
  })
})

describe('the daily payment alert', () => {
  it.each([{ customerId: 'c1' }, { bookingId: 'b9' }])('is not sent for an erased customer, found through %o', async link => {
    put('crm_payments/p', { ...link, customer: 'Asha Rao', amount: 100, paid: 0, due: '2026-01-01', execEmail: 'adm@x.com' })
    put('crm_bookings/b9', { customerId: 'c1' })
    put('privacy_log/erase-r', { erasedIds: ['c1'] })
    expect(await runCollectionAlerts(fake.current!.db as never)).toBe(0)
  })
})

describe('the history of an erased task', () => {
  it('leaves the words out when the write it records is older than the erase', async () => {
    put('crm_tasks/t', { title: 'Erased', eraseMark: '2026-12-23T00:00:00Z' })
    const [before, after] = await withoutErased(fake.current!.db as never, 't', { title: 'Call Asha', status: 'Open' }, { title: 'Call Asha now', status: 'Done' })
    await recordTaskHistory(fake.current!.db as never, 't', 'late', before, after, 'then')
    expect((fake.current!.docs.get('crm_tasks/t/history/late') as any).changes).toEqual({ status: { from: 'Open', to: 'Done' } })
  })

  it('is not written for the erase itself, and is for the next edit', async () => {
    const db = fake.current!.db as never
    const before = { title: 'Call Asha' }
    const erased = { title: 'Erased', updatedBy: 'system:erase', eraseMark: '2026-12-23T00:00:00Z' }
    await recordTaskHistory(db, 't', 'e1', before, erased, 'now')
    expect(fake.current!.docs.has('crm_tasks/t/history/e1')).toBe(false)
    await recordTaskHistory(db, 't', 'e2', erased, { ...erased, title: 'Door', updatedBy: 'adm@x.com' }, 'now')
    expect(fake.current!.docs.has('crm_tasks/t/history/e2')).toBe(true)
  })
})

describe('the person search', () => {
  it('finds a service request by the customer or the booking', async () => {
    put('crm_service_requests/byCustomer', { customerId: 'c1' })
    put('crm_service_requests/byBooking', { bookingId: 'b1' })
    put('crm_service_requests/other', { customerId: 'c9', bookingId: 'b9' })
    const ids = (await call(person.privacyFind, { phone: PHONE })).records.filter((row: any) => row.collection === 'crm_service_requests').map((row: any) => row.id)
    expect(ids.sort()).toEqual(['byBooking', 'byCustomer'])
  })
})
