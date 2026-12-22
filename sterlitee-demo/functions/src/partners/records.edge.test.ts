import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'
import { NOW, call, docs, row, send, session } from './portalKit.testutil'

vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => (await import('./portalKit.testutil')).firestoreMock)
const { partnerRecords } = await import('./records')
const { partnerPortalData } = await import('./portal')

const records = (email = 'adm@x.com', data: unknown = { partnerId: 'ag-1' }) => call(partnerRecords, email, data)
const LEAK = { partnerId: 'ag-1', passwordHash: 'SECRET', email: 'SECRET', token: 'SECRET', by: 'SECRET', uid: 'SECRET', ip: 'SECRET', bank: { account: 'SECRET' } }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  kit.start()
})
afterEach(() => vi.useRealTimers())

describe('partnerRecords', () => {
  it('sends exactly the named fields of every collection', async () => {
    docs.set('partner_logins/U1', { ...LEAK, username: 'test', name: 'Test', active: 'yes' })
    docs.set('agency_contracts/K1', { ...LEAK, title: 'T' })
    docs.set('agency_targets/T1', { ...LEAK, month: '2026-12', leads: 0 })
    docs.set('agency_claims/C1', { ...LEAK, billId: 'B1' })
    docs.set('crm_bills/B1', { ...LEAK, status: 'open' })
    docs.set('partner_access_log/L1', { ...LEAK, at: '2026-12-01', action: 'view', username: 'test' })
    const out = await records()
    expect(JSON.stringify(out)).not.toContain('SECRET')
    expect(out).toEqual({
      logins: [{ uid: 'U1', username: 'test', name: 'Test', active: false }],
      contracts: [{ id: 'K1', title: 'T', from: '', to: '', amountPaise: '', terms: '', status: '' }],
      targets: [{ month: '2026-12', leads: 0, visits: '', bookings: '' }],
      claims: [{ id: 'C1', kind: '', invoiceNo: '', invoiceDate: '', amountPaise: '', description: '', status: '', reason: '', staffNote: '', billStatus: 'open' }],
      accessLog: [{ at: '2026-12-01', username: 'test', action: 'view' }],
    })
  })

  it('leaves another partner out, uses the real record id, and survives a missing bill', async () => {
    for (const name of ['partner_logins', 'agency_contracts', 'agency_targets', 'agency_claims', 'partner_access_log']) docs.set(`${name}/other`, { partnerId: 'ag-2', name: 'OTHER', title: 'OTHER' })
    docs.set('agency_claims/C1', { partnerId: 'ag-1', id: 'spoofed', billId: 'gone' })
    const out = await records()
    expect(out).toMatchObject({ logins: [], contracts: [], targets: [], accessLog: [], claims: [{ id: 'C1', billStatus: '' }] })
    expect(out.claims).toHaveLength(1)
  })

  it.each([[199, 199], [200, 200], [201, 200]])('of %i log entries sends %i, dropping the oldest', async (stored, shown) => {
    for (let index = 0; index < stored; index += 1) docs.set(`partner_access_log/L${index}`, { partnerId: 'ag-1', at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString() })
    const { accessLog } = await records()
    expect(accessLog).toHaveLength(shown)
    expect(accessLog[0].at).toBe(new Date(Date.UTC(2026, 0, 1, 0, stored - 1)).toISOString())
  })

  it('follows the commission right, and needs the finance role as well', async () => {
    docs.set('allowlist/mgr@x.com', { role: 'manager' })
    const rights = (financeRoles: string[], commission: string[]) => kit.settings({ permissions: { financeRoles }, finance: { roles: { commission } } })
    rights(['accounts', 'manager'], ['manager'])
    expect('accessLog' in await records('mgr@x.com')).toBe(false)
    await expect(records('acc@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    rights(['accounts'], ['accounts', 'manager'])
    await expect(records('mgr@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('works without a settings document', async () => {
    docs.delete('shared_documents/crm_settings')
    await expect(records('acc@x.com')).resolves.toMatchObject({ logins: [] })
    await expect(records('exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('refuses signed-out, unverified, portal and removed callers', async () => {
    const staff = { email: 'adm@x.com', email_verified: true }
    for (const [auth, code] of [[undefined, 'unauthenticated'], [{ ...staff, email_verified: false }, 'unauthenticated'], [{ ...staff, portalPartnerId: 'ag-1' }, 'permission-denied'], [{ ...staff, portalCustomerId: 'C' }, 'permission-denied'], [{ ...staff, email: 'left@x.com' }, 'permission-denied']] as const) {
      await expect((partnerRecords as unknown as { run: kit.Fn }).run({ auth: auth && { uid: 'u', token: auth }, data: { partnerId: 'ag-1' } })).rejects.toMatchObject({ code })
    }
  })

  it.each([null, undefined, {}, { partnerId: null }, { partnerId: 5 }, { partnerId: ['ag-1'] }, { partnerId: ' ' }, { partnerId: '..' }, { partnerId: '__x__' }, { partnerId: 'ag-1/x' }, { partnerId: 'x'.repeat(121) }])('refuses the malformed request %j', async data => {
    await expect((partnerRecords as unknown as { run: kit.Fn }).run({ ...kit.staff('adm@x.com'), data })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('the security field of partnerPortalData', () => {
  let who: ReturnType<typeof session>
  const security = async () => (await send(partnerPortalData, who)).security
  const signIn = async (partnerId: string) => {
    const { uid } = await kit.auth.createUser({ email: `p-${partnerId}@partner-login.sterlitee.invalid`, password: 'x' })
    await kit.auth.setCustomUserClaims(uid, { portalPartnerId: partnerId, passwordOnly: true, mustChangePassword: false })
    docs.set(`partner_logins/${uid}`, { partnerId, username: partnerId, name: partnerId, active: true, sessionsAfter: 0 })
    return session(uid)
  }
  beforeEach(async () => { who = await signIn('ag-1') })

  it('sends the two limits only, to both kinds of partner', async () => {
    kit.settings({ security: { idleMinutes: 10, maxHours: 3, exportRoles: { leads: ['SECRET'] }, teamOnlyRoles: ['SECRET'] } })
    expect(await security()).toEqual({ idleMinutes: 10, maxHours: 3 })
    who = await signIn('c-aaa111')
    expect(await security()).toEqual({ idleMinutes: 10, maxHours: 3 })
  })

  it('uses the defaults when settings are missing or out of range', async () => {
    docs.delete('shared_documents/crm_settings')
    expect(await security()).toEqual({ idleMinutes: 30, maxHours: 12 })
    kit.settings({ security: { idleMinutes: 0, maxHours: 169 } })
    expect(await security()).toEqual({ idleMinutes: 30, maxHours: 12 })
    kit.settings({ security: 'off' })
    expect(await security()).toEqual({ idleMinutes: 30, maxHours: 12 })
  })

  it('refuses a login that was disabled, signed out or archived', async () => {
    row(`partner_logins/${who.uid}`).active = false
    await expect(security()).rejects.toMatchObject({ code: 'unauthenticated' })
    Object.assign(row(`partner_logins/${who.uid}`), { active: true, sessionsAfter: who.token.auth_time })
    await expect(security()).rejects.toMatchObject({ code: 'unauthenticated' })
    row(`partner_logins/${who.uid}`).sessionsAfter = 0
    row('crm_partners/ag-1').archived = true
    await expect(security()).rejects.toMatchObject({ code: 'unauthenticated' })
  })
})
