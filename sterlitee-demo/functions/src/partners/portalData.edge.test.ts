import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'
import { NOW, all, docs, row, send, session } from './portalKit.testutil'

vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => (await import('./portalKit.testutil')).firestoreMock)
const { partnerPortalData, partnerPortalRegister, partnerPortalClaim } = await import('./portal')

const PHONE = '+91 98765 00001'
let asha: ReturnType<typeof session>
let ravi: ReturnType<typeof session>
let agency: ReturnType<typeof session>
const signIn = async (partnerId: string, username: string) => {
  const { uid } = await kit.auth.createUser({ email: `p-${username}@partner-login.sterlitee.invalid`, password: 'x' })
  await kit.auth.setCustomUserClaims(uid, { portalPartnerId: partnerId, passwordOnly: true, mustChangePassword: false })
  docs.set(`partner_logins/${uid}`, { partnerId, username, name: username, active: true, sessionsAfter: 0 })
  return session(uid)
}
const view = (who = asha) => send(partnerPortalData, who)
const register = (who: typeof asha, patch: object = {}) => send(partnerPortalRegister, who, { name: 'Kiran', phone: PHONE, ...patch })
const keys = (value: object) => Object.keys(value).sort()

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  kit.start()
  docs.set('shared_documents/lead_settings', { doc: { statuses: [{ id: 'st1', label: 'Site visit' }] } })
  asha = await signIn('c-aaa111', 'asha')
  ravi = await signIn('c-bbb222', 'ravi')
  agency = await signIn('ag-1', 'agency')
})
afterEach(() => { vi.useRealTimers() })

describe('a registered customer', () => {
  const SECRETS = { notes: 'SECRET-note', remarks: 'SECRET-remark', exec: 'SECRET-exec', execEmail: 'secret@sterlitee.com', assignedTo: 'secret@sterlitee.com', altPhone: '9123456789', budget: 77_777_777 }
  let leadId = ''
  beforeEach(async () => {
    await register(asha)
    leadId = String(all('crm_leads')[0].id)
    Object.assign(row(`crm_leads/${leadId}`), { ...SECRETS, status: 'st1' })
    docs.set('crm_visits/V1', { leadId, when: '2026-12-24', status: 'x', notes: 'SECRET-visit', execEmail: 'secret@sterlitee.com' })
    docs.set('crm_visits/V2', { leadId: 'someone-else', when: '2026-12-25', status: 'x' })
    docs.set('crm_deals/D1', { leadId, notes: 'SECRET-deal' })
    docs.set('crm_bookings/B1', { dealId: 'D1', notes: 'SECRET-booking', agreedValuePaise: 987_654_321 })
    docs.set('crm_commissions/C1', { partnerId: 'c-aaa111', bookingId: 'B1', kind: 'accrual', status: 'accrued', accruedPaise: 500, disputed: true, disputeReason: 'SECRET-dispute', holdReason: 'SECRET-hold', createdBy: 'secret@sterlitee.com' })
  })

  it('comes with these fields and no others', async () => {
    const out = await view()
    expect(keys(out)).toEqual(['commissions', 'partner', 'registrations', 'security', 'visits'])
    expect(keys(out.partner)).toEqual(['kind', 'name'])
    expect(keys(out.registrations[0])).toEqual(['customerName', 'id', 'phone', 'project', 'protectedUntil', 'stage', 'status', 'submittedAt'])
    expect(out.visits).toEqual([{ customerName: 'Kiran', when: '2026-12-24', status: 'x' }])
    expect(out.commissions).toEqual([{ id: 'C1', customerName: 'Kiran', kind: 'accrual', status: 'accrued', amountPaise: 500, accruedOn: '', paidOn: '', disputed: true }])
    expect(out.registrations[0].stage).toBe('Site visit')
    const text = JSON.stringify(out)
    for (const secret of ['SECRET', 'secret@', '9123456789', '77777777', '987654321', leadId, 'c-bbb222']) expect(text).not.toContain(secret)
  })

  it('is not in another partner\'s portal', async () => {
    expect(await view(ravi)).toMatchObject({ registrations: [], visits: [], commissions: [] })
  })

  const gone: [string, () => void][] = [
    ['moved to another partner', () => void docs.set(`lead_partners/${leadId}`, { partner: 'c-bbb222', how: 'request' })],
    ['moved by another partner\'s name', () => void docs.set(`lead_partners/${leadId}`, { partner: ' C-BBB222   realty ' })],
    ['typed over as free text, without a record', () => { docs.delete(`lead_partners/${leadId}`); row(`crm_leads/${leadId}`).partner = 'Some Other Broker' }],
    ['waiting for approval', () => void docs.set(`lead_partners/${leadId}`, { partner: '', how: 'first-set-pending' })],
    ['archived', () => { row(`crm_leads/${leadId}`).archived = true }],
    ['merged', () => { row(`crm_leads/${leadId}`).mergedInto = 'L-KEPT'; docs.set('crm_leads/L-KEPT', { name: 'KEPT-NAME', status: 'st1', partner: 'c-bbb222' }) }],
    ['deleted', () => void docs.delete(`crm_leads/${leadId}`)],
  ]
  it.each(gone)('shows no stage or visit once the lead is %s', async (_name, change) => {
    change()
    const out = await view()
    expect(out.registrations).toMatchObject([{ customerName: 'Kiran', stage: '' }])
    expect(out.visits).toEqual([])
    expect(JSON.stringify(out)).not.toMatch(/c-bbb222|KEPT|Other Broker|Site visit/i)
    expect((await view(ravi)).registrations).toEqual([])
  })

  it('stays when an older lead holds the partner\'s name in another case or spacing', async () => {
    docs.delete(`lead_partners/${leadId}`)
    row(`crm_leads/${leadId}`).partner = '  C-AAA111   REALTY '
    expect((await view()).registrations[0].stage).toBe('Site visit')
  })

  it('has the full number by default and a server-masked one when the admin hides it', async () => {
    expect((await view()).registrations[0].phone).toBe(PHONE)
    kit.settings({ partners: { maskPortalPhones: true } })
    const text = JSON.stringify(await view())
    expect(text).toContain('91xxxxxxxx01')
    expect(text).not.toMatch(/98765|00001/)
  })
})

