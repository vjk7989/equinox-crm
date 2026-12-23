// R9 wiring: the Purchase page list beside Legal's and Privacy's in one settings document, checks that stay off until set, and
// vendor papers and bank details that reach nobody who does not buy.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, reset } from '../partners/occFirestore.testutil'

vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
vi.mock('../options', () => ({}))

const proc = await import('./exports') as Record<string, unknown>
const { legalSettingsSave } = await import('../legal/documents')
const { privacySettingsSave } = await import('../privacy/person')
const { sanitizeProcSettings } = await import('./procLib')
const { crmApprovalDecide } = await import('../crmApprovals')

const call = (fn: unknown, email: string | null, data: object = {}) =>
  (fn as (request: object) => Promise<any>)({ ...(email ? { auth: { token: { email, email_verified: true } } } : {}), data })
const crm = () => docs.get('shared_documents/crm_settings') as Record<string, any>
const settings = (version: number, extra: object = {}, by = 'adm@x.com') => call(proc.procSettingsSave, by, { version, ...extra })
const PEOPLE = [['adm', 'admin'], ['buy', 'purchase'], ['site', 'engineer'], ['look', 'viewer'], ['store', 'store'], ['exe', 'executive'], ['acc', 'accounts'], ['gre', 'gre-desk']]
const FOUR = { requestRoles: ['engineer'], buyRoles: ['purchase'], viewRoles: ['viewer'], storeRoles: ['store'] }

