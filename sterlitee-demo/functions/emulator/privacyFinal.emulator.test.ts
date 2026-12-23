// The last look at the erase before a release: what happens around a stopped, late or repeated run, and with a common name.
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

const live = !!process.env.FIRESTORE_EMULATOR_HOST
const PROJECT = 'demo-regal-park'
if (live) initializeApp({ projectId: PROJECT })
const erase = live ? await import('../src/privacy/erase') : (null as never)
const { runRecurrences } = live ? await import('../src/tasks/recurrence') : (null as never)
const approvals = live ? await import('../src/crmApprovals') : (null as never)
const { runCollectionAlerts } = live ? await import('../src/collectionAlerts') : (null as never)
const { purgeWaStats } = live ? await import('../src/summary') : (null as never)

const db = live ? getFirestore() : (null as never)
const PHONE = '9876543210'
const OTHER = '9000000001'
const ADMIN = 'adm@example.com'
const SECOND = 'two@example.com'
type Row = Record<string, any>
const call = (fn: unknown, email: string, data: unknown) => (fn as { run: (request: unknown) => Promise<any> }).run({ auth: { uid: email, token: { email, email_verified: true } }, data })
const read = async (path: string) => (await db.doc(path).get()).data() as Row
const put = (path: string, data: object) => db.doc(path).set(data)
const ask = async (more: object = {}) => call(erase.privacyEraseRequest, ADMIN, { phone: PHONE, reason: 'asked by the person', ...more })
const approve = async ({ id, approvalId }: Row) => call(approvals.crmApprovalDecide, SECOND, { id: approvalId, decision: 'approve', note: 'ok', listSeen: (await read(`privacy_requests/${id}`)).digest })
const run = (id: string) => call(erase.privacyEraseRun, ADMIN, { id })
async function erased(more: object = {}) {
  const request = await ask(more)
  await approve(request)
  expect(['done', 'incomplete']).toContain((await run(request.id)).status)
}
const recurrence = (row: object) => ({
  title: 'x', notes: '', kind: 'call', priority: 'Medium', departmentId: '', projectId: '', people: [ADMIN], frequency: 'daily', interval: 1, approvalRequired: false,
  startDate: '2026-01-01', endDate: '', time: '10:00', lastDate: '2026-11-30', paused: false, version: 1, createdBy: ADMIN, ...row,
})

