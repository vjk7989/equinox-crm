import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_FINANCE } from '../crm/financeSettingsLib'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { vendorSave, vendorArchive, parseVendorInput, PAN_PATTERN, GSTIN_PATTERN } = await import('./vendors')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)(as(email, data))
const vendors = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_vendors/'))
const good = { name: 'Shree Cement', kindId: 'Material supplier', pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5', state: 'Karnataka', termsDays: 45, bankName: 'HDFC', bankLast4: '1234' }

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
})

describe('vendor formats', () => {
  it('checks PAN and GSTIN shapes', () => {
    expect(PAN_PATTERN.test('ABCDE1234F')).toBe(true)
    expect(PAN_PATTERN.test('abcde1234f')).toBe(false)
    expect(GSTIN_PATTERN.test('29ABCDE1234F1Z5')).toBe(true)
    expect(GSTIN_PATTERN.test('29ABCDE1234F1X5')).toBe(false)
  })
  it('refuses a GSTIN that does not carry the PAN and long bank numbers', () => {
    const ctx = { finance: DEFAULT_FINANCE, kindIds: ['Material supplier'] }
    expect(() => parseVendorInput({ ...good, gstin: '29ZZZZZ9999Z1Z5' }, ctx)).toThrow(/does not match/)
    expect(() => parseVendorInput({ ...good, bankLast4: '12345678' }, ctx)).toThrow(/last 4/)
  })
})

describe('vendorSave', () => {
  it('lets accounts create a vendor and keeps only the last 4 of the account', async () => {
    const out = await call(vendorSave, 'acc@x.com', good)
    expect(vendors()).toHaveLength(1)
    expect(fake.docs.get(`crm_vendors/${out.id}`)).toMatchObject({ name: 'Shree Cement', pan: 'ABCDE1234F', bankLast4: '1234', archived: false, termsDays: 45 })
  })
  it('refuses other roles, bad kinds and bad numbers', async () => {
    await expect(call(vendorSave, 'exe@x.com', good)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(vendorSave, 'adm@x.com', { ...good, kindId: 'Nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(vendorSave, 'adm@x.com', { ...good, pan: 'BAD' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(vendors()).toHaveLength(0)
  })
  it('refuses a duplicate PAN or GSTIN, but allows it again once the first is archived', async () => {
    const first = await call(vendorSave, 'adm@x.com', good)
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'Other' })).rejects.toMatchObject({ code: 'already-exists' })
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'Other', pan: 'ZZZZZ9999Z', gstin: '29ABCDE1234F1Z5' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await call(vendorArchive, 'adm@x.com', { id: first.id })
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'Other' })).resolves.toHaveProperty('id')
  })
  it('updates in place but not an archived vendor', async () => {
    const { id } = await call(vendorSave, 'adm@x.com', good)
    await call(vendorSave, 'adm@x.com', { ...good, id, name: 'Renamed' })
    expect(fake.docs.get(`crm_vendors/${id}`)?.name).toBe('Renamed')
    await call(vendorArchive, 'adm@x.com', { id })
    await expect(call(vendorSave, 'adm@x.com', { ...good, id })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('vendorArchive', () => {
  it('archives without deleting and can restore', async () => {
    const { id } = await call(vendorSave, 'adm@x.com', good)
    await call(vendorArchive, 'adm@x.com', { id })
    expect(fake.docs.get(`crm_vendors/${id}`)).toMatchObject({ archived: true, archivedBy: 'adm@x.com' })
    await call(vendorArchive, 'adm@x.com', { id, archived: false })
    expect(fake.docs.get(`crm_vendors/${id}`)?.archived).toBe(false)
  })
})
