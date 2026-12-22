// R7.1 erase against the Firestore emulator: real transactions, the real lead triggers, and races. Run from sterlitee-demo:
//   npx firebase emulators:exec --only firestore --project demo-regal-park "npx vitest run --config vitest.emulator.config.mjs"
import { initializeApp } from 'firebase-admin/app'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const live = !!process.env.FIRESTORE_EMULATOR_HOST
const PROJECT = 'demo-regal-park'
if (live) initializeApp({ projectId: PROJECT })

const erase = live ? await import('../src/privacy/erase') : (null as never)
const person = live ? await import('../src/privacy/person') : (null as never)
const approvals = live ? await import('../src/crmApprovals') : (null as never)
const leadTriggers = live ? await import('../src/leadTriggers') : (null as never)
const notify = live ? await import('../src/notify') : (null as never)
const summary = live ? await import('../src/summary') : (null as never)
const verified = live ? await import('../src/partners/verified') : (null as never)
const waTriggers = live ? await import('../src/waTriggers') : (null as never)
const merge = live ? await import('../src/mergeLeads') : (null as never)

const db = live ? getFirestore() : (null as never)
const PHONE = '9876543210'
const SECRETS = [PHONE, 'Asha', 'asha@y.com']
const ADMIN = 'adm@x.com'
const SECOND = 'two@x.com'

const call = (fn: unknown, email: string, data: unknown) => (fn as { run: (request: unknown) => Promise<any> }).run({ auth: { uid: email, token: { email, email_verified: true } }, data })
const read = async (path: string) => (await db.doc(path).get()).data() as Record<string, any>
const put = (path: string, data: object) => db.doc(path).set(data)

// Every place a secret still shows, leaving out what is kept on purpose.
async function holding(): Promise<string[]> {
  const found: string[] = []
  for (const collection of await db.listCollections()) {
    if (['wa_optouts', 'mail_optouts', 'partner_keys', 'privacy_log'].includes(collection.id)) continue
    for (const row of (await collection.get()).docs) {
      const text = JSON.stringify(row.data())
      if (SECRETS.some(secret => text.includes(secret))) found.push(row.ref.path)
    }
  }
  return found.sort()
}

async function approved() {
  const { id, approvalId } = await call(erase.privacyEraseRequest, ADMIN, { phone: PHONE, reason: 'asked by the person' })
  await call(approvals.crmApprovalDecide, SECOND, { id: approvalId, decision: 'approve', note: 'ok', listSeen: (await read(`privacy_requests/${id}`)).digest })
  return id as string
}
const run = (id: string) => call(erase.privacyEraseRun, ADMIN, { id })

// Every trigger on crm_leads, with the snapshots a real write would carry.
async function fire(before: FirebaseFirestore.DocumentSnapshot, after: FirebaseFirestore.DocumentSnapshot, id = 'l1') {
  const event = { id: `e-${Math.random()}`, time: new Date().toISOString(), params: { leadId: id, id }, data: { before, after } }
  for (const trigger of [leadTriggers.leadStatusTriggers, notify.notifyLeadAssigned, summary.summaryOnLead, verified.leadPartnerRecord, waTriggers.waTriggerLeadStatus]) {
    await (trigger as unknown as { run: (event: unknown) => Promise<unknown> }).run(event)
  }
}
const snap = (id = 'l1') => db.doc(`crm_leads/${id}`).get()

// Runs `during` once, at the moment the erase opens its first transaction (after every check) or just after it commits.
function atFirstChunk(when: 'before' | 'after', during: () => Promise<unknown>) {
  const original = db.runTransaction.bind(db)
  let done = false
  vi.spyOn(db, 'runTransaction').mockImplementation((async (work: never, options: never) => {
    const mine = !done
    done = true
    if (mine && when === 'before') await during()
    const out = await original(work, options)
    if (mine && when === 'after') await during()
    return out
  }) as never)
}

