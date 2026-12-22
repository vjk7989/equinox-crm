import { beforeEach, describe, expect, it, vi } from 'vitest'
import { exportPermit } from './exportPermit'
import { watermark } from './exportPermitLib'
import { fakeDb } from './fakeDb.testutil'

let db = fakeDb()
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))

const call = (email: string, data: unknown) =>
  (exportPermit as unknown as { run: (value: object) => Promise<{ watermark: string }> }).run({ data, auth: { uid: email, token: { email, email_verified: true, name: 'Asha' } } })
const security = (value: object) => db.rows.set('shared_documents/crm_settings', { doc: { security: value } })
const alerts = () => db.list('notifications')

beforeEach(() => {
  db = fakeDb()
  db.rows.set('allowlist/exec@x.com', { role: 'executive' })
  db.rows.set('allowlist/boss@x.com', { role: 'admin' })
})

describe('exportPermit', () => {
  it('lets any listed role export a dataset with no rule, logs it and returns the watermark', async () => {
    const result = await call('exec@x.com', { dataset: 'leads', rows: 3 })
    expect(result.watermark).toMatch(/^Exported by Asha \(exec@x\.com\) on \d{2} \w{3} \d{4}, \d{2}:\d{2} IST$/)
    expect(db.list('export_log')).toMatchObject([{ by: 'exec@x.com', role: 'executive', dataset: 'leads', rows: 3, permitted: true }])
    expect(alerts()).toEqual([])
  })

  it('refuses and logs a role not on the dataset, but always allows admin', async () => {
    security({ exportRoles: { leads: ['manager'] } })
    await expect(call('exec@x.com', { dataset: 'leads', rows: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(db.list('export_log')).toMatchObject([{ permitted: false }])
    await expect(call('boss@x.com', { dataset: 'leads', rows: 1 })).resolves.toHaveProperty('watermark')
  })

  it('holds the hourly limit across parallel requests and frees it after an hour', async () => {
    security({ exportPerHour: 2 })
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => call('exec@x.com', { dataset: 'leads', rows: 1 })))
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(2)
    expect(results.find(item => item.status === 'rejected')).toMatchObject({ reason: { code: 'resource-exhausted' } })
    expect(db.list('export_log').map(row => row.permitted)).toEqual([true, true, false, false])
    db.rows.set('export_limits/exec@x.com', { at: [new Date(Date.now() - 3_600_001).toISOString()] })
    await expect(call('exec@x.com', { dataset: 'leads', rows: 1 })).resolves.toHaveProperty('watermark')
    for (let i = 0; i < 3; i++) await expect(call('boss@x.com', { dataset: 'leads', rows: 1 })).resolves.toHaveProperty('watermark')
  })

  it('notifies admins above the row count', async () => {
    security({ exportAlertRows: 10 })
    await call('exec@x.com', { dataset: 'leads', rows: 10 })
    expect(alerts()).toEqual([])
    await call('exec@x.com', { dataset: 'leads', rows: 11 })
    expect(alerts().map(row => row.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
    expect(alerts()[0]).toMatchObject({ kind: 'export_alert', title: 'Asha exported 11 rows of leads', read: false })
  })

  it('rejects bad input and strangers', async () => {
    for (const data of [null, { dataset: 'a/b', rows: 1 }, { dataset: 'leads', rows: -1 }, { dataset: 'leads' }]) await expect(call('exec@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('other@x.com', { dataset: 'leads', rows: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('writes the time in India time', () => {
    expect(watermark('A\nB', 'a@x.com', new Date('2026-12-31T20:00:00Z'))).toBe('Exported by A B (a@x.com) on 01 Jan 2027, 01:30 IST')
  })
})
