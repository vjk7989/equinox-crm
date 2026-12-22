// R6.4 edges: a masked role must not confirm a number, and nobody finds what the rules hide.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, any>
const docs = new Map<string, Data>()
const query = (name: string, filters: [string, string, any][], cap = Infinity): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]], cap),
  limit: (count: number) => query(name, filters, count),
  get: async () => {
    const ranged = filters.find(([, op]) => op === '>=')?.[0]
    const found = [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) =>
      op === 'array-contains' ? (data[field] ?? []).includes(value) : op === '>=' ? data[field] >= value : op === '<' ? data[field] < value : data[field] === value))
    // Firestore orders a range query by its field, then by id.
    if (ranged) found.sort((a, b) => (a[1][ranged] < b[1][ranged] ? -1 : a[1][ranged] > b[1][ranged] ? 1 : a[0] < b[0] ? -1 : 1))
    return { docs: found.slice(0, cap).map(([path, data]) => ({ id: path.split('/')[1], data: () => data })) }
  },
})
const db: any = { collection: (name: string) => query(name, []), doc: (path: string) => ({ get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }) }) }

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: {} }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { globalSearch, SCOPE_LIMIT, searchAll } = await import('./search')

const run = (role: string, q: unknown) => searchAll(db, { role, email: `${role}@x.com`, isAdmin: role === 'admin', isHr: false }, q)
const ids = async (role: string, q: unknown) => (await run(role, q)).results.map(hit => hit.id).sort()
const settings = (doc: Data) => docs.set('shared_documents/crm_settings', { doc })
const lead = (id: string, data: Data) => docs.set(`crm_leads/${id}`, { execEmail: 'executive@x.com', visibleTo: ['manager@x.com'], ...data })
const PHONE = '9000012345'

beforeEach(() => docs.clear())

describe.each([['reads all', 'manager', {}], ['team-only', 'manager', { teamOnlyRoles: ['manager'] }], ['own-only', 'executive', {}]] as const)('masked role that %s', (_, role, extra) => {
  beforeEach(() => settings({ security: { maskedRoles: [role], ...extra } }))

  it('gets the same answer for a right and a wrong number, however it is typed', async () => {
    lead('L1', { name: PHONE, phone: PHONE, email: `${PHONE}@x.com` })
    const typed = [(n: string) => n, (n: string) => `+91 ${n}`, (n: string) => `0${n}`, (n: string) => n.split('').join(' '), (n: string) => `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`,
      (n: string) => n.slice(0, 5), (n: string) => n.slice(-5), (n: string) => n.slice(0, 4), (n: string) => n.slice(-4), (n: string) => n.slice(3, 6), (n: string) => `${n}@x.com`,
      (n: string) => [...n].map(d => String.fromCodePoint(0x966 + Number(d))).join(''), (n: string) => [...n].map(d => String.fromCodePoint(0xff10 + Number(d))).join(''),
      (n: string) => [...n].map(d => String.fromCodePoint(0x1d7ce + Number(d))).join(''), (n: string) => `${n.slice(0, 5)}\u2013${n.slice(5)}`, (n: string) => `${n.slice(0, 5)}/${n.slice(5)}`, (n: string) => `${n.slice(0, 4)}\u200b${n.slice(4, 8)}`]
    for (const type of typed) expect(await run(role, type(PHONE)), type(PHONE)).toEqual(await run(role, type('8111167899')))
  })

  it('never shows or matches a number typed in the name in another script', async () => {
    const native = [...PHONE].map(digit => String.fromCodePoint(0x966 + Number(digit))).join('')
    lead('L1', { name: `Asha ${native}`, phone: PHONE })
    expect((await run(role, 'Asha')).results[0]).toMatchObject({ title: 'Asha 90xxxxxx45', phone: '90xxxxxx45' })
    expect(await ids(role, native.slice(0, 4))).toEqual([])
  })

  it('hides a landline of eight digits used as the name', async () => {
    lead('L1', { name: '22001199', phone: '22001199' })
    expect(JSON.stringify(await run(role, '2200'))).not.toContain('22001199')
  })

  it('hides a number in the name written with brackets or a slash', async () => {
    lead('L1', { name: 'Asha (900) 001-2345', phone: PHONE })
    lead('L2', { name: 'Asha 90000/12345', phone: PHONE })
    const shown = JSON.stringify(await run(role, 'Asha'))
    expect(shown).not.toContain('001-2345')
    expect(shown).not.toContain('90000/12345')
  })
})