beforeEach(() => {
  reset()
  for (const [name, role] of PEOPLE) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('shared_documents/access', { doc: { users: PEOPLE.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
})

describe('the list for the Purchase page', () => {
  const OTHER = { finance: { budget: { period: 'month' } }, approvals: { selfApprove: true }, permissions: { privacyRoles: ['hr'], legalRoles: ['manager'], financeRoles: ['admin', 'accounts'], landing: { manager: 'leads' } } }

  it('holds everyone named in any of the four, once, without admin, and touches nothing else', async () => {
    docs.set('shared_documents/crm_settings', { doc: structuredClone(OTHER), updatedAt: '2026-01-01T00:00:00.000Z' })
    await settings(0, { ...FOUR, viewRoles: ['viewer', 'engineer', 'admin'] })
    expect([...crm().doc.permissions.purchaseRoles].sort()).toEqual(['engineer', 'purchase', 'store', 'viewer'])
    const { purchaseRoles: _list, ...permissions } = crm().doc.permissions
    expect({ ...crm().doc, permissions }).toEqual(OTHER)
    expect(crm().updatedAt).not.toBe('2026-01-01T00:00:00.000Z')
  })
  it.each([['requestRoles'], ['buyRoles'], ['viewRoles'], ['storeRoles']])('a role leaves only when it is off the last of its lists (%s)', async key => {
    await settings(0, { ...FOUR, [key]: ['shared'], ...(key === 'viewRoles' ? { storeRoles: ['shared'] } : { viewRoles: ['shared'] }) })
    await settings(1, { [key]: [] })
    expect(crm().doc.permissions.purchaseRoles).toContain('shared')
    await settings(2, { viewRoles: [], storeRoles: [] })
    expect(crm().doc.permissions.purchaseRoles).not.toContain('shared')
  })
  it('all three modules saved at the same moment keep all three lists', async () => {
    await Promise.all([
      settings(0, FOUR),
      call(legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: ['manager'], manageRoles: [] }),
      call(privacySettingsSave, 'adm@x.com', { version: 0, roles: ['hr'] }),
    ])
    const { privacyRoles, legalRoles, purchaseRoles } = crm().doc.permissions
    expect([privacyRoles, legalRoles, [...purchaseRoles].sort()]).toEqual([['hr'], ['manager'], ['engineer', 'purchase', 'store', 'viewer']])
  })
  it('is not touched by a save that is refused', async () => {
    await settings(0, FOUR)
    const before = structuredClone(crm())
    await expect(settings(0, { buyRoles: ['exe'] })).rejects.toMatchObject({ code: 'aborted' })
    for (const who of ['buy@x.com', 'exe@x.com']) await expect(settings(1, { buyRoles: ['executive'] }, who)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(crm()).toEqual(before)
  })
})

describe('checks nobody has set', () => {
  it.each([[undefined], [null], [{}], [{ holdDuplicates: 'true', requireVendorKyc: 1, poRequiredKinds: 'bill', qtyTolerancePct: '5' }], [{ poRequiredKinds: ['claims', null] }]])('are off with settings %j', raw => {
    expect(sanitizeProcSettings(raw)).toMatchObject({ requestRoles: [], buyRoles: [], viewRoles: [], storeRoles: [], poRequiredKinds: [], holdDuplicates: false, requireVendorKyc: false, qtyTolerancePct: 0, amountTolerancePct: 0 })
  })
  it('stay off when the admin saves something else', async () => {
    await settings(0, FOUR)
    expect(docs.get('procurement_settings/main')).toMatchObject({ poRequiredKinds: [], holdDuplicates: false, requireVendorKyc: false })
  })
})

describe('vendor papers and bank details', () => {
  const ACCOUNT = '987650001234'
  const HISTORY = [{ at: '2026-01-01', by: 'buy@x.com', action: 'file', note: 'secret-cheque.pdf' }]
  const line = { itemId: 'cement', name: 'Cement', unitId: 'nos', categoryId: 'civil', qty: 1, ratePaise: 100, gstRateBp: 0, amountPaise: 100 }
  const base = { number: 'N-1', version: 1, history: [], lines: [line], entityId: 'e', projectId: 'p', createdBy: 'buy@x.com' }
  beforeEach(async () => {
    await settings(0, FOUR)
    docs.set('crm_vendors/v1', { name: 'Vendor One', state: '', pan: 'AAAPL1234C', gstin: '', archived: false, bankName: 'Quiet Bank', bankLast4: '1234' })
    docs.set('vendor_kyc/v1', { bank: { holder: 'Hidden Holder', bankName: 'Quiet Bank', account: ACCOUNT, ifsc: 'QUIE0123456' }, files: [{ docType: 'cheque', name: 'secret-cheque.pdf', path: 'vendors/v1/secret-cheque.pdf', addedBy: 'buy@x.com', at: '2026-01-01' }], status: 'approved', version: 2, history: HISTORY })
    docs.set('requisitions/r1', { ...base, status: 'approved' })
    docs.set('purchase_orders/o1', { ...base, requisitionId: 'r1', vendorId: 'v1', vendorName: 'Vendor One', totalPaise: 100, taxablePaise: 100, status: 'approved' })
    docs.set('grns/g1', { ...base, orderId: 'o1', vendorId: 'v1', status: 'inspected', receivedOn: '2026-01-01' })
  })
  const KINDS = ['item', 'requisition', 'order', 'rfq', 'grn', 'stock', 'level', 'move', 'nope', undefined]
  // Every callable, with the ids of what exists and with none: whatever it answers or refuses with.
  const everything = async (who: string | null) => {
    const said: [string, string][] = []
    const inputs: object[] = [{}, { id: 'o1', version: 1 }, { id: 'v1', vendorId: 'v1', orderId: 'o1', itemId: 'cement', version: 2 }, ...KINDS.map(kind => ({ kind }))]
    for (const [name, fn] of Object.entries(proc)) for (const data of inputs) {
      const answer = await call(fn, who, data).then(value => JSON.stringify(value) ?? '', error => `${error.code} ${error.message}`)
      said.push([name, answer])
    }
    return said
  }

  it.each(['adm', 'buy', 'site', 'look', 'store', 'exe', 'acc', 'gre'])('the full account number is in no answer to %s', async who => {
    for (const [name, answer] of await everything(`${who}@x.com`)) expect(answer, name).not.toMatch(/9876500/)
  })
  it.each(['site', 'look', 'store', 'exe', 'acc', 'gre'])('no paper, its name or its place reaches %s, who does not buy', async who => {
    for (const [name, answer] of await everything(`${who}@x.com`)) expect(answer, name).not.toMatch(/secret-cheque|vendors\/v1/)
  })
  it.each(['exe', 'gre', null])('nothing at all is answered to %s, who has no purchasing role', async who => {
    for (const [name, answer] of await everything(who && `${who}@x.com`)) expect(answer, name).toMatch(/^(permission-denied|unauthenticated) /)
  })
  // crm_vendors, with the same details, is closed by the rules to everyone outside finance.
  it.each(['site', 'look', 'store'])('the holder, bank, IFSC and PAN do not reach %s, who neither buys nor pays', async who => {
    for (const [name, answer] of await everything(`${who}@x.com`)) expect(answer, name).not.toMatch(/Hidden Holder|Quiet Bank|QUIE0123456|AAAPL1234C/)
  })
  it('stop reaching a buyer whose role is taken off, or who left', async () => {
    const read = () => call(proc.procVendorList, 'buy@x.com')
    expect(JSON.stringify(await read())).toContain('secret-cheque')
    docs.set('hr_employees/e1', { email: 'Buy@x.com', status: 'exited' })
    await expect(read()).rejects.toMatchObject({ code: 'permission-denied' })
    docs.delete('hr_employees/e1')
    await settings(1, { buyRoles: [], viewRoles: ['purchase'] })
    expect(JSON.stringify(await read())).not.toContain('secret-cheque')
  })

  describe('PAN and bank', () => {
    const GSTIN = '36AAAPL1234C1Z5'
    const PRIVATE = /Hidden Holder|Quiet Bank|QUIE0123456|1234\b/
    const row = async (who: string) => (await call(proc.procVendorList, `${who}@x.com`)).rows[0]
    const financeRoles = (roles: unknown) => { const now = crm(); docs.set('shared_documents/crm_settings', { ...now, doc: { ...now.doc, permissions: { ...now.doc.permissions, financeRoles: roles } } }) }
    const rows = (name: string) => [...docs].filter(([path]) => path.startsWith(`${name}/`)).map(([path, data]) => ({ id: path.split('/')[1], ...data }) as Record<string, any>)
    const submit = async () => (await call(proc.procVendorKycSubmit, 'buy@x.com', { vendorId: 'v1', version: docs.get('vendor_kyc/v1')!.version })).approvalId as string
    beforeEach(() => docs.set('crm_vendors/v1', { ...docs.get('crm_vendors/v1')!, gstin: GSTIN }))

    it.each(['adm', 'buy'])('%s sees them, the account masked', async who => {
      expect(await row(who)).toMatchObject({ pan: 'AAAPL1234C', gstin: GSTIN, bank: { holder: 'Hidden Holder', bankName: 'Quiet Bank', ifsc: 'QUIE0123456', account: '••••1234' }, files: [{ name: 'secret-cheque.pdf' }] })
    })
    it.each(['site', 'look', 'store'])('%s sees the GSTIN, and no field at all for the rest', async who => {
      const seen = await row(who)
      expect(seen).toMatchObject({ gstin: GSTIN, name: 'Vendor One' })
      for (const key of ['pan', 'bank']) expect(seen).not.toHaveProperty(key)
      expect(JSON.stringify({ ...seen, gstin: '' })).not.toMatch(PRIVATE)
    })
    it('a purchasing role that is also a finance role sees them, but no papers, until the finance access is taken off', async () => {
      await settings(1, { viewRoles: ['viewer', 'accounts'] })
      expect(await row('acc')).toMatchObject({ pan: 'AAAPL1234C', bank: { account: '••••1234' }, files: [] })
      financeRoles(['admin', 'viewer'])
      const seen = await row('acc')
      expect(seen).toMatchObject({ gstin: GSTIN })
      for (const key of ['pan', 'bank']) expect(seen).not.toHaveProperty(key)
      expect(await row('look')).toMatchObject({ pan: 'AAAPL1234C' })
      financeRoles([])
      expect(await row('look')).not.toHaveProperty('pan')
      expect(await row('buy')).toHaveProperty('pan')
    })
    it('a finance role on no purchasing list is not let in by its finance access', async () => {
      await expect(row('acc')).rejects.toMatchObject({ code: 'permission-denied' })
    })
    it('are in no approval, notice or task, from sending to deciding', async () => {
      for (const decision of ['reject', 'approve']) {
        const id = await submit()
        expect(docs.get(`approvals/${id}`)!.log[0].note).toBe('KYC of Vendor One: check the PAN and bank account on the vendor')
        await call(crmApprovalDecide, 'adm@x.com', { id, decision, note: 'ok' })
      }
      expect(rows('notifications').length).toBeGreaterThan(0)
      for (const name of ['approvals', 'notifications', 'crm_tasks', 'mail_outbox']) expect(JSON.stringify(rows(name)), name).not.toMatch(/Hidden Holder|Quiet Bank|QUIE0123456|AAAPL1234C|1234/)
    })
    it('are in no refusal, to a buyer or anyone else', async () => {
      const id = await submit()
      const bank = { holder: 'Hidden Holder', bankName: 'Quiet Bank', account: ACCOUNT, ifsc: 'QUIE0123456' }
      docs.set('crm_vendors/v1', { ...docs.get('crm_vendors/v1')!, pan: 'BBBPL1234C' })
      const works = [
        call(crmApprovalDecide, 'adm@x.com', { id, decision: 'approve', note: 'ok' }),
        ...['buy', 'site', 'look', 'store', 'acc'].flatMap(who => [
          call(proc.procVendorKycSave, `${who}@x.com`, { vendorId: 'v1', version: 3, bank }),
          call(proc.procVendorKycSave, `${who}@x.com`, { vendorId: 'v1', version: 3, bank: { ...bank, account: 'x9876500' } }),
          call(proc.procVendorKycSubmit, `${who}@x.com`, { vendorId: 'v1', version: 9 }),
        ]),
      ]
      for (const result of await Promise.allSettled(works)) {
        expect(result.status).toBe('rejected')
        expect(String((result as PromiseRejectedResult).reason.message)).not.toMatch(/Hidden|Quiet|QUIE|PL1234C|98765/)
      }
    })

    // The approval says only "check the PAN and bank account on the vendor", so whoever approves must be able to.
    it.each([
      ['a role', 'mgr', { kind: 'role', role: 'manager' }],
      ['a person', 'exe', { kind: 'person', email: 'exe@x.com' }],
      ['a requesting role', 'site', { kind: 'role', role: 'engineer' }],
    ])('cannot be approved by %s who may not see them', async (_, who, step) => {
      docs.set('allowlist/mgr@x.com', { role: 'manager' })
      docs.set('shared_documents/crm_settings', { ...crm(), doc: { ...crm().doc, approvals: { chains: { 'vendor-kyc': [{ upTo: null, steps: [step] }] } } } })
      const id = await submit()
      const seen = await row(who).catch(() => ({}))
      expect(seen).not.toHaveProperty('bank')
      await expect(call(crmApprovalDecide, `${who}@x.com`, { id, decision: 'approve', note: 'ok' })).rejects.toThrow()
      expect(docs.get('vendor_kyc/v1')!.status).toBe('pending-approval')
    })
  })
})
