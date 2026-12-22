import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

const auth = vi.hoisted(() => {
  const users = new Map<string, Record<string, any>>()
  let next = 0
  const patch = (uid: string, data: object) => void users.set(uid, { ...users.get(uid), ...data })
  return {
    users,
    createUser: vi.fn(async (data: object) => { const uid = `u${++next}`; users.set(uid, { ...data, disabled: false, revoked: 0 }); return { uid } }),
    setCustomUserClaims: vi.fn(async (uid: string, claims: object) => patch(uid, { claims })),
    updateUser: vi.fn(async (uid: string, data: object) => patch(uid, data)),
    revokeRefreshTokens: vi.fn(async (uid: string) => patch(uid, { revoked: users.get(uid)!.revoked + 1 })),
    deleteUser: vi.fn(async (uid: string) => void users.delete(uid)),
    reset: () => { users.clear(); next = 0 },
  }
})
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => { const handler = (b ?? a) as object; return Object.assign(handler, { run: handler }) } }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_p: unknown, h: unknown) => h, onDocumentUpdated: (_p: unknown, h: unknown) => h }))

const { partnerLoginCreate, partnerLoginReset, partnerLoginSetActive } = await import('./logins')
const { partnerPortalData, partnerPortalRegister, partnerPortalClaim } = await import('./portal')
const agency = await import('./agency')
const { partnerArchive } = await import('./partners')
const { onLeadWritten, recordLeadPartner } = await import('./verified')
const { planMerge } = await import('../crm/mergeLib')
const { registerCustomer } = await import('./registrations')
const { attributionRequest } = await import('./attribution')
const { syncBookingCommission } = await import('../finance/commissions')
const { crmApprovalDecide } = await import('../crmApprovals')
const { requireActor, assertAdmin } = await import('../hr/auth')

type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const all = (name: string) => [...fake.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value)
const db = fake.db
const NOW = new Date('2026-12-22T05:00:00Z')
const PASSWORD = 'twelve-characters'
const partner = (id: string, patch = {}) => fake.docs.set(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1, ...patch })
const crmSettings = (extra = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { lists: { channelPartners: [{ id: 'c-aaa111', label: 'c-aaa111 Realty', active: true }, { id: 'c-bbb222', label: 'c-bbb222 Realty', active: true }] }, ...extra } })

const login = async (partnerId: string, username: string) => (await call(partnerLoginCreate, 'acc@x.com', { partnerId, username, name: 'Asha', tempPassword: PASSWORD })).uid as string
const as = (uid: string, data: unknown = {}, token: object = {}) => ({ auth: { uid, token: { ...auth.users.get(uid)!.claims, mustChangePassword: false, auth_time: NOW.getTime() / 1000, firebase: { sign_in_provider: 'custom' }, ...token } }, data })
const view = (uid: string, token?: object) => (partnerPortalData as unknown as Fn)(as(uid, {}, token))

beforeEach(() => {
  fake.reset()
  auth.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  crmSettings()
  partner('c-aaa111')
  partner('c-bbb222')
  partner('ag1', { kind: 'agency', listItemId: '', vendorId: 'V1' })
})

