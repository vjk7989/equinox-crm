import { beforeEach, expect, it, vi } from 'vitest'
import { exportPermit } from './exportPermit'
import { fakeDb } from './fakeDb.testutil'

let db = fakeDb()
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))

const call = (email: string) => (exportPermit as unknown as { run: (value: object) => Promise<{ watermark: string }> }).run({ data: { dataset: 'gre-register', rows: 2 }, auth: { uid: 'u', token: { email, email_verified: true, name: 'Asha' } } })
beforeEach(() => {
  db = fakeDb()
  for (const [email, role] of [['exec@x.com', 'executive'], ['mgr@x.com', 'manager'], ['boss@x.com', 'admin']]) db.rows.set(`allowlist/${email}`, { role })
})

it.each([
  undefined, null, 'x', {}, { exportRoles: null }, { exportRoles: 'manager' }, { exportRoles: {} }, { exportRoles: { 'gre-register': 'manager' } },
  { exportRoles: { 'gre-register': [] } }, { exportRoles: { 'gre-register': ['manager', 'executive', 'admin'] } },
])('GRE register: only an admin gets a permit when security is %j', async security => {
  db.rows.set('shared_documents/crm_settings', { doc: { security } })
  for (const email of ['mgr@x.com', 'exec@x.com']) await expect(call(email)).rejects.toMatchObject({ code: 'permission-denied' })
  await expect(call('boss@x.com')).resolves.toHaveProperty('watermark')
  expect(db.list('export_log').map(row => row.permitted)).toEqual([false, false, true])
})
