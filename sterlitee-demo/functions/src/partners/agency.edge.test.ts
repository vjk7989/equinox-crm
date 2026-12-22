import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'
import { NOW, all, call, docs, row, send, session, users } from './portalKit.testutil'

vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => (await import('./portalKit.testutil')).firestoreMock)
const agency = await import('./agency')
const { partnerArchive } = await import('./partners')
const { partnerPortalClaim, partnerPortalData, partnerPortalRegister } = await import('./portal')
const { billCancel, billCreate } = await import('../finance/bills')

const ACCOUNTS = 'acc@x.com'
const input = { invoiceNo: 'AH-1', invoiceDate: '2026-12-01', amountPaise: 1_000_050 }
const heads = { projectId: 'regal', departmentId: 'Construction', headId: 'Materials', gstRateBp: 1800 }
const refused = (code: string) => ({ code })
const save = async (patch: object = {}) => (await call(agency.agencyClaimSave, ACCOUNTS, { partnerId: 'ag-1', ...input, ...patch })).id as string
const bill = (id: string, patch: object = {}, email = ACCOUNTS) => call(agency.agencyClaimBill, email, { id, ...heads, ...patch })
const reject = (id: string) => call(agency.agencyClaimReject, ACCOUNTS, { id, reason: 'Wrong amount' })
const terminate = () => call(agency.agencyTerminate, ACCOUNTS, { id: 'ag-1', reason: 'Over' })
const claimOf = (id: string) => row(`agency_claims/${id}`)
const live = () => all('crm_bills').filter(item => item.status !== 'cancelled')
const signIn = async (username: string) => {
  const { uid } = await kit.auth.createUser({ email: `p-${username}@partner-login.sterlitee.invalid`, password: 'x' })
  await kit.auth.setCustomUserClaims(uid, { portalPartnerId: 'ag-1', passwordOnly: true, mustChangePassword: false })
  docs.set(`partner_logins/${uid}`, { partnerId: 'ag-1', username, name: username, active: true, sessionsAfter: 0 })
  return session(uid)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  kit.start()
  for (const id of ['V1', 'V2']) docs.set(`crm_vendors/${id}`, { name: id, state: 'Karnataka', termsDays: 30, payeeKind: 'company', archived: false })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('claim amounts', () => {
  it.each([0, -1, 1.5, '100', NaN, Infinity, 2 ** 53, null, undefined, [100]])('refuses %j', async amountPaise => {
    await expect(save({ amountPaise })).rejects.toMatchObject(refused('invalid-argument'))
    expect(all('agency_claims')).toEqual([])
    expect(all('partner_keys')).toEqual([])
  })
  it.each([1, 10, 99, 101, 2_999, 1_000_057, 123_456_789_01])('%d paise reach the bill exactly', async amountPaise => {
    const { billId } = await bill(await save({ amountPaise }))
    expect(row(`crm_bills/${billId}`).taxablePaise).toBe(amountPaise)
  })
})

describe('invoice numbers', () => {
  it('are refused twice in any case or padding, but may repeat at another agency', async () => {
    await save()
    for (const invoiceNo of ['AH-1', 'ah-1', '  Ah-1 ']) await expect(save({ invoiceNo })).rejects.toMatchObject(refused('already-exists'))
    await expect(save({ partnerId: 'ag-2' })).resolves.toBeDefined()
    await expect(save({ invoiceNo: 'AH/1' })).resolves.toBeDefined()
    expect(all('agency_claims')).toHaveLength(3)
  })
  it('sent by the portal and by staff at once are recorded once', async () => {
    const who = await signIn('one')
    const results = await Promise.allSettled([save(), send(partnerPortalClaim, who, input)])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(all('agency_claims')).toHaveLength(1)
  })
  it('are free again after a rejection, and the rejected claim stays', async () => {
    const id = await save()
    await reject(id)
    await save()
    expect(all('agency_claims').map(item => item.status).sort()).toEqual(['rejected', 'submitted'])
    await expect(save()).rejects.toMatchObject(refused('already-exists'))
  })
  it.each([{ invoiceNo: '' }, { invoiceNo: 'x'.repeat(41) }, { invoiceDate: '' }, { invoiceDate: '2026-02-30' }, { contractId: 'a/b' }])('refuses %j', async patch => {
    await expect(save(patch)).rejects.toMatchObject(refused('invalid-argument'))
  })
})

describe('contracts', () => {
  const contract = { partnerId: 'ag-1', title: 'Retainer', from: '2026-01-01', to: '2026-01-01' }
  it('may end on the day they start, not before', async () => {
    await expect(call(agency.agencyContractSave, ACCOUNTS, contract)).resolves.toBeDefined()
    await expect(call(agency.agencyContractSave, ACCOUNTS, { ...contract, to: '2025-12-31' })).rejects.toMatchObject(refused('invalid-argument'))
  })
  it('of another agency can be neither claimed on nor overwritten', async () => {
    const { id } = await call(agency.agencyContractSave, ACCOUNTS, contract)
    await expect(save({ partnerId: 'ag-2', contractId: id })).rejects.toMatchObject(refused('not-found'))
    await expect(call(agency.agencyContractSave, ACCOUNTS, { ...contract, partnerId: 'ag-2', id })).rejects.toMatchObject(refused('not-found'))
    expect(row(`agency_contracts/${id}`).partnerId).toBe('ag-1')
  })
  // Pins today's behaviour: the end of a contract is not checked, only that the agency is active.
  it('that have ended still take a claim, which waits for staff', async () => {
    const { id } = await call(agency.agencyContractSave, ACCOUNTS, { ...contract, status: 'ended' })
    const claimId = await save({ contractId: id })
    expect(claimOf(claimId)).toMatchObject({ contractId: id, status: 'submitted' })
  })
})

describe('one claim, one bill', () => {
  it('on a double click', async () => {
    const id = await save()
    const results = await Promise.allSettled([bill(id), bill(id)])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(all('crm_bills')).toHaveLength(1)
    expect(claimOf(id).status).toBe('billed')
  })
  it('when a slow second click overlaps the first', async () => {
    const id = await save()
    let first: { billId: string } | undefined
    kit.before.push({ on: `update agency_claims/${id}`, run: async () => { first = await bill(id) } })
    await bill(id).catch(() => undefined)
    expect(all('crm_bills')).toHaveLength(1)
    expect(claimOf(id)).toMatchObject({ status: 'billed', billId: first!.billId })
  })
  it('when saving the result fails halfway: trying again finishes with the same bill', async () => {
    const id = await save()
    kit.before.push({ on: `update agency_claims/${id}`, run: () => undefined }, { on: `update agency_claims/${id}`, run: () => { throw new Error('unavailable') } })
    await expect(bill(id)).rejects.toThrow()
    expect(all('crm_bills')).toHaveLength(1)
    await bill(id).catch(() => undefined)
    expect(all('crm_bills')).toHaveLength(1)
    expect(claimOf(id)).toMatchObject({ status: 'billed', billId: expect.stringMatching(/.+/) })
  })
  it('a cancelled bill may be replaced, by one new bill', async () => {
    const id = await save()
    const { billId } = await bill(id)
    await expect(bill(id)).rejects.toMatchObject(refused('failed-precondition'))
    await call(billCancel, ACCOUNTS, { id: billId, reason: 'Wrong head' })
    const second = await bill(id)
    expect(second.billId).not.toBe(billId)
    await expect(bill(id)).rejects.toMatchObject(refused('failed-precondition'))
    expect(live()).toHaveLength(1)
  })
})

describe('rejecting and billing exclude each other', () => {
  it('a rejected claim cannot be billed, a billed one cannot be rejected', async () => {
    const id = await save()
    await reject(id)
    await expect(bill(id)).rejects.toMatchObject(refused('failed-precondition'))
    await expect(reject(id)).rejects.toMatchObject(refused('failed-precondition'))
    expect(all('crm_bills')).toEqual([])
    const second = await save()
    await bill(second)
    await expect(reject(second)).rejects.toMatchObject(refused('failed-precondition'))
  })
  it('a claim rejected while it is being billed is not billed', async () => {
    const id = await save()
    kit.before.push({ on: `update agency_claims/${id}`, run: () => reject(id) })
    await bill(id).catch(() => undefined)
    expect(claimOf(id).status).toBe('rejected')
    expect(all('crm_bills')).toEqual([])
  })
})

describe('the checks of a normal bill', () => {
  const budget = { entityId: 'sterlitee-developers-llp', projectId: 'regal', departmentId: 'Construction', headId: 'Materials', periodKey: '2026-12', amountPaise: 1_000_049 }
  const policy = (overBudget: string) => {
    kit.settings({ finance: { budget: { period: 'month', overBudget } } })
    docs.set('crm_budgets/b1', budget)
  }
  it('blocks over budget by one paisa and leaves the claim open', async () => {
    policy('block')
    const id = await save()
    await expect(bill(id)).rejects.toMatchObject(refused('failed-precondition'))
    expect(claimOf(id).status).toBe('submitted')
    docs.set('crm_budgets/b1', { ...budget, amountPaise: 1_000_050 })
    await expect(bill(id)).resolves.toMatchObject({ billStatus: 'open' })
  })
  it('asks for approval over budget', async () => {
    policy('approval')
    const { billId, billStatus } = await bill(await save())
    expect(billStatus).toBe('pending-approval')
    expect(all('approvals')).toMatchObject([{ type: 'over-budget', subjectId: billId, status: 'pending' }])
  })
  it('refuses a number already billed for the vendor', async () => {
    const id = await save()
    await call(billCreate, ACCOUNTS, { kind: 'bill', vendorId: 'V1', vendorBillNo: 'ah-1', billDate: '2026-12-02', taxable: '5.00', ...heads })
    await expect(bill(id)).rejects.toMatchObject(refused('already-exists'))
    expect(claimOf(id)).toMatchObject({ status: 'submitted', billId: '' })
  })
  it('needs the bill permission as well as the commission one', async () => {
    kit.settings({ finance: { roles: { recordBill: ['admin'] } } })
    const id = await save()
    await expect(bill(id)).rejects.toMatchObject(refused('permission-denied'))
    expect(claimOf(id).status).toBe('submitted')
    await expect(bill(id, {}, 'exe@x.com')).rejects.toMatchObject(refused('permission-denied'))
  })
  it('takes vendor, number, date and amount from the claim, whatever is sent', async () => {
    const id = await save()
    const { billId } = await bill(id, { vendorId: 'V2', vendorBillNo: 'FAKE', billDate: '2026-12-20', taxable: '9.99', amountPaise: 999, status: 'paid' })
    expect(row(`crm_bills/${billId}`)).toMatchObject({ vendorId: 'V1', vendorBillNo: 'AH-1', billDate: '2026-12-01', taxablePaise: 1_000_050, status: 'open' })
  })
  it('needs a vendor on the agency', async () => {
    const id = await save()
    row('crm_partners/ag-1').vendorId = ''
    await expect(bill(id)).rejects.toMatchObject(refused('failed-precondition'))
    expect(claimOf(id).status).toBe('submitted')
  })
})

describe('termination', () => {
  it('ends every login at once and keeps the history', async () => {
    const sessions = [await signIn('one'), await signIn('two')]
    await call(agency.agencyContractSave, ACCOUNTS, { partnerId: 'ag-1', title: 'Retainer', from: '2026-01-01' })
    const billed = await save()
    const { billId } = await bill(billed)
    await save({ invoiceNo: 'AH-2' })
    const kept = ['agency_claims', 'crm_bills', 'partner_logins', 'agency_contracts'].map(name => all(name).length)
    vi.setSystemTime(NOW.getTime() + 5000)
    await terminate()
    for (const who of sessions) {
      for (const fn of [partnerPortalData, partnerPortalClaim, partnerPortalRegister]) await expect(send(fn, who, { ...input, invoiceNo: 'AH-3' })).rejects.toMatchObject(refused('unauthenticated'))
      expect(users.get(who.uid)).toMatchObject({ disabled: true, revoked: 1 })
    }
    expect(['agency_claims', 'crm_bills', 'partner_logins', 'agency_contracts'].map(name => all(name).length)).toEqual(kept)
    expect(row(`crm_bills/${billId}`).status).toBe('open')
    await expect(save({ invoiceNo: 'AH-3' })).rejects.toMatchObject(refused('failed-precondition'))
  })
  it('closes the other logins when one Auth account fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const sessions = [await signIn('one'), await signIn('two')]
    kit.before.push({ on: 'updateUser', run: () => { throw new Error('auth down') } })
    await terminate()
    for (const who of sessions) await expect(send(partnerPortalData, who)).rejects.toMatchObject(refused('unauthenticated'))
    expect(users.get(sessions[1].uid)!.disabled).toBe(true)
  })
  it('a claim sent while the agency is being terminated is refused', async () => {
    const who = await signIn('one')
    kit.hooks.beforeCommit = () => { row('crm_partners/ag-1').archived = true }
    await expect(send(partnerPortalClaim, who, input)).rejects.toMatchObject(refused('failed-precondition'))
    expect(all('agency_claims')).toEqual([])
  })
  it('works again for an agency that was restored', async () => {
    await terminate()
    await call(partnerArchive, 'adm@x.com', { id: 'ag-1', version: 2, archived: false })
    await call(agency.agencyContractSave, ACCOUNTS, { partnerId: 'ag-1', title: 'New', from: '2026-12-01' })
    await terminate()
    expect(row('crm_partners/ag-1').archived).toBe(true)
    expect(all('agency_contracts').map(item => item.status)).toEqual(['terminated'])
  })
  it('needs a reason, an agency and the permission', async () => {
    await expect(call(agency.agencyTerminate, ACCOUNTS, { id: 'ag-1', reason: ' ' })).rejects.toMatchObject(refused('invalid-argument'))
    await expect(call(agency.agencyTerminate, ACCOUNTS, { id: 'c-aaa111', reason: 'x' })).rejects.toMatchObject(refused('not-found'))
    await expect(call(agency.agencyTerminate, 'exe@x.com', { id: 'ag-1', reason: 'x' })).rejects.toMatchObject(refused('permission-denied'))
    expect(row('crm_partners/ag-1').archived).toBe(false)
  })
})