describe('partner logins', () => {
  it('creates a claim-only account with a temporary password that Auth alone holds', async () => {
    const uid = await login('c-aaa111', 'Asha.K')
    expect(auth.users.get(uid)).toMatchObject({ claims: { portalPartnerId: 'c-aaa111', passwordOnly: true, mustChangePassword: true } })
    expect(auth.users.get(uid)!.email).toMatch(/@partner-login\.sterlitee\.invalid$/)
    expect(row('usernames/asha.k')).toMatchObject({ uid, partnerId: 'c-aaa111', email: auth.users.get(uid)!.email })
    expect(JSON.stringify([...fake.docs])).not.toContain(PASSWORD)
    await expect(login('c-bbb222', 'asha.k')).rejects.toMatchObject({ code: 'already-exists' })
  })

  it('refuses a short password, a bad username, a waiting partner and other roles', async () => {
    const data = { partnerId: 'c-aaa111', username: 'asha', name: 'A', tempPassword: PASSWORD }
    for (const bad of [{ tempPassword: 'elevenchars' }, { username: '__x__' }, { username: 'a b' }]) await expect(call(partnerLoginCreate, 'acc@x.com', { ...data, ...bad })).rejects.toMatchObject({ code: 'invalid-argument' })
    partner('new1', { status: 'pending' })
    await expect(call(partnerLoginCreate, 'acc@x.com', { ...data, partnerId: 'new1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call(partnerLoginCreate, 'exe@x.com', data)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('is refused by the staff gates even for an invited email', async () => {
    const token = { email: 'adm@x.com', email_verified: true, portalPartnerId: 'c-aaa111' }
    await expect(requireActor(db, { auth: { uid: 'x', token } } as never)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(assertAdmin(db, { auth: { uid: 'x', token } } as never)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('ends at once on disable, reset and archive, whatever the token says', async () => {
    const uid = await login('c-aaa111', 'asha')
    const other = await login('c-aaa111', 'ravi')
    await expect(view(uid)).resolves.toBeTruthy()
    await expect(view(uid, { mustChangePassword: true })).rejects.toMatchObject({ code: 'failed-precondition' })
    vi.setSystemTime(new Date(NOW.getTime() + 60_000))
    await call(partnerLoginReset, 'acc@x.com', { uid, tempPassword: PASSWORD })
    await expect(view(uid)).rejects.toMatchObject({ code: 'unauthenticated' })
    // A sign-in in the second after the reset.
    await expect(view(uid, { auth_time: Date.now() / 1000 + 1 })).resolves.toBeTruthy()
    await call(partnerLoginSetActive, 'acc@x.com', { uid, active: false })
    await expect(view(uid, { auth_time: Date.now() / 1000 })).rejects.toMatchObject({ code: 'unauthenticated' })
    await call(partnerArchive, 'acc@x.com', { id: 'c-aaa111', version: 1 })
    await expect(view(other, { auth_time: Date.now() / 1000 })).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(auth.users.get(other)).toMatchObject({ disabled: true, revoked: 1 })
    await expect(call(partnerLoginSetActive, 'acc@x.com', { uid: other, active: true })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('refuses staff, buyers and Google tokens at the portal', async () => {
    const uid = await login('c-aaa111', 'asha')
    for (const token of [{ portalPartnerId: undefined }, { portalCustomerId: 'C1' }, { firebase: { sign_in_provider: 'google.com' } }]) await expect(view(uid, token)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(view(uid, { portalPartnerId: 'c-bbb222' })).rejects.toMatchObject({ code: 'unauthenticated' })
  })
})

describe('partner portal', () => {
  it('shows only its own customers, masked, without staff notes, and logs the view', async () => {
    crmSettings({ partners: { maskPortalPhones: true } })
    const mine = await login('c-aaa111', 'asha')
    const theirs = await login('c-bbb222', 'ravi')
    const registered = await (partnerPortalRegister as unknown as Fn)(as(mine, { name: 'Kiran', phone: '9876500001' }))
    expect(registered).toMatchObject({ status: 'registered' })
    await expect((partnerPortalRegister as unknown as Fn)(as(theirs, { name: 'K', phone: '9876500001' }))).resolves.toEqual({ status: 'already-registered', registeredOn: '2026-12-22' })
    const leadId = all('crm_leads')[0].id
    Object.assign(row(`crm_leads/${leadId}`), { status: 'hot', remarks: 'SECRET' })
    fake.docs.set('shared_documents/lead_settings', { doc: { statuses: [{ id: 'hot', label: 'Hot lead' }] } })
    fake.docs.set('crm_visits/V1', { leadId, when: '2026-12-24T05:00:00Z', status: 'Scheduled', feedback: 'SECRET' })
    fake.docs.set('crm_deals/D1', { leadId })
    fake.docs.set('crm_bookings/B1', { dealId: 'D1' })
    fake.docs.set('crm_commissions/C-B1', { bookingId: 'B1', partnerId: 'c-aaa111', kind: 'accrual', status: 'accrued', accruedPaise: 500, disputed: true, disputeReason: 'SECRET' })
    fake.docs.set('crm_commissions/C-B2', { bookingId: 'B2', partnerId: 'c-bbb222', kind: 'accrual', status: 'accrued', accruedPaise: 900 })

    const out = await view(mine)
    expect(out.registrations).toMatchObject([{ customerName: 'Kiran', phone: '98xxxxxx01', stage: 'Hot lead', status: 'registered' }])
    expect(out.visits).toEqual([{ customerName: 'Kiran', when: '2026-12-24T05:00:00Z', status: 'Scheduled' }])
    expect(out.commissions).toMatchObject([{ id: 'C-B1', customerName: 'Kiran', amountPaise: 500, disputed: true }])
    expect(JSON.stringify(out)).not.toMatch(/SECRET|9876500001|c-bbb222/)
    const other = await view(theirs)
    expect(other.registrations).toMatchObject([{ status: 'already-registered', stage: '', protectedUntil: '' }])
    expect(other.visits).toEqual([])
    expect(JSON.stringify(other)).not.toMatch(/Kiran|Hot lead|c-aaa111/)
    expect(all('partner_access_log').map(entry => `${entry.username}:${entry.action}`)).toEqual(['asha:register', 'ravi:register', 'asha:view', 'ravi:view'])
  })

  it('sends the sign-out limits, the defaults when none are set', async () => {
    const uid = await login('c-aaa111', 'asha')
    expect((await view(uid)).security).toEqual({ idleMinutes: 30, maxHours: 12 })
    crmSettings({ security: { idleMinutes: 5, maxHours: 2, maskedRoles: ['executive'] } })
    expect((await view(uid)).security).toEqual({ idleMinutes: 5, maxHours: 2 })
  })

  it('shows full numbers unless the admin turns masking on', async () => {
    const uid = await login('c-aaa111', 'asha')
    await (partnerPortalRegister as unknown as Fn)(as(uid, { name: 'Kiran', phone: '9876500001' }))
    expect((await view(uid)).registrations[0].phone).toBe('9876500001')
  })
})

describe('commission reads the verified partner', () => {
  const sync = async () => {
    fake.docs.set('crm_bookings/B1', { status: 'confirmed', dealId: 'D1', agreedValuePaise: 100_000_000, projectId: 'regal' })
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    await syncBookingCommission(db, 'B1')
    return row('crm_commissions/C-B1')?.partnerId
  }
  const rules = () => crmSettings({ commission: { rules: [{ id: 'r', kind: 'percent', rateBp: 100 }] } })
  const write = async (before: Record<string, unknown> | undefined, after: Record<string, unknown>) => {
    fake.docs.set('crm_leads/L1', after)
    await recordLeadPartner(db, 'L1', before, after)
  }
  const flags = () => all('notifications').map(item => item.kind)
  beforeEach(rules)

  it('keeps today\'s result for a lead without a record', async () => {
    fake.docs.set('crm_leads/L1', { partner: ' Old Free Text ' })
    await expect(sync()).resolves.toBe('Old Free Text')
  })

  it('keeps the partner recorded at creation when the browser rewrites it', async () => {
    await write(undefined, { partner: 'c-aaa111' })
    await write({ partner: 'c-aaa111' }, { partner: 'c-bbb222', updatedBy: 'exe@x.com' })
    await expect(sync()).resolves.toBe('c-aaa111')
    expect(flags()).toContain('partner_mismatch')
    expect(row('lead_partners/L1')).toMatchObject({ partner: 'c-aaa111', flagged: 'c-bbb222', flaggedBy: 'exe@x.com' })
  })

  it('records the old value of an existing lead, and treats a list id and its name as one', async () => {
    await write({ partner: 'c-aaa111 Realty' }, { partner: 'c-aaa111' })
    expect(flags()).toEqual([])
    await write({ partner: 'c-aaa111' }, { partner: '' })
    // The recorded name is stored on the commission as that partner's list id.
    await expect(sync()).resolves.toBe('c-aaa111')
    expect(flags()).toContain('partner_mismatch')
  })

  it('accepts the first partner on a company lead and tells admins when approval is off', async () => {
    crmSettings({ commission: { rules: [{ id: 'r', kind: 'percent', rateBp: 100 }] }, partners: { firstPartnerApproval: false } })
    await write(undefined, { partner: '' })
    expect(fake.docs.has('lead_partners/L1')).toBe(false)
    await write({ partner: '' }, { partner: 'c-aaa111' })
    await expect(sync()).resolves.toBe('c-aaa111')
    expect(flags()).toContain('partner_added')
  })

  it('follows an approved change, and registration ignores a rewritten lead', async () => {
    await write(undefined, { name: 'Kiran', phoneKey: '9876500001', partner: 'c-aaa111', firstSourceAt: '2026-01-01T00:00:00Z' })
    row('crm_leads/L1').partner = 'c-bbb222'
    await expect(registerCustomer(db, 'c-bbb222', { name: 'K', phone: '9876500001' }, 'acc@x.com')).resolves.toMatchObject({ status: 'review' })
    const asked = await call(attributionRequest, 'acc@x.com', { leadId: 'L1', partnerId: 'c-bbb222', reason: 'r' })
    await call(crmApprovalDecide, 'adm@x.com', { id: asked.approvalId, decision: 'approve' })
    expect(row('lead_partners/L1')).toMatchObject({ partner: 'c-bbb222', how: 'approval' })
    await expect(sync()).resolves.toBe('c-bbb222')
  })
})

describe('agency', () => {
  const accounts = () => {
    fake.docs.set('crm_vendors/V1', { name: 'Ad House', state: 'Karnataka', termsDays: 30, payeeKind: 'company', archived: false })
  }
  const claim = { invoiceNo: 'AH-1', invoiceDate: '2026-12-01', amountPaise: 1_000_050 }
  const heads = { projectId: 'regal', departmentId: 'Construction', headId: 'Materials', gstRateBp: 1800 }

  it('turns a portal claim into a bill through billCreate, once', async () => {
    accounts()
    const uid = await login('ag1', 'agency')
    const { id } = await (partnerPortalClaim as unknown as Fn)(as(uid, claim))
    await expect(call(agency.agencyClaimSave, 'acc@x.com', { partnerId: 'ag1', ...claim, invoiceNo: 'ah-1' })).rejects.toMatchObject({ code: 'already-exists' })
    await expect(call(agency.agencyClaimBill, 'acc@x.com', { id, ...heads, headId: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row(`agency_claims/${id}`).status).toBe('submitted')
    const billed = await call(agency.agencyClaimBill, 'acc@x.com', { id, ...heads })
    expect(row(`crm_bills/${billed.billId}`)).toMatchObject({ vendorId: 'V1', vendorBillNo: 'AH-1', taxablePaise: 1_000_050 })
    await expect(call(agency.agencyClaimBill, 'acc@x.com', { id, ...heads })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect((await view(uid)).claims).toMatchObject([{ status: 'billed', billStatus: 'open' }])
    expect(all('crm_bills')).toHaveLength(1)
  })

  it('keeps contracts, targets and people, and terminate ends every login', async () => {
    const uid = await login('ag1', 'agency')
    const second = await login('ag1', 'agency2')
    await call(agency.agencyContractSave, 'acc@x.com', { partnerId: 'ag1', title: 'Retainer', from: '2026-12-01', amountPaise: 100 })
    await call(agency.agencyTargetSave, 'acc@x.com', { partnerId: 'ag1', month: '2027-01', leads: 100, visits: 20, bookings: 2 })
    await call(agency.agencyStaffSave, 'acc@x.com', { partnerId: 'ag1', staff: [{ name: 'Meera', role: 'Account lead' }] })
    expect(await view(uid)).toMatchObject({ contracts: [{ title: 'Retainer', status: 'active' }], targets: [{ month: '2027-01', leads: 100 }] })
    await expect(call(agency.agencyTargetSave, 'acc@x.com', { partnerId: 'c-aaa111', month: '2027-01', leads: 1, visits: 1, bookings: 1 })).rejects.toMatchObject({ code: 'not-found' })
    await call(agency.agencyTerminate, 'acc@x.com', { id: 'ag1', reason: 'Contract over' })
    for (const each of [uid, second]) {
      await expect(view(each)).rejects.toMatchObject({ code: 'unauthenticated' })
      expect(auth.users.get(each)!.disabled).toBe(true)
    }
    expect(row('crm_partners/ag1')).toMatchObject({ archived: true, terminatedReason: 'Contract over' })
    expect(all('agency_contracts')[0].status).toBe('terminated')
    await expect(call(agency.agencyClaimSave, 'acc@x.com', { partnerId: 'ag1', ...claim })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('partner added to a company lead later', () => {
  const add = async () => {
    fake.docs.set('crm_leads/L1', { name: 'Kiran', partner: 'c-aaa111' })
    await recordLeadPartner(db, 'L1', { partner: '' }, { name: 'Kiran', partner: 'c-aaa111' })
    fake.docs.set('crm_bookings/B1', { status: 'confirmed', dealId: 'D1', agreedValuePaise: 100_000_000, projectId: 'regal' })
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    await syncBookingCommission(db, 'B1')
  }
  const commission = { commission: { rules: [{ id: 'r', kind: 'percent', rateBp: 100 }] } }

  it('counts only after approval when approval is on', async () => {
    crmSettings({ ...commission, partners: { firstPartnerApproval: true } })
    await add()
    expect(fake.docs.has('crm_commissions/C-B1')).toBe(false)
    expect(row('lead_partners/L1')).toMatchObject({ partner: '', how: 'first-set-pending', flagged: 'c-aaa111' })
    const asked = await call(attributionRequest, 'acc@x.com', { leadId: 'L1', partnerId: 'c-aaa111', reason: 'r' })
    await expect(call(crmApprovalDecide, 'adm@x.com', { id: asked.approvalId, decision: 'approve' })).resolves.toEqual({ id: asked.approvalId, status: 'approved' })
    await syncBookingCommission(db, 'B1')
    expect(row('crm_commissions/C-B1').partnerId).toBe('c-aaa111')
  })

  it('waits for approval when the admin has not changed the setting', async () => {
    crmSettings(commission)
    await add()
    expect(fake.docs.has('crm_commissions/C-B1')).toBe(false)
    expect(row('lead_partners/L1')).toMatchObject({ partner: '', how: 'first-set-pending' })
  })

  it('tells the approver about commission booked after the request', async () => {
    crmSettings({ ...commission, partners: { firstPartnerApproval: false } })
    await add()
    const asked = await call(attributionRequest, 'acc@x.com', { leadId: 'L1', partnerId: 'c-bbb222', reason: 'r' })
    expect(asked.commission).toBe('accrued')
    row('crm_commissions/C-B1').status = 'paid'
    await expect(call(crmApprovalDecide, 'adm@x.com', { id: asked.approvalId, decision: 'approve' })).resolves.toMatchObject({ note: expect.stringContaining('already paid') })
    expect(row(`attribution_log/${asked.id}`)).toMatchObject({ commission: 'paid' })
    expect(row('crm_commissions/C-B1').partnerId).toBe('c-aaa111')
  })
})

describe('lead phone keys and merges', () => {
  it('stamps the lookup keys, so an oddly typed alternate number is found', async () => {
    fake.docs.set('crm_leads/L1', { name: 'K', phone: '9000000009', altPhone: '(+91) 98765.00001' })
    await onLeadWritten(db, 'L1', undefined, row('crm_leads/L1'))
    expect(row('crm_leads/L1')).toMatchObject({ phoneKey: '9000000009', altPhoneKey: '9876500001' })
    await expect(registerCustomer(db, 'c-aaa111', { name: 'K', phone: '9876500001' }, 'acc@x.com')).resolves.toMatchObject({ status: 'review', leadId: 'L1' })
  })

  it('keeps the kept lead\'s partner and tells admins about the other', async () => {
    const primary = { name: 'Kiran', partner: '' }
    const other = { name: 'Kiran', partner: 'c-bbb222' }
    const plan = planMerge(primary, other, 'L2')
    expect(plan.fill).not.toHaveProperty('partner')
    expect(plan.registrations.at(-1)).toMatchObject({ mergedFrom: 'L2', partner: 'c-bbb222' })
    fake.docs.set('crm_leads/L1', primary)
    fake.docs.set('crm_leads/L2', { ...other, archived: true, mergedInto: 'L1' })
    await onLeadWritten(db, 'L2', other, row('crm_leads/L2'))
    expect(new Set(all('notifications').filter(item => item.kind === 'partner_merge').map(item => item.leadId))).toEqual(new Set(['L1']))
  })
})

describe('free-text partner names on leads', () => {
  it('reads a differently typed name as the listed partner for commission and registration, leaving the lead as it is', async () => {
    crmSettings({ commission: { rules: [{ id: 'r', kind: 'percent', rateBp: 100 }] } })
    fake.docs.set('crm_leads/L1', { partner: 'c-AAA111   realty', phone: '9876500001', phoneKey: '9876500001' })
    fake.docs.set('crm_bookings/B1', { status: 'confirmed', dealId: 'D1', agreedValuePaise: 100_000_000, projectId: 'regal' })
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    await syncBookingCommission(db, 'B1')
    expect(row('crm_commissions/C-B1')).toMatchObject({ partnerId: 'c-aaa111', accruedPaise: 1_000_000 })
    await expect(registerCustomer(db, 'c-aaa111', { name: 'K', phone: '9876500001' }, 'acc@x.com')).resolves.toMatchObject({ status: 'registered', leadId: 'L1' })
    expect(row('crm_leads/L1').partner).toBe('c-AAA111   realty')
  })
})
