import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_FINANCE } from '../crm/financeSettingsLib'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const vendorsModule = await import('./vendors')
const { vendorSave, vendorArchive, parseVendorInput } = vendorsModule
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const vendors = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_vendors/'))
const good = { name: 'Shree Cement', kindId: 'Material supplier', pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5', state: 'Karnataka', termsDays: 45, bankName: 'HDFC', bankLast4: '1234' }
const ctx = { finance: DEFAULT_FINANCE, kindIds: ['Material supplier'] }

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
})

describe('PAN and GSTIN formats', () => {
  it('lowercase PAN and GSTIN are accepted and stored uppercase', () => {
    expect(parseVendorInput({ ...good, pan: 'abcde1234f', gstin: '29abcde1234f1z5' }, ctx)).toMatchObject({ pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5' })
  })
  it('surrounding whitespace is trimmed', () => {
    expect(parseVendorInput({ ...good, pan: '  ABCDE1234F\t', gstin: ' 29ABCDE1234F1Z5 ' }, ctx)).toMatchObject({ pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5' })
  })
  it('inner whitespace is refused', () => {
    expect(() => parseVendorInput({ ...good, pan: 'ABCDE 1234F' }, ctx)).toThrow(/PAN/)
    expect(() => parseVendorInput({ ...good, gstin: '29ABCDE 1234F1Z5' }, ctx)).toThrow(/GSTIN/)
  })
  it('a PAN one character too long is refused, not cut to 10', () => {
    expect(() => parseVendorInput({ ...good, gstin: '', pan: 'ABCDE1234FZ' }, ctx)).toThrow(/PAN/)
  })
  it('a GSTIN one character too long is refused, not cut to 15', () => {
    expect(() => parseVendorInput({ ...good, gstin: '29ABCDE1234F1Z5X' }, ctx)).toThrow(/GSTIN/)
  })
  it('a GSTIN whose embedded PAN differs from the PAN field is refused, also across case', () => {
    expect(() => parseVendorInput({ ...good, pan: 'abcde1234f', gstin: '29ABCDE1234G1Z5' }, ctx)).toThrow(/does not match/)
  })
  it('PAN and GSTIN are optional; GSTIN alone is accepted', () => {
    expect(parseVendorInput({ ...good, pan: '', gstin: '' }, ctx)).toMatchObject({ pan: '', gstin: '' })
    expect(parseVendorInput({ ...good, pan: '' }, ctx)).toMatchObject({ gstin: '29ABCDE1234F1Z5' })
  })
  it('a non-string PAN is treated as empty, not crashed on', () => {
    expect(parseVendorInput({ ...good, pan: 1234, gstin: '' }, ctx).pan).toBe('')
  })
  it('null input gives a clear invalid-argument', () => {
    expect(() => parseVendorInput(null, ctx)).toThrow(/Name is required/)
  })
  it('terms boundaries: 0 and 3650 allowed, -1 and 3651 refused', () => {
    expect(parseVendorInput({ ...good, termsDays: 0 }, ctx).termsDays).toBe(0)
    expect(parseVendorInput({ ...good, termsDays: 3650 }, ctx).termsDays).toBe(3650)
    expect(() => parseVendorInput({ ...good, termsDays: -1 }, ctx)).toThrow(/terms/)
    expect(() => parseVendorInput({ ...good, termsDays: 3651 }, ctx)).toThrow(/terms/)
  })
})

describe('duplicates', () => {
  it('a lowercase PAN duplicates a stored uppercase one', async () => {
    await call(vendorSave, 'adm@x.com', good)
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'Other', pan: 'abcde1234f', gstin: '' })).rejects.toMatchObject({ code: 'already-exists' })
  })
  it('a GSTIN duplicate with no PAN given is refused', async () => {
    await call(vendorSave, 'adm@x.com', good)
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'Other', pan: '', gstin: ' 29abcde1234f1z5 ' })).rejects.toMatchObject({ code: 'already-exists' })
  })
  it('against an archived vendor is allowed, against a live one refused', async () => {
    fake.docs.set('crm_vendors/OLD', { ...good, archived: true })
    await expect(call(vendorSave, 'adm@x.com', good)).resolves.toHaveProperty('id')
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'Third' })).rejects.toMatchObject({ code: 'already-exists' })
  })
  it('two vendors without PAN or GSTIN are not duplicates', async () => {
    await call(vendorSave, 'adm@x.com', { ...good, pan: '', gstin: '' })
    await expect(call(vendorSave, 'adm@x.com', { ...good, name: 'B', pan: '', gstin: '' })).resolves.toHaveProperty('id')
  })
  it('saving a vendor again with its own PAN is not a duplicate', async () => {
    const { id } = await call(vendorSave, 'adm@x.com', good)
    await expect(call(vendorSave, 'adm@x.com', { ...good, id, termsDays: 10 })).resolves.toEqual({ id })
  })
  it('restoring an archived vendor whose PAN is now used by a live vendor is refused', async () => {
    const first = await call(vendorSave, 'adm@x.com', good)
    await call(vendorArchive, 'adm@x.com', { id: first.id })
    await call(vendorSave, 'adm@x.com', { ...good, name: 'Replacement' })
    await expect(call(vendorArchive, 'adm@x.com', { id: first.id, archived: false })).rejects.toMatchObject({ code: 'already-exists' })
    expect(vendors().filter(([, data]) => data.pan === 'ABCDE1234F' && data.archived !== true)).toHaveLength(1)
  })
})