describe.skipIf(!live)('privacy erase on the emulator', () => {
  beforeAll(() => {
    if (!process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('demo project only')
  })
  afterEach(() => vi.restoreAllMocks())
  beforeEach(async () => {
    await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
    for (const [email, role] of [[ADMIN, 'admin'], [SECOND, 'admin']]) await put(`allowlist/${email}`, { role })
    await put('shared_documents/access', { doc: { users: [ADMIN, SECOND].map(email => ({ email, name: email, roleId: 'admin', status: 'Active' })) } })
    await put('crm_leads/l1', { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, email: 'asha@y.com', city: 'Pune', status: 'pre-fresh', exec: 'E', execEmail: 'e@x.com', config: '3BHK', created: Timestamp.fromDate(new Date('2026-01-01')), updatedBy: ADMIN })
    await put('lead_activities/a1', { lead_id: 'l1', body: 'Asha wants a villa', kind: 'note' })
    await put(`partner_keys/phone-${PHONE}`, { phoneKey: PHONE })
  })

  describe('lead triggers', () => {
    it('neither restore nor record what an erase takes out', async () => {
      const id = await approved()
      const before = await snap()
      expect((await run(id)).status).toBe('done')
      const after = await snap()
      await fire(before, after)
      expect(await holding()).toEqual([])
      expect(after.data()).toMatchObject({ name: 'Erased', phone: '' })
      expect(await read('crm_leads/l1')).toMatchObject({ name: 'Erased', phone: '', email: '' })
    })

    it('control: the same triggers do record an ordinary edit', async () => {
      const before = await snap()
      await db.doc('crm_leads/l1').update({ city: 'Goa', updatedBy: ADMIN })
      await fire(before, await snap())
      const history = (await db.collection('lead_activities').get()).docs.filter(row => row.id.startsWith('hc-'))
      expect(history.length).toBeGreaterThan(0)
    })

    // A trigger can run well after its write. Here the event of an earlier edit arrives once the erase is done.
    it('do not bring details back when the event of an earlier edit arrives after the erase', async () => {
      const before = await snap()
      await db.doc('crm_leads/l1').update({ name: 'Asha R', phone: '9000000009', updatedBy: ADMIN })
      const after = await snap()
      await db.doc('crm_leads/l1').update({ name: 'Asha Rao', phone: PHONE, updatedBy: ADMIN })
      expect((await run(await approved())).status).toBe('done')
      await fire(before, after)
      expect(await holding()).toEqual([])
    })
  })

  describe('an edit racing the erase', () => {
    it('a detail typed again while it runs sends the request back for approval', async () => {
      const id = await approved()
      atFirstChunk('after', () => db.doc('crm_leads/l1').update({ phone: PHONE, remarks: 'Asha called again' }))
      const out = await run(id)
      expect(out.status).toBe('pending')
      expect(out.approvalId).toBeTruthy()
    })

    it('is never reported done while details remain, whoever wins', async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await put('crm_leads/l1', { name: 'Asha Rao', phone: PHONE, status: 'pre-fresh' })
        await put('lead_activities/a1', { lead_id: 'l1', body: 'Asha wants a villa', kind: 'note' })
        const id = await approved()
        const [out] = await Promise.all([run(id).catch(error => ({ status: error.code })), db.doc('crm_leads/l1').update({ remarks: 'note', city: 'Goa' })])
        if (out.status === 'done') expect(await holding()).toEqual([])
        else expect(['pending', 'failed-precondition', 'aborted']).toContain(out.status)
      }
    })
  })

  describe('a merge racing the erase', () => {
    const other = () => put('crm_leads/l2', { name: 'A. R.', phone: '9111111111', phoneKey: '9111111111', email: '', status: 'pre-fresh', exec: 'E', execEmail: 'e@x.com', created: Timestamp.now() })

    it('a merge after the approval makes it stale, and nothing is changed', async () => {
      await other()
      const id = await approved()
      await merge.runMerge(db, 'l2', 'l1', ADMIN)
      await expect(run(id)).rejects.toMatchObject({ code: 'failed-precondition' })
      expect(await read(`privacy_requests/${id}`)).toMatchObject({ status: 'stale' })
    })

    it('a merge during the run is not reported done with details left on the surviving lead', async () => {
      await other()
      const id = await approved()
      atFirstChunk('before', () => merge.runMerge(db, 'l2', 'l1', ADMIN))
      const out = await run(id).catch(error => ({ status: error.code }))
      console.log('MERGE-DURING', JSON.stringify(out), JSON.stringify(await holding()))
      if (out.status === 'done') expect(await holding()).toEqual([])
    })

    it('a lead merged away before the request takes its history with it', async () => {
      await other()
      await merge.runMerge(db, 'l2', 'l1', ADMIN)
      expect((await run(await approved())).status).toBe('done')
      expect(await holding()).toEqual([])
    })
  })

  describe('a survivor that is someone else', () => {
    const theirs = (id: string, extra: object = {}) => put(`crm_leads/${id}`, { name: 'Ravi Kumar', phone: '9111111111', phoneKey: '9111111111', email: '', city: '', remarks: 'wants a corner plot', status: 'pre-fresh', exec: 'E', execEmail: 'e@x.com', created: Timestamp.now(), ...extra })
    const own = async (id: string) => {
      await put('lead_activities/r1', { lead_id: id, body: 'Ravi asked for a price', kind: 'note', at: '2026-01-05T00:00:00.000Z' })
      await put('crm_tasks/rt', { leadId: id, title: 'Call Ravi', status: 'Open' })
      await put('crm_visits/rv', { leadId: id, lead: 'Ravi Kumar', feedback: 'liked it', phone: '9111111111' })
      await put('crm_deals/rd', { leadId: id, customer: 'Ravi Kumar', phone: '9111111111' })
    }
    const untouched = async (id: string) => {
      expect(await read(`crm_leads/${id}`)).toMatchObject({ name: 'Ravi Kumar', phone: '9111111111', remarks: 'wants a corner plot' })
      expect((await read(`crm_leads/${id}`)).erasedAt).toBeUndefined()
      expect((await read('lead_activities/r1')).body).toBe('Ravi asked for a price')
      expect((await read('crm_tasks/rt')).title).toBe('Call Ravi')
      expect((await read('crm_visits/rv')).feedback).toBe('liked it')
      expect((await read('crm_deals/rd')).customer).toBe('Ravi Kumar')
    }

    it('loses only what the person brought, through every merge', async () => {
      await theirs('l2', { name: 'Mina Das', phone: '9222222222', phoneKey: '9222222222', remarks: '' })
      await theirs('l3')
      await own('l3')
      await put('crm_tasks/at', { leadId: 'l1', title: 'Send the villa plan', status: 'Open' })
      await merge.runMerge(db, 'l2', 'l1', ADMIN)
      await merge.runMerge(db, 'l3', 'l2', ADMIN)
      expect((await run(await approved())).status).toBe('done')
      expect(await holding()).toEqual([])
      expect((await read('crm_tasks/at')).title).toBe('Erased')
      expect(await read('crm_leads/l3')).toMatchObject({ email: '', city: '' })
      await untouched('l3')
    })

    it('lists what an older merge left that could be either, and is not done', async () => {
      await theirs('l3', { city: 'Pune' })
      await own('l3')
      await put('crm_leads/l1', { ...await read('crm_leads/l1'), mergedInto: 'l3', mergedAt: '2026-06-01T00:00:00.000Z', archived: true })
      await put('lead_activities/old', { lead_id: 'l3', body: 'wants a loan', kind: 'note', at: '2026-01-01T00:00:00.000Z' })
      const id = await approved()
      expect(await run(id)).toMatchObject({ status: 'incomplete' })
      expect((await read(`privacy_requests/${id}`)).unresolved).toHaveProperty('lead_activities/old')
      expect((await read(`privacy_requests/${id}`)).unresolved).toHaveProperty('crm_leads/l3')
      expect((await read('lead_activities/old')).body).toBe('wants a loan')
      expect((await read('crm_leads/l3')).city).toBe('Pune')
      expect((await read('crm_leads/l1')).name).toBe('Erased')
    })

    it('is not done when the survivor has the same name and another number', async () => {
      await theirs('l3', { name: 'Asha Rao' })
      await merge.runMerge(db, 'l3', 'l1', ADMIN)
      const id = await approved()
      expect(await run(id)).toMatchObject({ status: 'incomplete' })
      expect((await read(`privacy_requests/${id}`)).unresolved).toHaveProperty('crm_leads/l3')
      expect((await read('crm_leads/l3')).phone).toBe('9111111111')
      expect((await read('crm_leads/l3')).email).toBe('')
      expect((await read('lead_activities/a1')).body).toBe('')
    })

    it('erases a lead merged into theirs when its name or email matches', async () => {
      await theirs('l2', { name: 'Asha Rao', remarks: 'Asha again' })
      await theirs('l3', { name: 'A. R.', phone: '9333333333', phoneKey: '9333333333', email: 'asha@y.com' })
      await merge.runMerge(db, 'l1', 'l2', ADMIN)
      await merge.runMerge(db, 'l1', 'l3', ADMIN)
      expect((await run(await approved())).status).toBe('done')
      for (const id of ['l2', 'l3']) expect((await read(`crm_leads/${id}`)).name).toBe('Erased')
    })

    it('keeps and lists a lead merged into theirs that is someone else, with what it brought', async () => {
      await theirs('l3')
      await own('l3')
      await merge.runMerge(db, 'l1', 'l3', ADMIN)
      const id = await approved()
      expect(await run(id)).toMatchObject({ status: 'incomplete' })
      const { unresolved } = await read(`privacy_requests/${id}`)
      expect(unresolved['crm_leads/l3']).toContain('do not show it is theirs')
      expect(unresolved).toHaveProperty('lead_activities/r1')
      await untouched('l3')
      expect((await read('crm_leads/l1')).name).toBe('Erased')
    })

    it('does not hang on a loop or a missing lead', async () => {
      await theirs('l3', { mergedInto: 'l1' })
      await db.doc('crm_leads/l1').update({ mergedInto: 'l3' })
      // The loop also makes l3 a stranger merged into theirs, so it is listed.
      expect((await run(await approved())).status).toBe('incomplete')
      await db.doc('crm_leads/l3').update({ mergedInto: '' })
      await db.doc('crm_leads/l1').update({ mergedInto: 'gone', name: 'Asha Rao', phone: PHONE })
      expect((await run(await approved())).status).toBe('done')
    })
  })

  describe('saving the privacy settings', () => {
    it('changes only the privacy page list in the CRM settings', async () => {
      await put('shared_documents/crm_settings', { doc: { version: 1, permissions: { financeRoles: ['accounts'] }, security: { teamOnlyRoles: ['manager'] } } })
      const { version } = await call(person.privacySettingsGet, ADMIN, {})
      await call(person.privacySettingsSave, ADMIN, { version, roles: ['manager'] })
      expect((await read('shared_documents/crm_settings')).doc).toEqual({ version: 1, permissions: { financeRoles: ['accounts'], privacyRoles: ['manager'] }, security: { teamOnlyRoles: ['manager'] } })
    })
  })

  describe('a booking racing the erase', () => {
    const deal = () => put('crm_deals/D1', { leadId: 'l1', customer: 'Asha Rao', phone: PHONE, stage: 'Token Paid', execEmail: 'e@x.com' })
    const book = () => put('crm_bookings/B-D1', { dealId: 'D1', customerId: 'C-D1', status: 'provisional' })

    it('a booking made after the approval stops the run before anything changes', async () => {
      await deal()
      const id = await approved()
      await book()
      await expect(run(id)).rejects.toThrow(/open booking/)
      expect((await read('crm_deals/D1')).customer).toBe('Asha Rao')
    })

    it('a booking made while it runs stops it, and the request says so', async () => {
      await deal()
      const id = await approved()
      atFirstChunk('before', book)
      expect(await run(id)).toMatchObject({ status: 'stopped' })
      expect(await read(`privacy_requests/${id}`)).toMatchObject({ status: 'stopped', stoppedWhy: expect.stringContaining('booking') })
      expect((await read('crm_deals/D1')).customer).toBe('Asha Rao')
      expect((await read('crm_leads/l1')).name).toBe('Asha Rao')
    })

    it('keeps what was not reached, and asks again once the booking is closed', async () => {
      await deal()
      const batch = db.batch()
      for (let at = 100; at < 250; at += 1) batch.set(db.doc(`lead_activities/n${at}`), { lead_id: 'l1', body: 'Asha note', kind: 'note' })
      await batch.commit()
      const id = await approved()
      atFirstChunk('after', book)
      expect(await run(id)).toMatchObject({ status: 'stopped' })
      // The first hundred were written before the booking existed; everything after it is kept.
      expect((await read('crm_deals/D1')).customer).toBe('Erased')
      expect((await read('lead_activities/n249')).body).toBe('Asha note')
      await expect(run(id)).rejects.toThrow(/open booking/)
      await db.doc('crm_bookings/B-D1').update({ status: 'cancelled' })
      expect(await run(id)).toMatchObject({ status: 'pending' })
    })
  })

  it('two WhatsApp messages at once from a number staff changed make one new lead', async () => {
    const { ingestInbound } = await import('../src/waInbound')
    await put('shared_documents/crm_settings', { doc: { whatsapp: { inbound: { createLeadsFromUnknown: true } } } })
    const from = (id: string) => ingestInbound(db, { id, from: '919000000001', type: 'text', text: { body: 'hello' }, timestamp: '1798000000' }, '')
    await from('wamid-1')
    const first = (await read('wa_messages/wamid-1')).leadId as string
    await db.doc(`crm_leads/${first}`).update({ phone: '+919000000002', phoneKey: '9000000002' })
    await Promise.all([from('wamid-2'), from('wamid-3'), from('wamid-2')])
    expect([(await read('wa_messages/wamid-2')).leadId, (await read('wa_messages/wamid-3')).leadId]).toEqual([`${first}-2`, `${first}-2`])
    expect((await db.collection('crm_leads').where('phoneKey', '==', '9000000001').get()).size).toBe(1)
    expect((await db.collection('lead_activities').where('kind', '==', 'note').where('lead_id', '==', `${first}-2`).get()).size).toBe(1)
  })
})