describe('commissions kept under a name', () => {
  beforeEach(() => void docs.set('crm_commissions/C9', { partnerId: 'c-aaa111 Realty', kind: 'accrual', status: 'paid', accruedPaise: 900 }))
  it('are shown to the only partner with that name', async () => {
    expect((await view()).commissions).toHaveLength(1)
    expect((await view(ravi)).commissions).toEqual([])
  })
  it('are shown to nobody once two partners share it, archived ones included', async () => {
    kit.partner('c-bbb222', { name: ' C-AAA111  realty ' })
    kit.partner('c-aaa111', { name: 'c-aaa111 Realty' })
    for (const who of [asha, ravi]) expect((await view(who)).commissions).toEqual([])
    kit.partner('c-bbb222', { name: 'c-bbb222 Realty' })
    kit.partner('cp-old', { name: 'c-aaa111 realty', archived: true })
    expect((await view()).commissions).toEqual([])
  })
  it('a commission on a customer the partner never registered carries no name', async () => {
    docs.set('crm_leads/L7', { name: 'Hidden Buyer' })
    docs.set('crm_deals/D7', { leadId: 'L7' })
    docs.set('crm_bookings/B7', { dealId: 'D7', buyerName: 'Hidden Buyer' })
    row('crm_commissions/C9').bookingId = 'B7'
    const out = await view()
    expect(out.commissions).toMatchObject([{ customerName: '' }])
    expect(JSON.stringify(out)).not.toContain('Hidden Buyer')
  })
})

