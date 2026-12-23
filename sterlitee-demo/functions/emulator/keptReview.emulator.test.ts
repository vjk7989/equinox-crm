// A second look at what an erase clears outside the lead: another person with the same name, the daily alert, and runs that
// overlap, stop or are refused. Runs against the emulator, with the real task trigger where it matters.
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

const live = !!process.env.FIRESTORE_EMULATOR_HOST
const PROJECT = 'demo-regal-park'
if (live) initializeApp({ projectId: PROJECT })
const erase = live ? await import('../src/privacy/erase') : (null as never)
const approvals = live ? await import('../src/crmApprovals') : (null as never)
const { recordTaskHistory, withoutErased } = live ? await import('../src/tasks/history') : (null as never)
const { runCollectionAlerts } = live ? await import('../src/collectionAlerts') : (null as never)
const { runRecurrences } = live ? await import('../src/tasks/recurrence') : (null as never)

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
const names = async () => (await db.collection('notifications').where('kind', '==', 'collection_overdue').get()).docs.map(doc => `${doc.data().title} ${doc.data().body}`).join('\n')

beforeAll(() => { if (live && !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('demo project only') })
beforeEach(async () => {
  if (!live) return
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
  for (const email of [ADMIN, SECOND]) await put(`allowlist/${email}`, { role: 'admin' })
  await put('shared_documents/access', { doc: { users: [ADMIN, SECOND].map(email => ({ email, name: email, roleId: 'admin', status: 'Active' })) } })
  await put('crm_leads/l1', { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, status: 'new' })
  await put('crm_tasks/t1', { title: 'Call Asha Rao', lead: 'Asha Rao', notes: PHONE, leadId: 'l1', status: 'Open' })
})

describe.skipIf(!live)('another customer called Asha Rao, with her own number', () => {
  beforeEach(async () => {
    await put('crm_leads/l2', { name: 'Asha Rao', phone: OTHER, phoneKey: OTHER, status: 'new' })
    await put('crm_tasks/t2', { title: 'Call Asha Rao', lead: 'Asha Rao', leadId: 'l2', status: 'Open' })
  })
  it('keeps the comments on her own task', async () => {
    await put('crm_tasks/t2/comments/m', { text: 'Asha Rao wants the corner villa', by: ADMIN })
    await erased()
    expect((await read('crm_tasks/t2/comments/m')).text).toBe('Asha Rao wants the corner villa')
  })
  it('keeps the saved view that looks for her number', async () => {
    const view = { id: 'v', name: 'Asha Rao', page: 'leads', filters: { q: OTHER, status: '', view: '', custom: {} } }
    await put('user_views/u', { views: [view], tiles: [] })
    await erased()
    expect((await read('user_views/u')).views).toEqual([view])
  })
  it('keeps her repeating task running, with its words', async () => {
    await put('task_recurrences/r', recurrence({ title: 'Call Asha Rao', leadId: 'l2' }))
    await erased()
    expect(await read('task_recurrences/r')).toMatchObject({ title: 'Call Asha Rao', paused: false })
  })
  it('keeps the missing-papers line on her document', async () => {
    await put('crm_customers/c2', { applicants: [{ name: 'Asha Rao', phone: OTHER }], leadId: 'l2' })
    await put('crm_documents/d2', { customerId: 'c2', bookingId: 'b2', kycMissing: ['Asha Rao: PAN'] })
    await erased()
    expect((await read('crm_documents/d2')).kycMissing).toEqual(['Asha Rao: PAN'])
  })
  it('keeps a comment about someone whose longer name contains the same letters', async () => {
    await put('crm_tasks/office', { title: 'Door', leadId: '' })
    await put('crm_tasks/office/comments/m', { text: 'Natasha Raoji has the key', by: ADMIN })
    await erased()
    expect((await read('crm_tasks/office/comments/m')).text).toBe('Natasha Raoji has the key')
  })
})

describe.skipIf(!live)('a person on the same number who was left out of the erase', () => {
  beforeEach(async () => {
    await put('crm_leads/l3', { name: 'Ravi Rao', phone: PHONE, phoneKey: PHONE, status: 'new' })
    await put('crm_tasks/t3', { title: 'Call Ravi Rao', lead: 'Ravi Rao', leadId: 'l3', status: 'Open' })
  })
  it('keeps the comments on his own task', async () => {
    await put('crm_tasks/t3/comments/m', { text: `Ravi answers on ${PHONE}`, by: ADMIN })
    await erased({ people: ['Asha Rao'] })
    expect((await read('crm_tasks/t3/comments/m')).text).toContain('Ravi')
  })
  it('keeps his repeating task running', async () => {
    await put('task_recurrences/r', recurrence({ title: 'Call Ravi Rao', notes: PHONE, leadId: 'l3' }))
    await erased({ people: ['Asha Rao'] })
    expect(await read('task_recurrences/r')).toMatchObject({ title: 'Call Ravi Rao', paused: false })
  })
})

describe.skipIf(!live)('the daily payment alert', () => {
  const NOW = new Date('2026-12-10T05:00:00Z')
  const payment = { customer: 'Asha Rao', milestone: 'Slab', amount: 100, paid: 0, due: '2026-12-01', status: 'Due', execEmail: ADMIN }
  const booked = async (customer: object) => {
    await put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE }], phones: [PHONE], ...customer })
    await put('crm_bookings/b1', { customerId: 'c1', dealId: 'd1', unitId: 'V1', status: 'cancelled' })
    await put('crm_payments/p1', { ...payment, customerId: 'c1', bookingId: 'b1' })
  }
  it('is not sent for an erased customer whose deal had no lead', async () => {
    await put('crm_deals/d1', { customer: 'Asha Rao', phone: PHONE, stage: 'Booked' })
    await booked({ leadId: '', dealIds: ['d1'] })
    await erased()
    await runCollectionAlerts(db, NOW)
    expect(await names()).not.toContain('Asha')
  })
  it('is not sent when the customer record names a lead that was merged into the erased one', async () => {
    await put('crm_leads/l0', { name: 'Asha Rao', phone: OTHER, phoneKey: OTHER, status: 'new', mergedInto: 'l1', archived: true })
    await booked({ leadId: 'l0' })
    const request = await ask()
    await call(approvals.crmApprovalDecide, SECOND, { id: request.approvalId, decision: 'approve', note: 'ok', historyAccepted: true, listSeen: (await read(`privacy_requests/${request.id}`)).digest })
    await run(request.id)
    await runCollectionAlerts(db, NOW)
    expect(await names()).not.toContain('Asha')
  })
  it.each([{ customerId: '' }, { bookingId: '' }, { customerId: '', bookingId: '' }])('a payment with an empty link %o does not stop the others', async link => {
    await put('crm_payments/a', { ...payment, customer: 'First', ...link })
    await put('crm_payments/b', { ...payment, customer: 'Second' })
    await runCollectionAlerts(db, NOW)
    expect(await names()).toContain('Second')
  })
  it('sent between the request and the approval does not make the request unusable', async () => {
    await booked({ leadId: 'l1' })
    const request = await ask()
    await runCollectionAlerts(db, NOW)
    await expect(approve(request)).resolves.toBeTruthy()
  })
})

