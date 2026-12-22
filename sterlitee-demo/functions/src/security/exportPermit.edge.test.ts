import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportPermit } from './exportPermit'
import { parseExport, watermark } from './exportPermitLib'
import { fakeDb } from './fakeDb.testutil'

let db = fakeDb()
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))

const call = (email: string, data: unknown = { dataset: 'leads', rows: 1 }, token: object = {}) =>
  (exportPermit as unknown as { run: (value: object) => Promise<{ watermark: string }> }).run({ data, auth: { uid: 'u', token: { email, email_verified: true, name: 'Asha', ...token } } })
const security = (value: unknown) => db.rows.set('shared_documents/crm_settings', { doc: { security: value } })
const log = () => db.list('export_log')
const alerts = () => db.list('notifications')
const NOW = new Date('2026-12-22T10:00:00.000Z')

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  db = fakeDb()
  for (const [email, role] of [['exec@x.com', 'executive'], ['mgr@x.com', 'manager'], ['boss@x.com', 'admin'], ['desk@x.com', 'gre-desk'], ['none@x.com', undefined]] as const) db.rows.set(`allowlist/${email}`, { role })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('who may export', () => {
  it('an empty list means admin only; other datasets stay open', async () => {
    security({ exportRoles: { deals: [] } })
    await expect(call('mgr@x.com', { dataset: 'deals', rows: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call('boss@x.com', { dataset: 'deals', rows: 1 })).resolves.toHaveProperty('watermark')
    await expect(call('info@sterlitee.com', { dataset: 'deals', rows: 1 })).resolves.toHaveProperty('watermark')
    await expect(call('mgr@x.com')).resolves.toHaveProperty('watermark')
    expect(log().map(row => row.permitted)).toEqual([false, true, true, true])
  })

  it('a list of only junk ids closes the dataset, and an account without a role is not on a list', async () => {
    security({ exportRoles: { leads: [null, 'a b'], deals: ['manager', ''] } })
    await expect(call('exec@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call('none@x.com', { dataset: 'deals', rows: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it.each(['constructor', '__proto__', 'toString'])('dataset %s does not read the prototype', async dataset => {
    await expect(call('exec@x.com', { dataset, rows: 1 })).resolves.toHaveProperty('watermark')
  })

  it.each([
    ['portal buyer with a staff email', 'exec@x.com', { portalCustomerId: 'c1' }],
    ['portal buyer with the owner email', 'info@sterlitee.com', { portalCustomerId: 'c1' }],
    ['GRE desk', 'desk@x.com', { firebase: { sign_in_provider: 'custom' } }],
    ['Google token of a password-only account', 'boss@x.com', { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }],
  ])('refuses %s', async (_name, email, token) => {
    await expect(call(email, undefined, token)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('refuses unverified and signed-out callers', async () => {
    await expect(call('exec@x.com', undefined, { email_verified: false })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect((exportPermit as unknown as { run: (value: object) => Promise<unknown> }).run({ data: {} })).rejects.toMatchObject({ code: 'unauthenticated' })
  })
})

describe('input', () => {
  it.each(['', '../x', 'a/b', 'a.b', 'a b', 'leads\n', 'x'.repeat(41), 5, null, ['leads']])('refuses dataset %j', dataset => {
    expect(() => parseExport({ dataset, rows: 1 })).toThrow()
  })
  it.each([1.5, NaN, Infinity, -1, 10_000_001, '5', null])('refuses rows %s', rows => {
    expect(() => parseExport({ dataset: 'leads', rows })).toThrow()
  })
  it('accepts the limits', () => {
    expect(parseExport({ dataset: 'x'.repeat(40), rows: 0 }).rows).toBe(0)
    expect(parseExport({ dataset: 'leads', rows: 10_000_000 }).rows).toBe(10_000_000)
  })
})

describe('hourly limit', () => {
  it('defaults to 20, even with junk settings', async () => {
    security({ exportPerHour: 'lots' })
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => call('exec@x.com')))
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(20)
    expect(log()).toHaveLength(25)
  })

  it('counts one person across email casing, but not other people or role refusals', async () => {
    security({ exportPerHour: 1, exportRoles: { deals: [] } })
    await expect(call('exec@x.com', { dataset: 'deals', rows: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
    await call('exec@x.com')
    await expect(call(' EXEC@X.com ')).rejects.toMatchObject({ code: 'resource-exhausted' })
    await expect(call('mgr@x.com')).resolves.toHaveProperty('watermark')
    expect(new Set(log().map(row => row.by))).toEqual(new Set(['exec@x.com', 'mgr@x.com']))
  })

  it('frees a slot at exactly one hour, not before', async () => {
    security({ exportPerHour: 1 })
    await call('exec@x.com')
    vi.setSystemTime(NOW.getTime() + 3_599_999)
    await expect(call('exec@x.com')).rejects.toMatchObject({ code: 'resource-exhausted' })
    vi.setSystemTime(NOW.getTime() + 3_600_000)
    await expect(call('exec@x.com')).resolves.toHaveProperty('watermark')
  })

  it('zero stops everyone but admin', async () => {
    security({ exportPerHour: 0 })
    await expect(call('exec@x.com')).rejects.toMatchObject({ code: 'resource-exhausted' })
    await expect(call('boss@x.com')).resolves.toHaveProperty('watermark')
  })

  it('survives a damaged counter', async () => {
    db.rows.set('export_limits/exec@x.com', { at: [null, 'junk', 5] })
    await expect(call('exec@x.com')).resolves.toHaveProperty('watermark')
  })
})

describe('log and alert failures', () => {
  it('gives no watermark when the export cannot be logged', async () => {
    db.runTransaction = async () => { throw new Error('down') }
    await expect(call('exec@x.com')).rejects.toThrow('down')
  })

  it('alerts above 500 by default, and never the exporter', async () => {
    await call('boss@x.com', { dataset: 'leads', rows: 500 })
    expect(alerts()).toEqual([])
    await call('boss@x.com', { dataset: 'leads', rows: 501 })
    expect(alerts().map(row => row.toEmail)).toEqual(['info@sterlitee.com'])
  })

  const failFor = (email: string) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const plain = db.doc
    db.doc = path => (path.startsWith('notifications/') && path.endsWith(email) ? { ...plain(path), set: async () => { throw new Error('down') } } : plain(path))
  }

  it('still permits when an alert fails', async () => {
    failFor('info@sterlitee.com')
    await expect(call('exec@x.com', { dataset: 'leads', rows: 501 })).resolves.toHaveProperty('watermark')
  })

  it('still alerts the other admins when one alert fails', async () => {
    failFor('info@sterlitee.com')
    await call('exec@x.com', { dataset: 'leads', rows: 501 })
    expect(alerts().map(row => row.toEmail)).toEqual(['boss@x.com'])
  })
})

describe('watermark', () => {
  it('stays on one line and never starts as a formula', () => {
    const text = watermark('=HYPERLINK("http://e")\r\n=1+1\t', 'a@x.com', NOW)
    expect(text).toBe('Exported by =HYPERLINK("http://e") =1+1 (a@x.com) on 22 Dec 2026, 15:30 IST')
  })
  it.each(['\u0085', '\u2028', '\u2029'])('removes the line break %j', mark => {
    expect(watermark(`A${mark}B`, 'a@x.com', NOW)).not.toContain(mark)
  })
  it('falls back to the email without a usable name, and limits a long one', async () => {
    expect((await call('exec@x.com', undefined, { name: { x: 1 } })).watermark).toContain('Exported by exec@x.com (exec@x.com)')
    expect(watermark(' \n ', 'a@x.com', NOW)).toContain('by a@x.com (a@x.com)')
    expect(watermark('n'.repeat(5000), 'a@x.com', NOW).length).toBeLessThan(160)
  })
})