describe('registering a customer someone else has', () => {
  it('says only that it is registered, and since when', async () => {
    await register(asha)
    const out = await register(ravi)
    expect(out).toEqual({ status: 'already-registered', registeredOn: '2026-12-22' })
    const portal = await view(ravi)
    expect(portal.registrations).toMatchObject([{ status: 'already-registered', protectedUntil: '', stage: '' }])
    expect(JSON.stringify(portal)).not.toMatch(/c-aaa111|L-CP-/)
  })
  it('says the same for a company lead', async () => {
    docs.set('crm_leads/L1', { name: 'Kiran S', phone: '9876500001', phoneKey: '9876500001', execEmail: 'secret@sterlitee.com', status: 'st1', firstSourceAt: '2026-11-01T05:00:00Z' })
    expect(keys(await register(asha))).toEqual(['registeredOn', 'status'])
    const text = JSON.stringify(await view())
    expect(text).not.toMatch(/Kiran S|secret@|Site visit|"L1"/)
  })
  it('errors name nobody and repeat no input', async () => {
    await register(asha)
    docs.set('agency_contracts/K2', { partnerId: 'ag-2', title: 'SECRET' })
    const claim = { invoiceNo: 'A1', invoiceDate: '2026-12-01', amountPaise: 100 }
    const failures = [
      register(ravi, { phone: '98765' }), register(ravi, { name: '' }), register(ravi, { name: 'N'.repeat(121) }), register(agency), send(partnerPortalClaim, asha, claim),
      send(partnerPortalClaim, agency, { ...claim, contractId: 'K2' }), send(partnerPortalClaim, agency, { ...claim, contractId: 'missing' }), send(partnerPortalClaim, agency, { ...claim, amountPaise: 0 }),
    ]
    const errors = (await Promise.allSettled(failures)).map(item => (item as PromiseRejectedResult).reason)
    expect(errors.every(error => ['invalid-argument', 'failed-precondition', 'not-found'].includes(error?.code))).toBe(true)
    expect(errors[5].message).toBe(errors[6].message)
    expect(errors.map(error => error.message).join()).not.toMatch(/c-aaa111|ag-2|SECRET|98765|sterlitee/)
  })
})

describe('an agency', () => {
  it('sees its own contracts, targets and claims without staff details', async () => {
    docs.set('agency_contracts/K1', { partnerId: 'ag-1', title: 'Retainer', from: '2026-01-01', to: '', amountPaise: 1, terms: 't', status: 'active', updatedBy: 'secret@sterlitee.com' })
    docs.set('agency_contracts/K2', { partnerId: 'ag-2', title: 'OTHER' })
    docs.set('agency_targets/ag-2_2026-12', { partnerId: 'ag-2', month: '2026-12', leads: 9 })
    docs.set('agency_claims/A1', { partnerId: 'ag-1', kind: 'invoice', invoiceNo: 'I1', amountPaise: 5, status: 'billed', billId: 'B1', by: 'secret@sterlitee.com', rejectedBy: 'secret@sterlitee.com' })
    docs.set('agency_claims/A2', { partnerId: 'ag-2', invoiceNo: 'OTHER' })
    docs.set('crm_bills/B1', { status: 'pending-approval', paidPaise: 0, createdBy: 'secret@sterlitee.com', overBudget: { budgetPaise: 424_242 }, number: 'SECRET-1' })
    const out = await view(agency)
    expect(keys(out)).toEqual(['claims', 'contracts', 'partner', 'security', 'targets'])
    expect(keys(out.claims[0])).toEqual(['amountPaise', 'billStatus', 'description', 'id', 'invoiceDate', 'invoiceNo', 'kind', 'paidPaise', 'reason', 'status'])
    expect([out.claims.length, out.contracts.length, out.targets.length]).toEqual([1, 1, 0])
    expect(JSON.stringify(out)).not.toMatch(/secret|OTHER|424242|ag-2/i)
  })
})

describe('partner_access_log', () => {
  const claim = { invoiceNo: 'A1', invoiceDate: '2026-12-01', amountPaise: 100 }
  it('has one row for each view, registration and claim, without the customer', async () => {
    await view()
    await register(asha)
    await send(partnerPortalClaim, agency, claim)
    const rows = all('partner_access_log')
    expect(rows.map(item => [item.username, item.action])).toEqual([['asha', 'view'], ['asha', 'register'], ['agency', 'claim']])
    for (const item of rows) expect(keys(item)).toEqual(['action', 'at', 'created', 'partnerId', 'uid', 'username'])
    expect(JSON.stringify(rows)).not.toMatch(/98765|Kiran/)
  })
  it('stays one row when the registration has to be retried', async () => {
    kit.hooks.beforeCommit = () => void docs.set('shared_documents/crm_settings', { doc: {}, touched: true })
    await register(asha)
    expect(kit.hooks.retries).toBe(1)
    expect(all('partner_access_log')).toHaveLength(1)
  })
  it('when it cannot be written nothing is served or stored', async () => {
    const attempts = [() => view(), () => register(asha), () => send(partnerPortalClaim, agency, claim)]
    for (const attempt of attempts) {
      kit.before.push({ on: 'create partner_access_log', run: () => { throw new Error('unavailable') } })
      await expect(attempt()).rejects.toThrow()
    }
    for (const name of ['partner_access_log', 'partner_registrations', 'crm_leads', 'agency_claims']) expect(all(name)).toEqual([])
  })
})