describe('scope', () => {
  it('takes a number with +91, spaces and brackets from someone who may see it', async () => {
    lead('L1', { name: 'Asha', phone: PHONE })
    for (const q of [PHONE, `+91 ${PHONE}`, '(900) 001-2345', '9000']) expect(await ids('admin', q)).toEqual(['L1'])
  })

  it('never masks admin', async () => {
    settings({ security: { maskedRoles: ['admin'] } })
    lead('L1', { name: 'Asha', phone: PHONE })
    expect((await run('admin', PHONE)).results[0].phone).toBe(PHONE)
  })

  it('finds a customer for accounts without crmReadRoles, and no lead', async () => {
    settings({ permissions: { crmReadRoles: ['manager'] } })
    lead('L1', { name: 'Asha', phone: PHONE })
    docs.set('crm_customers/C1', { applicants: [{ name: 'Asha', phone: PHONE }], phones: [PHONE] })
    expect(await ids('accounts', PHONE)).toEqual(['C1'])
  })

  it('shows an own-only role no one else\'s customer, even by the exact number', async () => {
    docs.set('crm_customers/C1', { applicants: [{ name: 'Asha', phone: PHONE }], phones: [PHONE], execEmail: 'other@x.com' })
    expect(await ids('executive', PHONE)).toEqual([])
  })

  it('needs both the finance role and the commission role for partners', async () => {
    docs.set('crm_partners/ag-1', { name: 'Asha Realty' })
    expect(await ids('accounts', 'asha')).toEqual(['ag-1'])
    settings({ permissions: { financeRoles: ['manager'] } })
    expect(await ids('accounts', 'asha')).toEqual([])
    expect(await ids('manager', 'asha')).toEqual([])
    settings({ finance: { roles: { commission: [] } } })
    expect(await ids('accounts', 'asha')).toEqual([])
  })

  it('answers nothing for empty, one-letter and non-text input', async () => {
    lead('L1', { name: 'Asha' })
    for (const q of [undefined, null, '', '   ', ' a ', 12345, {}, ['Asha']]) expect((await run('admin', q)).results).toEqual([])
    expect(await ids('admin', 'as')).toEqual(['L1'])
  })

  it('says so when a scoped person has more rows than are read', async () => {
    for (let n = 0; n < SCOPE_LIMIT; n += 1) lead(`L${n}`, { name: `Row ${n}` })
    expect((await run('executive', 'asha')).capped).toBe(true)
  })

  it('finds a live lead behind ten archived ones of the same name', async () => {
    for (let n = 0; n < 10; n += 1) lead(`A${n}`, { name: 'Asha', archived: true })
    lead('Z1', { name: 'Asha' })
    expect(await ids('admin', 'Asha')).toEqual(['Z1'])
  })

  it('refuses signed-out, portal, desk and uninvited callers', async () => {
    docs.set('allowlist/manager@x.com', { role: 'manager' })
    docs.set('allowlist/desk@x.com', { role: 'gre-desk' })
    const call = (token?: object) => (globalSearch as any)({ auth: token && { token }, data: null })
    await expect(call()).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call({ email: 'manager@x.com', email_verified: true, portalPartnerId: 'p1' })).rejects.toMatchObject({ code: 'permission-denied' })
    for (const email of ['desk@x.com', 'stranger@x.com']) await expect(call({ email, email_verified: true })).rejects.toMatchObject({ code: 'permission-denied' })
    expect((await call({ email: 'manager@x.com', email_verified: true })).results).toEqual([])
  })
})
