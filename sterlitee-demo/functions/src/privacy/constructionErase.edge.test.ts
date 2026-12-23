// R10: a customer's number or email written into a construction record. An erase has to find it: change it, hold for it,
// or list it as kept with a reason, as it does for legal records and vendors. Silence is not an answer.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string, public details?: unknown) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
const erase = await import('./erase')

const PHONE = '9876543210'
const call = (fn: unknown, data: unknown) => (fn as (request: unknown) => Promise<any>)({ auth: authed('adm@x.com'), data })
const put = (path: string, data: object) => void fake.current!.docs.set(path, structuredClone(data) as never)
const site = { projectId: 'Park', unitId: 'V1' }

beforeEach(() => {
  fake.current = createFake()
  put('allowlist/adm@x.com', { role: 'admin' })
  put('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', name: 'Adm', roleId: 'admin', status: 'Active' }] } })
  put('crm_leads/l1', { name: 'Asha Rao', phone: `+91 ${PHONE}`, phoneKey: PHONE, email: 'a@y.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
})

describe('an erase of a person named in construction records', () => {
  it('finds the same words in a legal record', async () => {
    put('legal_docs/x', { title: 'Letter', restricted: false, note: `Buyer Asha Rao, ${PHONE}` })
    await call(erase.privacyEraseRequest, { phone: PHONE, reason: 'asked' })
    expect(JSON.stringify([...fake.current!.docs].filter(([path]) => path.startsWith('privacy_requests/')))).toContain('legal_docs/x')
  })
  it.each<[string, string, object]>([
    ['a snag description', 'con_snags/x', { ...site, title: 'Leak', description: `Owner Asha Rao called from ${PHONE}`, status: 'open', history: [] }],
    ['a snag title with an email', 'con_snags/x', { ...site, title: 'Call a@y.com', description: '', status: 'closed', history: [] }],
    ['an older snag text in its history', 'con_snags/x', { ...site, title: 'Leak', description: '', status: 'open', history: [{ field: 'description', from: `Call ${PHONE}`, to: '' }] }],
    ['a daily report', 'con_reports/x', { projectId: 'Park', date: '2026-12-20', work: 'Slab', issues: `Visitor Asha Rao ${PHONE} came to see V1`, labour: [], history: [] }],
    ['an inspection note', 'con_inspections/x', { ...site, results: [], note: `Owner present, 98765 43210` }],
    ['a point of an inspection', 'con_inspections/x', { ...site, results: [{ pointId: 'p', result: 'fail', note: `Owner ${PHONE}` }], note: '' }],
    ['a drawing revision note', 'con_drawings/x', { ...site, title: 'Plan', revisions: [{ n: 1, note: `Changed for a@y.com` }] }],
  ])('%s', async (_name, path, row) => {
    put(path, row)
    const refused = await call(erase.privacyEraseRequest, { phone: PHONE, reason: 'asked' }).then(() => '', error => String(error.message))
    const request = [...fake.current!.docs].filter(([key]) => key.startsWith('privacy_requests/')).map(([, value]) => JSON.stringify(value)).join()
    expect(request.includes(path) || /construction/i.test(refused)).toBe(true)
  })
})
