import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_FINANCE, sanitizeFinance } from '../crm/financeSettingsLib'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { loadFinance, requireFinance } = await import('./financeAccess')
const signed = (email: string, extra: Record<string, unknown> = {}) => ({ auth: { token: { email, email_verified: true, ...extra } }, data: {} }) as never
const finance = (roles: Record<string, unknown>) => fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles } } })

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('allowlist/desk@x.com', { role: 'gre-desk' })
})

describe('loadFinance', () => {
  it('no settings document gives the defaults', async () => {
    expect(await loadFinance(fake.db)).toEqual(DEFAULT_FINANCE)
  })
  it('a damaged finance value gives the defaults', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: 'garbage' } })
    expect(await loadFinance(fake.db)).toEqual(DEFAULT_FINANCE)
  })
})

describe('requireFinance', () => {
  it('no auth is unauthenticated', async () => {
    await expect(requireFinance(fake.db, { data: {} } as never, 'recordBill')).rejects.toMatchObject({ code: 'unauthenticated' })
  })
  it('an unverified email is unauthenticated', async () => {
    await expect(requireFinance(fake.db, { auth: { token: { email: 'acc@x.com', email_verified: false } }, data: {} } as never, 'recordBill')).rejects.toMatchObject({ code: 'unauthenticated' })
  })
  it('someone not on the allowlist is refused', async () => {
    await expect(requireFinance(fake.db, signed('nobody@x.com'), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('a portal customer token is refused even with an allowlisted email', async () => {
    await expect(requireFinance(fake.db, signed('acc@x.com', { portalCustomerId: 'C1' }), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('wrong roles are refused by default (executive, manager, gre-desk)', async () => {
    for (const email of ['exe@x.com', 'mgr@x.com', 'desk@x.com']) await expect(requireFinance(fake.db, signed(email), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('accounts is allowed by default for every key', async () => {
    for (const key of ['viewFinance', 'recordBill', 'requestPayment', 'recordPayment', 'setBudget'] as const) await expect(requireFinance(fake.db, signed('acc@x.com'), key)).resolves.toMatchObject({ actor: { role: 'accounts' } })
  })
  it('admin is always allowed, even when the stored roles drop admin', async () => {
    finance({ recordBill: ['accounts'], setBudget: [], recordPayment: ['manager'] })
    for (const key of ['recordBill', 'setBudget', 'recordPayment'] as const) await expect(requireFinance(fake.db, signed('adm@x.com'), key)).resolves.toMatchObject({ actor: { role: 'admin' } })
  })
  it('the sanitized stored roles put admin back', () => {
    expect(sanitizeFinance({ roles: { recordBill: ['accounts'] } }).roles.recordBill).toContain('admin')
    expect(sanitizeFinance({ roles: { recordBill: [] } }).roles.recordBill).toEqual(['admin'])
  })
  it('removing accounts from a key refuses accounts for that key only', async () => {
    finance({ setBudget: ['admin'] })
    await expect(requireFinance(fake.db, signed('acc@x.com'), 'setBudget')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(requireFinance(fake.db, signed('acc@x.com'), 'recordBill')).resolves.toBeDefined()
  })
  it('a role the admin adds is allowed for that key', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { requestPayment: ['manager'] } }, permissions: { financeRoles: ['manager'] } } }) // financeRoles gate: the role must be listed there too
    await expect(requireFinance(fake.db, signed('mgr@x.com'), 'requestPayment')).resolves.toBeDefined()
    await expect(requireFinance(fake.db, signed('mgr@x.com'), 'recordPayment')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('a non-array stored role list falls back to the default, not open access', async () => {
    finance({ recordBill: 'executive' })
    await expect(requireFinance(fake.db, signed('exe@x.com'), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(requireFinance(fake.db, signed('acc@x.com'), 'recordBill')).resolves.toBeDefined()
  })
  it('uses the passed settings instead of loading them', async () => {
    const passed = sanitizeFinance({ roles: { recordBill: ['executive'] } })
    // The outer financeRoles gate must also list the role (added with the financeRoles ruling).
    fake.docs.set('shared_documents/crm_settings', { doc: { permissions: { financeRoles: ['executive'] } } })
    await expect(requireFinance(fake.db, signed('exe@x.com'), 'recordBill', passed)).resolves.toMatchObject({ finance: passed })
  })
})

describe('permissions.financeRoles gate', () => {
  it('a role allowed by the per-action list but missing from financeRoles is refused', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { recordBill: ['manager'] } }, permissions: { financeRoles: ['accounts'] } } })
    await expect(requireFinance(fake.db, signed('mgr@x.com'), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('adding the role to financeRoles lets it through, and admin is always in', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { recordBill: ['manager'] } }, permissions: { financeRoles: ['manager'] } } })
    await expect(requireFinance(fake.db, signed('mgr@x.com'), 'recordBill')).resolves.toBeTruthy()
    fake.docs.set('shared_documents/crm_settings', { doc: { permissions: { financeRoles: [] } } })
    await expect(requireFinance(fake.db, signed('adm@x.com'), 'recordBill')).resolves.toBeTruthy()
    await expect(requireFinance(fake.db, signed('acc@x.com'), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('without a stored list the default is admin and accounts', async () => {
    await expect(requireFinance(fake.db, signed('acc@x.com'), 'recordBill')).resolves.toBeTruthy()
  })
})

describe('requireFinance with a custom role', () => {
  const setup = (financeRoles: string[]) => {
    fake.docs.set('allowlist/eng@x.com', { role: 'site-engineer' })
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { recordBill: ['site-engineer'] } }, permissions: { financeRoles } } })
  }
  it('is allowed when it is in both the outer gate and the key list', async () => {
    setup(['site-engineer'])
    await expect(requireFinance(fake.db, signed('eng@x.com'), 'recordBill')).resolves.toMatchObject({ actor: { role: 'site-engineer' } })
    await expect(requireFinance(fake.db, signed('eng@x.com'), 'recordPayment')).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('is denied when it is in the key list but not in permissions.financeRoles', async () => {
    setup(['accounts'])
    await expect(requireFinance(fake.db, signed('eng@x.com'), 'recordBill')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})
