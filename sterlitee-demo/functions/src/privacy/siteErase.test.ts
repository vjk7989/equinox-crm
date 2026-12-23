// The search of construction records goes page by page, and reads older history only where a record is marked.
import { describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = createFake()
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
const erase = await import('./erase')

describe('site records in an erase', () => {
  it('are found past the first page and in marked older history only', async () => {
    const PHONE = '9876543210'
    const put = (path: string, data: object) => void fake.docs.set(path, data as never)
    put('allowlist/adm@x.com', { role: 'admin' })
    put('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', name: 'Adm', roleId: 'admin', status: 'Active' }] } })
    put('crm_leads/l1', { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, status: 'new' })
    for (let index = 0; index < 700; index += 1) put(`con_snags/s${String(index).padStart(3, '0')}`, { description: index === 650 ? `Call ${PHONE}` : '', history: [] })
    put('con_reports/marked', { olderHistory: true, history: [] })
    put('con_reports/marked/history/2', { changes: [{ from: PHONE }] })
    put('con_reports/unmarked', { history: [] })
    put('con_reports/unmarked/history/2', { changes: [{ from: PHONE }] })
    await (erase.privacyEraseRequest as unknown as (request: unknown) => Promise<unknown>)({ auth: authed('adm@x.com'), data: { phone: PHONE, reason: 'asked' } })
    const kept = [...fake.docs].find(([path]) => path.startsWith('privacy_requests/'))![1] as unknown as { plan: { kept: string[] } }
    expect(kept.plan.kept.filter(path => path.startsWith('con_'))).toEqual(['con_reports/marked', 'con_snags/s650'])
  })
})