describe.skipIf(!live)('runs that overlap, stop or are refused', () => {
  beforeEach(async () => {
    await put('crm_tasks/t1/history/h', { at: '2026-12-01', by: ADMIN, kind: 'updated', changes: { title: { from: '', to: 'Call Asha Rao' }, status: { from: 'Open', to: 'Done' } } })
    await put('crm_tasks/t1/comments/m', { text: 'Asha Rao called', by: ADMIN })
  })
  const under = async () => JSON.stringify([await read('crm_tasks/t1'), await read('crm_tasks/t1/history/h'), await read('crm_tasks/t1/comments/m')])

  it('two runs at once leave nothing behind and write one log', async () => {
    const request = await ask()
    await approve(request)
    const both = await Promise.allSettled([run(request.id), run(request.id)])
    expect(both.some(one => one.status === 'fulfilled' && one.value.status === 'done')).toBe(true)
    expect((await run(request.id)).status).toBe('done')
    expect(await under()).not.toContain('Asha')
    expect((await db.collection('privacy_log').get()).docs.filter(doc => doc.id.startsWith('erase-'))).toHaveLength(1)
  })
  it('a run that died after the last task was stamped, then met a new booking, still clears what is under the task', async () => {
    const request = await ask()
    await approve(request)
    await db.doc(`privacy_requests/${request.id}`).update({ status: 'running' })
    await db.doc('crm_tasks/t1').update({ title: 'Erased', lead: '', notes: '', updatedBy: 'system:erase', eraseMark: '2026-12-02' })
    await put('crm_deals/d9', { leadId: 'l1', customer: 'Asha Rao', stage: 'Booked' })
    await put('crm_bookings/b9', { dealId: 'd9', customerId: 'c9', status: 'provisional' })
    await run(request.id)
    expect((await read(`privacy_requests/${request.id}`)).status).toBe('stopped')
    expect(await under()).not.toContain('Asha')
  })
  it('a refused run changes nothing, on a task erased once before as well', async () => {
    await db.doc('crm_tasks/t1').update({ eraseMark: '2026-01-01' })
    const request = await ask()
    await approve(request)
    // A record on their own lead would be cleared, so it needs its own approval.
    await put('lead_activities/new', { lead_id: 'l1', kind: 'call', body: `Asha Rao, ${PHONE}` })
    await expect(run(request.id)).rejects.toThrow(/changed since the approval/)
    expect((await read('crm_tasks/t1/comments/m')).text).toBe('Asha Rao called')
    expect(await read('crm_leads/l1')).toMatchObject({ name: 'Asha Rao', phone: PHONE })
    expect((await read('lead_activities/new')).body).toContain('Asha Rao')
  })
  it('a new record that is only listed does not refuse the run, stays as it is, and is in the kept list afterwards', async () => {
    const request = await ask()
    await approve(request)
    await put('crm_design_changes/new', { request: `Ring ${PHONE}` })
    await put('work_reports/new', { done: 'Met Asha Rao at the site' })
    expect((await run(request.id)).status).toBe('done')
    const shown = await call(erase.privacyRequestGet, ADMIN, { id: request.id })
    expect(shown.kept).toEqual(expect.arrayContaining(['crm_design_changes/new', 'work_reports/new']))
    for (const path of ['crm_design_changes/new', 'work_reports/new']) expect(shown.keptReasons[path]).toBeTruthy()
    expect((await read('crm_design_changes/new')).request).toBe(`Ring ${PHONE}`)
  })
  it('the repeating-task job on its own does make the task', async () => {
    await put('task_recurrences/r', recurrence({ title: 'Call Asha Rao', leadId: 'l1' }))
    expect(await runRecurrences(db, new Date('2026-12-01T06:00:00Z'))).toBe(1)
  })
  it.each([0, 20, 60, 120, 250, 500, 900, 1300])('the repeating-task job %i ms into a run leaves no new task with the name', async wait => {
    await put('task_recurrences/r', recurrence({ title: 'Call Asha Rao', notes: PHONE, leadId: 'l1' }))
    await put('task_recurrences/loose', recurrence({ title: `Ring Asha Rao ${PHONE}`, leadId: '' }))
    const request = await ask()
    await approve(request)
    const job = new Promise(done => setTimeout(done, wait)).then(() => runRecurrences(db, new Date('2026-12-01T06:00:00Z')))
    const [ran] = await Promise.allSettled([run(request.id), job])
    const status = (await read(`privacy_requests/${request.id}`)).status
    const left = (await db.collection('crm_tasks').get()).docs.filter(doc => /Asha|9876543210/.test(JSON.stringify(doc.data()))).map(doc => doc.id)
    // Either nothing is left, or the request says it is not finished.
    if (left.length) expect({ status, ran: ran.status, left }).not.toMatchObject({ status: 'done' })
  })
  it('the record of an edit made before the erase and delivered after it holds no name', async () => {
    const before = await read('crm_tasks/t1')
    await db.doc('crm_tasks/t1').update({ title: 'Asha Rao again', updatedBy: ADMIN })
    const after = await read('crm_tasks/t1')
    await erased()
    const [was, is] = await withoutErased(db, 't1', before, after)
    await recordTaskHistory(db, 't1', 'late', was, is, '2026-12-01')
    expect(JSON.stringify((await db.doc('crm_tasks/t1/history/late').get()).data() ?? {})).not.toContain('Asha')
  })
  it('what must be checked by hand can still be read once the erase is done', async () => {
    await put('crm_design_changes/x', { request: `Ring ${PHONE}` })
    const request = await ask()
    await approve(request)
    expect((await run(request.id)).status).toBe('done')
    expect(JSON.stringify(await read(`privacy_requests/${request.id}`))).toContain('crm_design_changes/x')
  })
})