beforeAll(() => { if (live && !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('demo project only') })
beforeEach(async () => {
  if (!live) return
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
  for (const email of [ADMIN, SECOND]) await put(`allowlist/${email}`, { role: 'admin' })
  await put('shared_documents/access', { doc: { users: [ADMIN, SECOND].map(email => ({ email, name: email, roleId: 'admin', status: 'Active' })) } })
  await put('crm_leads/l1', { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, status: 'new' })
  await put('crm_tasks/t1', { title: 'Call Asha Rao', lead: 'Asha Rao', notes: PHONE, leadId: 'l1', status: 'Open' })
})

const alerts = async () => (await db.collection('notifications').where('kind', '==', 'collection_overdue').get()).docs.map(doc => `${doc.data().title} ${doc.data().body}`).join('\n')
const payment = { customer: 'Asha Rao', milestone: 'Slab', amount: 100, paid: 0, due: '2026-12-01', status: 'Due', execEmail: ADMIN, customerId: 'c1', bookingId: 'b1' }
const DAY = (day: string) => new Date(`2026-12-${day}T05:00:00Z`)
const RAVI = { name: 'Ravi Rao', phone: '9111111111', email: 'ravi@y.com' }
const booked = async (applicants: object[] = [{ name: 'Asha Rao', phone: PHONE, email: 'asha@y.com' }]) => {
  await put('crm_customers/c1', { applicants, phones: [PHONE], leadId: 'l1' })
  await put('crm_bookings/b1', { customerId: 'c1', dealId: 'd1', unitId: 'V1', status: 'cancelled', archived: true })
  await put('crm_payments/p1', payment)
}

describe.skipIf(!live)('payment alerts around an erase', () => {
  it('one sent while the erase is stopped holds no name once the erase is done, and none follows', async () => {
    await booked()
    const request = await ask()
    await approve(request)
    await db.doc(`privacy_requests/${request.id}`).update({ status: 'running' })
    await db.doc('crm_bookings/b1').update({ status: 'provisional', archived: false })
    expect((await run(request.id)).status).toBe('stopped')
    await runCollectionAlerts(db, DAY('10'))
    expect(await alerts()).toContain('Asha')
    await db.doc('crm_bookings/b1').update({ status: 'cancelled', archived: true })
    let out = await run(request.id)
    if (out.status === 'pending') { await approve({ id: request.id, approvalId: out.approvalId }); out = await run(request.id) }
    expect(out.status).toBe('done')
    await runCollectionAlerts(db, DAY('11'))
    expect(await alerts()).not.toContain('Asha')
    expect(JSON.stringify((await db.collection('mail_outbox').get()).docs.map(doc => doc.data()))).not.toContain('Asha')
  })
  it('erasing the co-applicant leaves the alerts about the first applicant running', async () => {
    await booked([{ name: 'Asha Rao', phone: PHONE }, RAVI])
    await put('crm_leads/l3', { ...RAVI, phoneKey: RAVI.phone, status: 'new' })
    await erased({ phone: RAVI.phone })
    await runCollectionAlerts(db, DAY('10'))
    expect(await alerts()).toContain('Asha Rao')
  })
})

describe.skipIf(!live)('erasing the first applicant leaves the co-applicant alone', () => {
  beforeEach(async () => {
    await booked([{ name: 'Asha Rao', phone: PHONE, email: 'asha@y.com' }, RAVI])
    await put('crm_leads/l3', { ...RAVI, phoneKey: RAVI.phone, status: 'new' })
    await put('crm_tasks/t3', { title: 'Call Ravi Rao', lead: 'Ravi Rao', leadId: 'l3', status: 'Open' })
    await put('crm_tasks/t3/comments/m', { text: 'Ravi Rao prefers mornings', by: ADMIN })
    await put('task_recurrences/r3', recurrence({ title: 'Call Ravi Rao', leadId: 'l3' }))
  })
  it('on his lead, task, comment, repeating task, and mail to his address', async () => {
    await put('mail_outbox/ravi', { customerId: 'c1', to: RAVI.email, subject: 'Your papers, Ravi Rao', body: 'x', status: 'sent' })
    await erased()
    expect(await read('crm_leads/l3')).toMatchObject(RAVI)
    expect((await read('crm_tasks/t3')).title).toBe('Call Ravi Rao')
    expect((await read('crm_tasks/t3/comments/m')).text).toBe('Ravi Rao prefers mornings')
    expect(await read('task_recurrences/r3')).toMatchObject({ title: 'Call Ravi Rao', paused: false })
    expect((await read('mail_outbox/ravi')).subject).toBe('Your papers, Ravi Rao')
    expect((await read('crm_customers/c1')).applicants[1]).toMatchObject(RAVI)
  })
  it('on the missing-papers list of their shared document', async () => {
    await put('crm_documents/x', { customerId: 'c1', bookingId: 'b1', kycMissing: ['Asha Rao: PAN', 'Ravi Rao: PAN'] })
    await erased()
    expect(JSON.stringify((await read('crm_documents/x')).kycMissing)).toContain('Ravi Rao: PAN')
  })
})

describe.skipIf(!live)('an erase that ends as incomplete', () => {
  it('can be brought to done once the repeating task that names the person is changed', async () => {
    await put('task_recurrences/loose', recurrence({ title: 'Ring Asha Rao', leadId: '' }))
    const request = await ask()
    await approve(request)
    expect((await run(request.id)).status).toBe('incomplete')
    expect(JSON.stringify(await call(erase.privacyRequestGet, ADMIN, { id: request.id }))).toMatch(/task_recurrences\/loose.*until someone changes it/)
    await db.doc('task_recurrences/loose').update({ title: 'Ring the office' })
    expect((await run(request.id)).status).toBe('done')
  })
  const stuck = async (row: object = {}) => {
    await put('task_recurrences/loose', recurrence({ title: 'Ring Asha Rao', leadId: '', ...row }))
    const request = await ask()
    await approve(request)
    expect((await run(request.id)).status).toBe('incomplete')
    return request.id
  }
  it.each<[string, object]>([['its time', { time: '11:00' }], ['the people on it', { people: [SECOND] }], ['only its version', { version: 2 }]])('stays incomplete when %s changed but not its words', async (_, change) => {
    const id = await stuck()
    await db.doc('task_recurrences/loose').update(change)
    expect((await run(id)).status).toBe('incomplete')
  })
  it('is not called done when the new wording still has the name', async () => {
    const id = await stuck()
    await db.doc('task_recurrences/loose').update({ title: 'Ring Asha Rao before noon' })
    expect((await run(id)).status).toBe('incomplete')
  })
  it('one of two repeating tasks changed is not enough', async () => {
    await put('task_recurrences/second', recurrence({ title: 'Mail Asha Rao', leadId: '' }))
    const id = await stuck()
    await db.doc('task_recurrences/loose').update({ title: 'Ring the office' })
    expect((await run(id)).status).toBe('incomplete')
    await db.doc('task_recurrences/second').update({ paused: true })
    expect((await run(id)).status).toBe('done')
  })
  it('tasks it made with the name while the request was open are in the kept list once done', async () => {
    const id = await stuck()
    expect(await runRecurrences(db, new Date('2026-12-01T06:00:00Z'))).toBe(1)
    const [made] = (await db.collection('crm_tasks').get()).docs.filter(doc => doc.id !== 't1')
    expect(made.data().title).toBe('Ring Asha Rao')
    await db.doc('task_recurrences/loose').update({ title: 'Ring the office' })
    expect((await run(id)).status).toBe('done')
    expect((await call(erase.privacyRequestGet, ADMIN, { id })).kept).toContain(`crm_tasks/${made.id}`)
  })
})

describe.skipIf(!live)('more listed records than the list can name', () => {
  const total = (shown: Row) => shown.kept.length + shown.more.reduce((sum: number, group: Row) => sum + group.count, 0)
  it('520 reports: 500 named, 20 counted, and one written after the approval is counted too', async () => {
    const writer = db.bulkWriter()
    for (let at = 0; at < 520; at += 1) void writer.set(db.doc(`work_reports/r${1000 + at}`), { done: 'Met Asha Rao at the site' })
    await writer.close()
    await put('task_recurrences/loose', recurrence({ title: 'Ring Asha Rao', leadId: '' }))
    const request = await ask()
    const first = await call(erase.privacyRequestGet, ADMIN, { id: request.id })
    expect(first.kept).toHaveLength(500)
    expect(first.kept).toContain('task_recurrences/loose')
    expect(total(first)).toBe(521)
    await approve(request)
    await put('work_reports/r9999', { done: 'Asha Rao came again' })
    expect((await run(request.id)).status).toBe('incomplete')
    expect(total(await call(erase.privacyRequestGet, ADMIN, { id: request.id }))).toBe(522)
  })
})

describe.skipIf(!live)('approved on Monday, run on Friday', () => {
  it('ordinary work on their records in between does not refuse it', async () => {
    await booked()
    const request = await ask()
    await approve(request)
    await db.doc('crm_leads/l1').update({ status: 'interested', updatedBy: ADMIN })
    await put('crm_tasks/t1/comments/m', { text: 'Asha Rao called back', by: ADMIN })
    await put('crm_tasks/t1/history/h', { at: '2026-12-08', by: ADMIN, kind: 'updated', changes: { title: { from: 'a', to: 'Call Asha Rao' } } })
    await runCollectionAlerts(db, DAY('10'))
    await put('wa_stats/2026-12-10', { recipients: { [PHONE]: true } })
    await put('mail_outbox/m', { leadId: 'l1', to: 'asha@y.com', subject: 'Hello Asha', body: 'x', status: 'sent' })
    expect((await run(request.id)).status).toBe('done')
  })
  it.each<[string, string, object]>([
    ['a payment', 'crm_payments/other', { ...payment, customerId: 'c2', bookingId: 'b2' }],
    ['a task', 'crm_tasks/other', { title: 'Call Asha Rao', lead: 'Asha Rao', leadId: 'l2', status: 'Open' }],
    ['a work report', 'work_reports/e_2026-12-10', { done: 'Met Asha Rao at the site' }],
  ])('%s of another Asha Rao in between does not refuse it', async (_, path, row) => {
    await put('crm_leads/l2', { name: 'Asha Rao', phone: OTHER, phoneKey: OTHER, status: 'new' })
    const request = await ask()
    await approve(request)
    await put(path, row)
    expect((await run(request.id)).status).toBe('done')
  })
  it('a call logged on their own lead may ask again, and asking again works', async () => {
    const request = await ask()
    await approve(request)
    await put('lead_activities/a', { lead_id: 'l1', kind: 'call', body: 'Asha Rao wants a visit' })
    const first = await run(request.id).catch((error: Error) => ({ status: String(error.message) }))
    if (first.status !== 'done') await erased()
    expect(JSON.stringify(await read('lead_activities/a'))).not.toContain('Asha')
  })
})

describe.skipIf(!live)('300 customers called Asha Rao', () => {
  it('the request can be made, approved and run', async () => {
    const writer = db.bulkWriter()
    for (let at = 0; at < 300; at += 1) {
      const own = { customerId: `o${at}`, bookingId: `B-D-${at}`, customer: 'Asha Rao', dealId: `D-${at}` }
      void writer.set(db.doc(`crm_leads/o${at}`), { name: 'Asha Rao', phone: String(9_200_000_000 + at), phoneKey: String(9_200_000_000 + at), status: 'new' })
      for (let n = 0; n < 12; n += 1) void writer.set(db.doc(`crm_payments/D-${at}-milestone-${n}`), { ...payment, ...own })
      for (let n = 0; n < 6; n += 1) void writer.set(db.doc(`crm_documents/D-${at}-document-${n}`), { ...own, values: { name: 'Asha Rao' } })
      for (let n = 0; n < 6; n += 1) void writer.set(db.doc(`crm_tasks/lead-o${at}-task-${n}`), { title: 'Call', lead: 'Asha Rao', leadId: `o${at}`, status: 'Done' })
      for (let n = 0; n < 6; n += 1) void writer.set(db.doc(`notifications/coll-overdue-D-${at}-milestone-1-2026-12-0${n}`), { ...own, leadId: '', title: 'Overdue payment: Asha Rao', body: 'x' })
    }
    await writer.close()
    const request = await ask()
    const stored = await read(`privacy_requests/${request.id}`)
    console.log('SIZE', JSON.stringify(stored).length, 'kept', stored.plan.kept.length)
    expect(JSON.stringify(stored).length).toBeLessThan(1_000_000)
    await approve(request)
    expect((await run(request.id)).status).toBe('done')
  }, 170_000)
})

describe.skipIf(!live)('the clean-up of sending counts', () => {
  // Midnight in India is 18:30 the day before in UTC; the job itself runs at 02:30.
  it.each(['2026-12-22T18:29:59.999Z', '2026-12-22T18:30:00Z', '2026-12-22T21:00:00Z', '2026-12-31T18:30:00Z', '2027-02-28T18:30:00Z', '2026-12-22T00:00:00Z'])('run at %s keeps every day of the last week in India', async now => {
    const day = (back: number) => new Date(Date.parse(now) + 19_800_000 - back * 86_400_000).toISOString().slice(0, 10)
    for (let back = 0; back <= 10; back += 1) await put(`wa_stats/${day(back)}`, { recipients: {} })
    await purgeWaStats(db, new Date(now))
    expect((await db.collection('wa_stats').get()).docs.map(doc => doc.id)).toEqual([7, 6, 5, 4, 3, 2, 1, 0].map(day))
  })
})
