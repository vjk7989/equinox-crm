// The erase against a database holding every place a person turns up. Afterwards the whole database is searched, at every
// depth: what still shows their phone, email or name must be on the request's list of kept records.
import { initializeApp } from 'firebase-admin/app'
import { getFirestore, type CollectionReference } from 'firebase-admin/firestore'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

const live = !!process.env.FIRESTORE_EMULATOR_HOST
const PROJECT = 'demo-regal-park'
if (live) initializeApp({ projectId: PROJECT })

const erase = live ? await import('../src/privacy/erase') : (null as never)
const approvals = live ? await import('../src/crmApprovals') : (null as never)
const history = live ? await import('../src/tasks/history') : (null as never)

const db = live ? getFirestore() : (null as never)
const PHONE = '9876543210'
const EMAIL = 'asha@y.com'
const SECRETS = [PHONE, 'Asha', EMAIL]
const ADMIN = 'adm@x.com'
const SECOND = 'two@x.com'

const call = (fn: unknown, email: string, data: unknown) => (fn as { run: (request: unknown) => Promise<any> }).run({ auth: { uid: email, token: { email, email_verified: true } }, data })
const read = async (path: string) => (await db.doc(path).get()).data() as Record<string, any>
const put = (path: string, data: object) => db.doc(path).set(data)

// Kept on purpose without being listed one by one.
const OWN = ['wa_optouts', 'mail_optouts', 'partner_keys', 'privacy_log']
async function holding(collections?: CollectionReference[]): Promise<string[]> {
  const found: string[] = []
  for (const collection of collections ?? await db.listCollections()) {
    if (!collections && OWN.includes(collection.id)) continue
    // listDocuments also names a document that is gone but still has something under it.
    for (const ref of await collection.listDocuments()) {
      const text = JSON.stringify((await ref.get()).data() ?? {})
      if (SECRETS.some(secret => text.includes(secret))) found.push(ref.path)
      found.push(...await holding(await ref.listCollections()))
    }
  }
  return found.sort()
}

const booked = { bookingId: 'b1', customerId: 'c1' }
const words = `Asha Rao, ${PHONE}, ${EMAIL}`
// Listed as kept: path -> the record.
const KEPT: Record<string, object> = {
  'crm_customers/c1': { applicants: [{ name: 'Asha Rao', phone: PHONE, email: EMAIL }], phones: [PHONE] },
  'crm_bookings/b1': { customerId: 'c1', unitId: 'V1', status: 'cancelled' },
  'crm_design_changes/dc': { ...booked, request: words, requestedBy: EMAIL },
  'crm_service_requests/sr': { ...booked, description: words },
  'crm_service_requests/unlinked': { description: `Call ${PHONE}` },
  'crm_payments/p1': { ...booked, customer: 'Asha Rao', amount: 1 },
  'crm_receipts/r1': { ...booked, customer: 'Asha Rao' },
  'crm_demands/d1': { ...booked, name: 'Asha Rao', status: 'cancelled' },
  'crm_refunds/f1': { ...booked, reason: words },
  'crm_documents/doc1': { ...booked, name: 'Asha Rao' },
  'crm_bank_lines/matched': { match: 'crm_receipts/r1', narration: 'NEFT Asha Rao' },
  'crm_bank_lines/named': { match: null, narration: `UPI ${PHONE}@bank` },
  'crm_tasks/office': { title: `Ring Asha on ${PHONE}`, leadId: '' },
  'crm_tasks/old': { title: 'Ring back', leadId: '' },
  // A comment naming them on a task that is not theirs: the task is listed, the comment stays as written.
  'crm_tasks/said': { title: 'Door', leadId: '' },
  'approvals/refund': { type: 'refund', subjectId: 'f1', note: 'Asha Rao asked' },
  'approvals/named': { type: 'discount', subjectId: 'other', note: `for ${PHONE}` },
  'workflow_runs/w1': { title: `Handover for ${EMAIL}` },
  'unit_events/u1': { unitId: 'V1', reason: 'Asha Rao cancelled' },
  'attribution_log/at': { leadId: 'l1', reason: 'Asha walked in' },
  'work_reports/e@x.com_2026-12-01': { done: `Called ${PHONE}` },
  'shared_documents/leads': { doc: { added: [{ name: 'Asha Rao', phone: PHONE }] } },
  'notifications/only-named': { toEmail: ADMIN, leadId: '', title: `Ring ${PHONE}` },
}
// Erased, or cleared: what is under an erased task goes with it.
const ERASED: Record<string, object> = {
  'crm_leads/l1': { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, email: EMAIL, status: 'pre-fresh', execEmail: 'e@x.com' },
  'crm_tasks/t1': { title: 'Call Asha Rao', lead: 'Asha Rao', notes: PHONE, leadId: 'l1', status: 'Done' },
  'crm_tasks/t1/history/h1': { at: '2026-12-01', kind: 'updated', changes: { title: { from: 'Ring Asha', to: 'Call Asha Rao' }, notes: { from: null, to: PHONE }, status: { from: 'Open', to: 'Done' } } },
  'crm_tasks/t1/comments/m1': { text: `Asha says call ${PHONE}`, by: ADMIN },
  // Nothing personal on the task any more, only under it.
  'crm_tasks/t2': { title: '', leadId: 'l1' },
  'crm_tasks/t2/history/h1': { at: '2026-12-01', kind: 'updated', changes: { lead: { from: 'Asha Rao', to: '' } } },
  'notifications/customer': { toEmail: ADMIN, leadId: '', customerId: 'c1', title: 'Overdue payment: Asha Rao', body: 'Asha Rao owes' },
  'notifications/older': { toEmail: ADMIN, leadId: '', bookingId: 'b1', paymentId: 'p1', title: 'Overdue payment: Asha Rao' },
  'notifications/approval': { toEmail: ADMIN, leadId: '', approvalId: 'refund', title: 'Refund for Asha Rao' },
  'mail_outbox/staff': { leadId: '', customerId: 'c1', staff: true, to: ADMIN, subject: 'Overdue payment: Asha Rao', body: 'Asha Rao owes', status: 'sent' },
}
const UNDER_KEPT: Record<string, object> = {
  'crm_tasks/said/comments/m1': { text: `Asha Rao at ${PHONE}`, by: ADMIN },
  'crm_tasks/old/history/h1': { changes: { title: { from: `Ring ${PHONE}`, to: 'Ring back' } } },
}