describe('bank details', () => {
  it('a full account number sent in any field is never stored', async () => {
    const { id } = await call(vendorSave, 'acc@x.com', { ...good, bankAccountNumber: '123456781234', accountNumber: '123456781234', bankAccount: '123456781234', ifsc: 'HDFC0001234' })
    const stored = fake.docs.get(`crm_vendors/${id}`)!
    expect(JSON.stringify(stored)).not.toContain('12345678')
    expect(stored.bankLast4).toBe('1234')
  })
  it('a full account number in bankLast4 is refused, not cut', async () => {
    await expect(call(vendorSave, 'acc@x.com', { ...good, bankLast4: '123456781234' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(vendorSave, 'acc@x.com', { ...good, bankLast4: '123' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(vendors()).toHaveLength(0)
  })
  it('an update cannot sneak the account number in either', async () => {
    const { id } = await call(vendorSave, 'acc@x.com', good)
    await call(vendorSave, 'acc@x.com', { ...good, id, bankAccountNumber: '998877665544' })
    expect(JSON.stringify(fake.docs.get(`crm_vendors/${id}`))).not.toContain('998877')
  })
})

describe('archive is not delete', () => {
  it('the document stays with its data and audit fields', async () => {
    const { id } = await call(vendorSave, 'adm@x.com', good)
    await call(vendorArchive, 'acc@x.com', { id })
    expect(fake.docs.get(`crm_vendors/${id}`)).toMatchObject({ name: 'Shree Cement', pan: 'ABCDE1234F', archived: true, archivedBy: 'acc@x.com', archivedAt: '__ts' })
    expect(vendors()).toHaveLength(1)
  })
  it('the module has no delete callable', () => {
    expect(Object.keys(vendorsModule).filter(name => /delete|remove|purge/i.test(name))).toEqual([])
  })
  it('archive refuses other roles, a missing id and an unknown vendor', async () => {
    const { id } = await call(vendorSave, 'adm@x.com', good)
    await expect(call(vendorArchive, 'exe@x.com', { id })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(vendorArchive, 'adm@x.com', {})).rejects.toMatchObject({ code: 'not-found' })
    await expect(call(vendorArchive, 'adm@x.com', { id: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
    expect(fake.docs.get(`crm_vendors/${id}`)?.archived).toBe(false)
  })
  it('saving an unknown id does not create a vendor', async () => {
    await expect(call(vendorSave, 'adm@x.com', { ...good, id: 'ghost' })).rejects.toMatchObject({ code: 'not-found' })
    expect(vendors()).toHaveLength(0)
  })
})