async function approved() {
  const { id, approvalId } = await call(erase.privacyEraseRequest, ADMIN, { phone: PHONE, reason: 'asked by the person' })
  await call(approvals.crmApprovalDecide, SECOND, { id: approvalId, decision: 'approve', note: 'ok', listSeen: (await read(`privacy_requests/${id}`)).digest })
  return id as string
}

describe.skipIf(!live)('nothing an erase should answer for is left unsaid', () => {
  beforeAll(() => {
    if (!process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('demo project only')
  })
  beforeEach(async () => {
    await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
    for (const [email, role] of [[ADMIN, 'admin'], [SECOND, 'admin']]) await put(`allowlist/${email}`, { role })
    await put('shared_documents/access', { doc: { users: [ADMIN, SECOND].map(email => ({ email, name: email, roleId: 'admin', status: 'Active' })) } })
    for (const [path, data] of Object.entries({ ...KEPT, ...ERASED, ...UNDER_KEPT })) await put(path, data)
  })

  it('every place is erased or listed, after the task triggers have run', async () => {
    const id = await approved()
    const plan = (await read(`privacy_requests/${id}`)).plan
    expect(plan.kept).toEqual(expect.arrayContaining(Object.keys(KEPT)))
    const tasks = async () => new Map((await db.collection('crm_tasks').get()).docs.map(doc => [doc.id, doc]))
    const before = await tasks()
    expect((await call(erase.privacyEraseRun, ADMIN, { id })).status).toBe('done')
    for (const [taskId, after] of await tasks()) {
      await (history.taskHistory as unknown as { run: (event: unknown) => Promise<unknown> }).run({ id: `ev-${taskId}`, time: new Date().toISOString(), params: { taskId }, data: { before: before.get(taskId), after } })
    }
    const listed = plan.kept as string[]
    expect((await holding()).filter(path => !listed.includes(path.split('/').slice(0, 2).join('/')))).toEqual([])
    expect((await read('crm_tasks/t1/history/h1')).changes).toEqual({ status: { from: 'Open', to: 'Done' } })
    // An ordinary edit afterwards is recorded as before.
    const stamped = await db.doc('crm_tasks/t1').get()
    await db.doc('crm_tasks/t1').update({ title: 'Closed', updatedBy: ADMIN })
    await history.recordTaskHistory(db, 't1', 'later', stamped.data(), (await db.doc('crm_tasks/t1').get()).data(), new Date().toISOString())
    expect((await read('crm_tasks/t1/history/later')).changes.title).toEqual({ from: 'Erased', to: 'Closed' })
  })

  it('a run that stopped after the task and before what is under it finishes the job when run again', async () => {
    const id = await approved()
    // As the run leaves it when it dies there.
    await db.doc(`privacy_requests/${id}`).update({ status: 'running' })
    await db.doc('crm_tasks/t1').update({ title: 'Erased', lead: '', notes: '', updatedBy: 'system:erase', eraseMark: new Date().toISOString() })
    expect((await call(erase.privacyEraseRun, ADMIN, { id })).status).toBe('done')
    expect(JSON.stringify([await read('crm_tasks/t1/history/h1'), await read('crm_tasks/t1/comments/m1')])).not.toContain('Asha')
    expect((await call(erase.privacyEraseRun, ADMIN, { id })).status).toBe('done')
  })
})
