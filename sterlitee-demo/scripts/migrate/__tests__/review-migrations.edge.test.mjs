import { existsSync, readFileSync, rmSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { runMigration } from '../lib.mjs'
import * as m10 from '../m10-access-activate.mjs'
import * as m11 from '../m11-test-data.mjs'
import * as m12 from '../m12-loss-backfill.mjs'
import * as m13 from '../m13-task-respread.mjs'
import * as m14 from '../m14-lists-clean.mjs'
import { cityMapCsv, parseCityMap } from '../m1-leads-clean.mjs'

// Review-reply (RR-D1..D7) edge cases. These migrations run on live data, so the safety rails are probed first.
const written = []
afterAll(() => { for (const file of written) if (existsSync(file)) rmSync(file) })
const track = result => { written.push(result.file); return result }

const PII = ['ann@x.com', 'Ann Kumar', '9876500001', 'demo@x.com', 'Just a test', 'qa@x.com', 'Ravi Realty', 'ravi@gmail.com']
const noPii = value => { const json = JSON.stringify(value); for (const item of PII) expect(json, item).not.toContain(item) }
const paths = writes => writes.map(write => write.update.name.split('/documents/')[1])
const fieldsOf = write => write.updateMask?.fieldPaths ?? Object.keys(write.update.fields)

// --- fixtures (each yields at least one write) ---
const m10Data = () => ({
  access: { doc: { roles: [{ id: 'executive', label: 'Executive' }], users: [
    { name: 'Ann Kumar', email: ' Ann@X.com ', phone: '9876500001', roleId: 'executive', status: 'Invited' },
    { name: 'Never', email: 'never@x.com', roleId: 'executive', status: 'Invited' },
    { name: 'Gone', email: 'gone@x.com', roleId: 'executive', status: 'Deactivated' },
    { name: 'Live', email: 'live@x.com', roleId: 'executive', status: 'Active' },
  ], overrides: {} } },
  logs: [{ id: 'a1', data: { event: 'login', email: 'ann@x.com' } }, { id: 'a2', data: { event: 'login', email: 'GONE@x.com' } }, { id: 'a3', data: { event: 'logout', email: 'never@x.com' } }],
  authEmails: [],
})
const m11Data = () => ({
  leads: [{ id: m11.LEAD_ID, data: { name: 'Just a test', phone: '9876500001' } }, { id: 'L-1', data: { name: 'Ann Kumar' } }],
  visits: [{ id: m11.VISIT_ID, data: { leadId: m11.LEAD_ID, status: 'Scheduled' } }],
  tasks: [{ id: 'T-1', data: { leadId: m11.LEAD_ID, status: 'Open' } }, { id: 'T-2', data: { leadId: m11.LEAD_ID, status: 'Done' } }],
  deals: [{ id: m11.DEAL_ID, data: { customer: 'demo', stage: 'Enquiry' } }],
  access: { doc: {
    users: [{ name: 'Demo', email: 'demo@x.com', roleId: 'executive', status: 'Active' }, ...Array.from({ length: 8 }, (_, i) => ({ name: `U${i}`, email: `u${i}@x.com`, roleId: 'executive', status: 'Active' })), { name: 'QA tester', email: 'qa@x.com', roleId: 'manager', status: 'Active' }],
    roles: [{ id: 'custom-1', label: 'sales' }, { id: 'custom-2', label: 'demo' }], overrides: {},
  } },
  dealsDoc: { doc: { added: [{ id: m11.DEAL_ID }, { id: 'D-2' }] } },
})
const lossSettings = (falseFlag = false) => ({ doc: { statuses: [
  { id: 'new', label: 'New' }, { id: 'lost', label: 'Lost', needsLossReason: true }, { id: m12.FALSE_ENQUIRY_ID, label: 'False enquiry', ...(falseFlag ? { needsLossReason: true } : {}) },
], lossReasons: ['r-price'], other: 'kept' } })
const m12Data = () => ({
  leads: [{ id: 'L1', data: { name: 'Ann Kumar', phone: '9876500001', status: 'lost', migratedAt: '2026-01-01T00:00:00Z' } }],
  activities: [], leadSettings: lossSettings(),
})
// Monday 21 Dec 2026, 09:00 IST
const MON_0900 = new Date('2026-12-21T03:30:00Z')
const task = (id, start, extra = {}) => ({ id, data: { status: 'Open', backfilled: true, start, end: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(), execEmail: 'ann@x.com', ...extra } })
const m13Data = () => ({ tasks: [task('T1', '2026-12-01T05:00:00Z')], crmSettings: null })
const m14Data = () => ({ leads: [{ id: 'L1', data: { city: 'blr', partner: 'Ravi Realty' } }], crmSettings: { doc: { lists: {} } }, lists: { cities: [], channelPartners: [] } })

const MIGRATIONS = [
  ['m10', () => m10.buildPlan(m10Data(), MON_0900)],
  ['m11', () => m11.buildPlan(m11Data(), {}, MON_0900)],
  ['m12', () => m12.buildPlan(m12Data(), MON_0900)],
  ['m13', () => m13.buildPlan(m13Data(), MON_0900)],
  ['m14', () => { const plan = m14.buildPlan(m14Data(), { cityMap: { blr: 'Bengaluru' }, cpMap: { 'Ravi Realty': 'Ravi' } }, MON_0900); return { report: plan.report, writes: plan.writes } }],
]

const recorder = (marker = null) => {
  const log = []
  const client = { get: vi.fn(async () => { log.push('get'); return marker }), list: vi.fn(async () => []), commit: vi.fn(async () => { log.push('commit') }) }
  return { log, client }
}

describe('all review migrations: harness safety', () => {
  for (const [name, plan] of MIGRATIONS) {
    it(`${name}: the plan has writes, but a dry run (no flags) commits nothing and verifies no backup`, async () => {
      expect(plan().writes.length).toBeGreaterThan(0)
      const { client } = recorder()
      const run = vi.fn(() => 'gs://b/x')
      const result = track(await runMigration(`rr-edge-${name}-dry`, [], async () => plan(), { client, run }))
      expect(client.commit).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
      expect(result.applied).toBe(false)
      expect(result.report.mode).toBe('dry-run')
    })
    it(`${name}: --apply checks the backup before the marker or any write`, async () => {
      const { log, client } = recorder()
      const run = vi.fn(() => { log.push('backup'); return 'gs://b/x/obj' })
      track(await runMigration(`rr-edge-${name}-apply`, ['--apply', '--backup=gs://b/x'], async () => plan(), { client, run }))
      expect(log[0]).toBe('backup')
      expect(log.indexOf('commit')).toBeGreaterThan(0)
    })
    it(`${name}: a missing backup stops --apply with nothing committed`, async () => {
      const { client } = recorder()
      await expect(runMigration(`rr-edge-${name}-nobk`, ['--apply', '--backup=gs://b/x'], async () => plan(), { client, run: () => { throw new Error('404') } })).rejects.toThrow(/Backup/)
      expect(client.commit).not.toHaveBeenCalled()
    })
    it(`${name}: --apply without --backup is refused before planning`, async () => {
      const spy = vi.fn(async () => plan())
      await expect(runMigration(`rr-edge-${name}-nob`, ['--apply'], spy, { client: recorder().client })).rejects.toThrow(/backup/)
      expect(spy).not.toHaveBeenCalled()
    })
    it(`${name}: a second --apply after the marker is a no-op`, async () => {
      const { client } = recorder({ id: name })
      const result = track(await runMigration(`rr-edge-${name}-again`, ['--apply', '--backup=gs://b/x'], async () => plan(), { client, run: () => 'x' }))
      expect(result.applied).toBe(false)
      expect(client.commit).not.toHaveBeenCalled()
    })
    it(`${name}: the report (and the report file) carry no names, phones or emails`, async () => {
      const result = track(await runMigration(`rr-edge-${name}-pii`, [], async () => plan(), { client: recorder().client }))
      noPii(result.report)
      noPii(JSON.parse(readFileSync(result.file, 'utf8')))
    })
  }
})

describe('m10 Invited -> Active', () => {
  it('flips only an Invited user who signed in, matching email case and spaces', () => {
    const { report, writes } = m10.buildPlan(m10Data(), MON_0900)
    expect(report.flipped).toEqual([{ in: 'users', idx: 0 }])
    const doc = writes[0].update.fields.doc.mapValue.fields
    const statuses = doc.users.arrayValue.values.map(v => v.mapValue.fields.status.stringValue)
    expect(statuses).toEqual(['Active', 'Invited', 'Deactivated', 'Active'])
  })
  it('a Deactivated user with a login is never touched', () => {
    const { report } = m10.buildPlan(m10Data(), MON_0900)
    expect(report.flipped.some(item => item.idx === 2)).toBe(false)
  })
  it('a non-login event (logout) does not count as signed in', () => {
    const data = m10Data()
    data.logs = [{ id: 'x', data: { event: 'logout', email: 'ann@x.com' } }, { id: 'y', data: { event: 'Login ', email: 'ann@x.com' } }]
    expect(m10.buildPlan(data).writes).toEqual([])
  })
  it('an Auth sign-in with an upper-case email counts; lastLoginAt 0 or missing does not', async () => {
    const pages = { '': { users: [{ email: 'ANN@X.COM', lastLoginAt: '1700000000000' }, { email: 'never@x.com', lastLoginAt: '0' }, { email: 'live@x.com' }], nextPageToken: 'p2' }, p2: { users: [{ localId: 'no-email', lastLoginAt: '5' }] } }
    const fetchPage = vi.fn(async token => pages[token])
    const emails = await m10.authSignedIn(fetchPage)
    expect(emails).toEqual(['ann@x.com'])
    expect(fetchPage).toHaveBeenCalledTimes(2)
    const data = m10Data(); data.logs = []; data.authEmails = emails
    expect(m10.buildPlan(data).report.flipped).toEqual([{ in: 'users', idx: 0 }])
  })
  it('override keys are matched case-insensitively and a Deactivated override is left as it is', () => {
    const access = { doc: { users: [{ email: 'x@x.com', status: 'Invited' }], overrides: { 'Mixed@X.com': { status: 'Invited' }, 'x@x.com': { status: 'Deactivated' } } } }
    const { doc } = m10.flipInvited(access.doc, new Set(['mixed@x.com', 'x@x.com']))
    expect(doc.overrides['Mixed@X.com'].status).toBe('Active')
    expect(doc.overrides['x@x.com'].status).toBe('Deactivated')
  })
  it('keeps the other access fields and writes only doc/updatedAt/updatedBy', () => {
    const { writes } = m10.buildPlan(m10Data(), MON_0900)
    expect(fieldsOf(writes[0])).toEqual(['doc', 'updatedAt', 'updatedBy'])
    expect(writes[0].update.fields.doc.mapValue.fields.roles).toBeDefined()
  })
  it('a re-run on the flipped document finds 0', () => {
    const first = m10.buildPlan(m10Data(), MON_0900)
    const data = m10Data()
    data.access.doc.users[0].status = 'Active'
    expect(first.writes).toHaveLength(1)
    expect(m10.buildPlan(data).writes).toEqual([])
  })
  it('a missing or empty access document writes nothing', () => {
    expect(m10.buildPlan({ access: null, logs: [], authEmails: ['a@x.com'] }).writes).toEqual([])
    expect(m10.buildPlan({ access: { doc: {} }, logs: [], authEmails: [] }).writes).toEqual([])
  })
})

describe('m11 test data', () => {
  it('never hard-deletes: every write is an update patch with a mask, the lead and deal only get archive fields', () => {
    const { writes } = m11.buildPlan(m11Data(), {}, MON_0900)
    expect(writes.every(write => write.update && write.updateMask && !('delete' in write))).toBe(true)
    for (const id of [`crm_leads/${m11.LEAD_ID}`, `crm_deals/${m11.DEAL_ID}`]) {
      const write = writes.find(item => item.update.name.endsWith(id))
      expect(fieldsOf(write)).toEqual(['archived', 'archivedAt', 'archivedBy', 'updatedBy'])
    }
  })
  it('touches only the listed ids', () => {
    expect(paths(m11.buildPlan(m11Data(), {}, MON_0900).writes).sort()).toEqual([`crm_deals/${m11.DEAL_ID}`, `crm_leads/${m11.LEAD_ID}`, 'crm_tasks/T-1', `crm_visits/${m11.VISIT_ID}`, 'shared_documents/access', 'shared_documents/deals'].sort())
  })
  const refusals = [
    ['lead missing', data => { data.leads = [] }, /lead .* not found/],
    ['lead renamed to a real person', data => { data.leads[0].data.name = 'Ann Kumar' }, /no longer looks like test/],
    ['lead name blank', data => { data.leads[0].data.name = undefined }, /no longer looks like test/],
    ['visit missing', data => { data.visits = [] }, /visit .* not found/],
    ['visit moved to another lead', data => { data.visits[0].data.leadId = 'L-1' }, /does not belong/],
    ['deal missing', data => { data.deals = [] }, /deal .* not found/],
    ['deal customer changed', data => { data.deals[0].data.customer = 'Ann Kumar' }, /no longer looks like test/],
    ['demo login replaced at idx 0', data => { data.access.doc.users[0] = { name: 'Ann Kumar', email: 'ann@x.com', status: 'Active' } }, /access user 0/],
    ['access document missing', data => { data.access = null }, /access document/],
    ['access users missing', data => { delete data.access.doc.users }, /access users/],
    ['two demo roles', data => { data.access.doc.roles.push({ id: 'custom-3', label: 'Demo' }) }, /more than one demo role/],
    ['a user still has the demo role', data => { data.access.doc.users[3].roleId = 'custom-2' }, /in use by 1/],
    ['a deactivated user still has the demo role', data => { data.access.doc.users[3] = { ...data.access.doc.users[3], roleId: 'custom-2', status: 'Deactivated' } }, /in use/],
    ['an override still gives the demo role', data => { data.access.doc.overrides = { 'u5@x.com': { roleId: 'custom-2' } } }, /in use by 1/],
  ]
  for (const [label, mutate, error] of refusals) {
    it(`refuses: ${label}`, () => {
      const data = m11Data()
      mutate(data)
      expect(() => m11.buildPlan(data, {}, MON_0900)).toThrow(error)
    })
  }
  it('without --qa the QA user is untouched; with --qa but idx 9 not the QA account it refuses', () => {
    const plain = m11.buildPlan(m11Data(), {}, MON_0900)
    expect(plain.authDisable).toEqual(['demo@x.com'])
    const users = plain.writes.find(write => write.update.name.endsWith('shared_documents/access')).update.fields.doc.mapValue.fields.users.arrayValue.values
    expect(users[9].mapValue.fields.status.stringValue).toBe('Active')
    const data = m11Data()
    data.access.doc.users[9] = { name: 'Ann Kumar', email: 'ann@x.com', status: 'Active' }
    expect(() => m11.buildPlan(data, { qa: true })).toThrow(/access user 9/)
    expect(m11.buildPlan(data).authDisable).toEqual(['demo@x.com'])
  })
  it('a re-run on the applied state plans 0 writes', () => {
    const data = m11Data()
    data.leads[0].data.archived = true
    data.visits[0].data.status = 'Cancelled'
    data.tasks[0].data.status = 'Cancelled'
    data.deals[0].data.archived = true
    data.dealsDoc.doc.added = [{ id: 'D-2' }]
    data.access.doc.users[0].status = 'Deactivated'
    data.access.doc.roles = [{ id: 'custom-1', label: 'sales' }]
    expect(m11.buildPlan(data, {}, MON_0900).writes).toEqual([])
  })
  it('disableAccounts: no emails means no Auth call; it only disables accounts the lookup found', async () => {
    const request = vi.fn(async url => (url.endsWith(':lookup') ? { users: [{ localId: 'u1' }] } : {}))
    expect(await m11.disableAccounts([], request)).toBe(0)
    expect(request).not.toHaveBeenCalled()
    expect(await m11.disableAccounts(['demo@x.com', 'gone@x.com'], request)).toBe(1)
    expect(request).toHaveBeenLastCalledWith(expect.stringMatching(/accounts:update$/), { localId: 'u1', disableUser: true })
    expect(await m11.disableAccounts(['x@x.com'], vi.fn(async () => ({})))).toBe(0)
  })
  it('a dry run never reaches the Auth step: applied is false, so main() skips disableAccounts', async () => {
    let auth = []
    const result = track(await runMigration('rr-edge-m11-auth', [], async () => { const plan = m11.buildPlan(m11Data(), {}, MON_0900); auth = plan.authDisable; return plan }, { client: recorder().client }))
    expect(auth).toEqual(['demo@x.com'])
    expect(result.applied).toBe(false)
  })
  it('partial failure: the Auth update throwing surfaces as an error (Firestore is already committed)', async () => {
    const request = vi.fn(async url => { if (url.endsWith(':lookup')) return { users: [{ localId: 'u1' }] }; throw new Error('403') })
    await expect(m11.disableAccounts(['demo@x.com'], request)).rejects.toThrow('403')
  })
  // BUG: after a partial failure the user is Deactivated in Firestore, so a --force re-run plans no Auth disable and the login stays enabled.
  it('partial failure recovery: a re-run still disables Auth for a target already Deactivated in Firestore', () => {
    const data = m11Data()
    data.access.doc.users[0].status = 'Deactivated'
    expect(m11.buildPlan(data, {}, MON_0900).authDisable).toEqual(['demo@x.com'])
  })
})

describe('m12 loss backfill', () => {
  const leadWrites = writes => writes.filter(write => write.update.name.includes('/crm_leads/'))
  it('never writes lossReason or status', () => {
    const data = m12Data()
    data.leads.push({ id: 'L2', data: { status: m12.FALSE_ENQUIRY_ID, created: '2025-05-01T00:00:00Z', lossReason: 'r-price' } })
    const writes = leadWrites(m12.buildPlan(data, MON_0900).writes)
    expect(writes).toHaveLength(2)
    for (const write of writes) {
      expect(fieldsOf(write)).not.toContain('lossReason')
      expect(fieldsOf(write)).not.toContain('status')
      expect(Object.keys(write.update.fields)).toEqual(fieldsOf(write))
    }
  })
  it('lostAt falls back to created when there is no activity and no migratedAt; neither means skipped', () => {
    const leads = [{ id: 'C', data: { status: 'lost', created: '2025-03-04T05:06:07Z' } }, { id: 'N', data: { status: 'lost' } }, { id: 'B', data: { status: 'lost', migratedAt: 'not a date', created: '' } }]
    const { report, writes } = m12.buildPlan({ leads, activities: [], leadSettings: lossSettings(true) }, MON_0900)
    expect(report.bySource).toEqual({ activity: 0, migratedAt: 0, created: 1 })
    expect(report.skipped.noDate).toBe(2)
    expect(paths(writes)).toEqual(['crm_leads/C'])
    expect(writes[0].update.fields.lostAt.stringValue).toBe('2025-03-04T05:06:07.000Z')
  })
  it('uses the latest status change into the current status, ignoring other leads and other target statuses', () => {
    const lead = { id: 'L', data: { status: 'lost', migratedAt: '2026-01-01T00:00:00Z' } }
    const activities = [
      { id: 'a', data: { lead_id: 'L', kind: 'status', at: '2026-02-01T00:00:00Z', meta: { to: 'lost' } } },
      { id: 'b', data: { lead_id: 'L', kind: 'status', at: '2026-03-01T00:00:00Z', meta: { to: 'lost' } } },
      { id: 'c', data: { lead_id: 'L', kind: 'status', at: '2026-04-01T00:00:00Z', meta: { to: 'new' } } },
      { id: 'd', data: { lead_id: 'X', kind: 'status', at: '2026-05-01T00:00:00Z', meta: { to: 'lost' } } },
      { id: 'e', data: { lead_id: 'L', kind: 'note', at: '2026-06-01T00:00:00Z', meta: { to: 'lost' } } },
    ]
    expect(m12.lostAtFor(lead, activities)).toEqual({ at: '2026-03-01T00:00:00.000Z', from: 'activity' })
  })
  it('a lead that already has lostAt is untouched, and lossFrom is only set when unset', () => {
    const leads = [{ id: 'HAS', data: { status: 'lost', lostAt: '2026-01-01T00:00:00Z', created: '2025-01-01T00:00:00Z' } }, { id: 'FROM', data: { status: 'lost', lossFrom: 'nego', created: '2025-01-01T00:00:00Z' } }, { id: 'EMPTY', data: { status: 'lost', lossFrom: '', created: '2025-01-01T00:00:00Z' } }]
    const { report, writes } = m12.buildPlan({ leads, activities: [], leadSettings: lossSettings(true) }, MON_0900)
    expect(report.skipped.alreadyHasLostAt).toBe(1)
    expect(paths(writes)).toEqual(['crm_leads/FROM', 'crm_leads/EMPTY'])
    expect(writes.every(write => !fieldsOf(write).includes('lossFrom'))).toBe(true)
  })
  it('non-loss statuses are never candidates', () => {
    const leads = [{ id: 'N', data: { status: 'new', created: '2025-01-01T00:00:00Z' } }, { id: 'U', data: { status: 'unknown', created: '2025-01-01T00:00:00Z' } }]
    expect(m12.buildPlan({ leads, activities: [], leadSettings: lossSettings(true) }).writes).toEqual([])
  })
  it('the False-enquiry flag is merged into the settings doc: other statuses, order and fields kept', () => {
    const { writes } = m12.buildPlan({ leads: [], activities: [], leadSettings: lossSettings() }, MON_0900)
    expect(writes).toHaveLength(1)
    expect(fieldsOf(writes[0])).toEqual(['doc', 'updatedAt', 'updatedBy'])
    const doc = writes[0].update.fields.doc.mapValue.fields
    const statuses = doc.statuses.arrayValue.values.map(v => v.mapValue.fields)
    expect(statuses.map(s => s.id.stringValue)).toEqual(['new', 'lost', m12.FALSE_ENQUIRY_ID])
    expect(statuses[2].needsLossReason.booleanValue).toBe(true)
    expect(statuses[2].label.stringValue).toBe('False enquiry')
    expect(statuses[0].needsLossReason).toBeUndefined()
    expect(doc.other.stringValue).toBe('kept')
    expect(doc.lossReasons.arrayValue.values).toHaveLength(1)
  })
  it('a re-run after apply writes nothing; a missing settings doc writes nothing', () => {
    const leads = [{ id: 'L1', data: { status: 'lost', lostAt: '2026-01-01T00:00:00.000Z', lossFrom: '' } }]
    expect(m12.buildPlan({ leads, activities: [], leadSettings: lossSettings(true) }).writes).toEqual([])
    expect(m12.buildPlan({ leads: m12Data().leads, activities: [], leadSettings: null }).writes).toEqual([])
  })
})

describe('m13 task re-spread', () => {
  const ist = date => { const local = new Date(date.getTime() + 330 * 60_000); return { day: local.getUTCDay(), date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() } }
  const overdue = (count, exec = 'ann@x.com') => Array.from({ length: count }, (_, i) => task(`T${String(i).padStart(3, '0')}-${exec}`, new Date(Date.UTC(2026, 10, 1, 5, i)).toISOString(), { execEmail: exec }))
  const starts = plan => plan.writes.map(write => new Date(write.update.fields.start.stringValue))

  it('18:00 is exclusive: with no daily cap the last slot is 17:40 IST', () => {
    const slots = m13.slotsFor(30, MON_0900, m13.DEFAULT_WINDOW, 100)
    const monday = slots.filter(slot => ist(slot).date === '2026-12-21').map(slot => ist(slot).minutes)
    expect(monday).toHaveLength(24)
    expect(monday[0]).toBe(600)
    expect(monday.at(-1)).toBe(17 * 60 + 40)
    expect(monday).not.toContain(1080)
  })
  it('a slot that exactly fills the window is accepted; one minute longer falls back to the default', () => {
    expect(m13.windowFrom({ followUpWindow: { startHour: 10, endHour: 11, slotMinutes: 60 } })).toEqual({ startHour: 10, endHour: 11, slotMinutes: 60 })
    expect(m13.windowFrom({ followUpWindow: { startHour: 10, endHour: 11, slotMinutes: 61 } })).toEqual(m13.DEFAULT_WINDOW)
    const window = { startHour: 10, endHour: 11, slotMinutes: 20 }
    expect(m13.slotsFor(3, MON_0900, window).map(slot => ist(slot).minutes)).toEqual([600, 620, 640])
  })
  it('bad windows fall back to the default', () => {
    for (const followUpWindow of [{ startHour: 18, endHour: 10, slotMinutes: 20 }, { startHour: 10, endHour: 10, slotMinutes: 20 }, { startHour: '10', endHour: 18, slotMinutes: 20 }, { startHour: 10, endHour: 18, slotMinutes: 0 }, { startHour: 10.5, endHour: 18, slotMinutes: 20 }, null, undefined]) {
      expect(m13.windowFrom({ followUpWindow }), JSON.stringify(followUpWindow)).toEqual(m13.DEFAULT_WINDOW)
    }
    expect(m13.windowFrom(undefined)).toEqual(m13.DEFAULT_WINDOW)
  })
  it('max 12 per exec per day: 30 tasks for one exec fill 12, 12, 6', () => {
    const plan = m13.buildPlan({ tasks: overdue(30), crmSettings: null }, MON_0900)
    expect(Object.values(plan.report.perExecPerDay['exec-1'])).toEqual([12, 12, 6])
  })
  it('the cap is per exec: emails that differ only by case/space share one cap', () => {
    const tasks = [...overdue(8, 'Ann@X.com'), ...overdue(8, ' ann@x.com ')]
    const plan = m13.buildPlan({ tasks, crmSettings: null }, MON_0900)
    expect(plan.report.execs).toBe(1)
    expect(Object.values(plan.report.perExecPerDay['exec-1'])).toEqual([12, 4])
  })
  it('two different execs may both start at 10:00', () => {
    const plan = m13.buildPlan({ tasks: [...overdue(1, 'a@x.com'), ...overdue(1, 'b@x.com')], crmSettings: null }, MON_0900)
    expect(starts(plan).map(date => ist(date).minutes)).toEqual([600, 600])
  })
  it('every new start is in the future, inside 10:00-18:00 IST, on Mon-Sat', () => {
    for (const now of [MON_0900, new Date('2026-12-21T12:00:00Z'), new Date('2026-12-26T11:00:00Z'), new Date('2026-12-26T19:00:00Z')]) {
      const plan = m13.buildPlan({ tasks: overdue(40), crmSettings: null }, now)
      for (const start of starts(plan)) {
        expect(start.getTime()).toBeGreaterThan(now.getTime())
        expect(ist(start).day).not.toBe(0)
        expect(ist(start).minutes).toBeGreaterThanOrEqual(600)
        expect(ist(start).minutes).toBeLessThan(1080)
      }
    }
  })
  it('Sunday is skipped: Saturday afternoon (no slots left) goes to Monday', () => {
    const plan = m13.buildPlan({ tasks: overdue(3), crmSettings: null }, new Date('2026-12-26T11:30:00Z'))
    expect(starts(plan).map(date => ist(date).date)).toEqual(['2026-12-28', '2026-12-28', '2026-12-28'])
  })
  it('IST, not UTC: Saturday 19:00 UTC is already Sunday 00:30 IST, so the first slot is Monday 10:00 IST', () => {
    const plan = m13.buildPlan({ tasks: overdue(1), crmSettings: null }, new Date('2026-12-26T19:00:00Z'))
    expect(starts(plan)[0].toISOString()).toBe('2026-12-28T04:30:00.000Z')
  })
  it('at 13:20 IST the 13:20 slot (== now) is skipped, 13:40 is the last of the 12, then the next day', () => {
    const plan = m13.buildPlan({ tasks: overdue(3), crmSettings: null }, new Date('2026-12-21T07:50:00Z'))
    expect(starts(plan).map(date => `${ist(date).date} ${ist(date).minutes}`)).toEqual(['2026-12-21 820', '2026-12-22 600', '2026-12-22 620'])
  })
  it('tasks that are not overdue, Done, not backfilled or have a bad start are untouched', () => {
    const tasks = [
      task('FUT', '2026-12-22T05:00:00Z'), task('DONE', '2026-12-01T05:00:00Z', { status: 'Done' }), task('LOW', '2026-12-01T05:00:00Z', { status: 'open' }),
      task('NB', '2026-12-01T05:00:00Z', { backfilled: false }), task('BAD', '2026-12-01T05:00:00Z', { start: 'garbage' }), task('NOW', MON_0900.toISOString()),
    ]
    const plan = m13.buildPlan({ tasks, crmSettings: null }, MON_0900)
    expect(plan.writes).toEqual([])
    expect(plan.report.candidates).toBe(0)
  })
  it('writes only start/end/updatedBy, keeps the old duration, and falls back to 30 min', () => {
    const tasks = [task('A', '2026-12-01T05:00:00Z', { end: '2026-12-01T06:00:00Z' }), task('B', '2026-12-01T05:01:00Z', { end: '2026-12-01T05:01:00Z' })]
    const plan = m13.buildPlan({ tasks, crmSettings: null }, MON_0900)
    expect(plan.writes.map(fieldsOf)).toEqual([['start', 'end', 'updatedBy'], ['start', 'end', 'updatedBy']])
    const span = write => new Date(write.update.fields.end.stringValue) - new Date(write.update.fields.start.stringValue)
    expect(plan.writes.map(span)).toEqual([60 * 60_000, 30 * 60_000])
  })
  it('a re-run after apply finds 0', () => {
    const plan = m13.buildPlan({ tasks: overdue(5), crmSettings: null }, MON_0900)
    const moved = overdue(5).map((item, i) => ({ ...item, data: { ...item.data, start: plan.writes[i].update.fields.start.stringValue } }))
    expect(m13.buildPlan({ tasks: moved, crmSettings: null }, MON_0900).writes).toEqual([])
  })
  // BUG: m13 never reads the exec's existing future tasks, so a moved task can land on a slot that is already taken.
  it('does not land on a slot the same exec already holds with an open future task', () => {
    const held = task('HELD', '2026-12-21T04:30:00Z', { backfilled: false })
    const plan = m13.buildPlan({ tasks: [held, ...overdue(1)], crmSettings: null }, MON_0900)
    expect(starts(plan).map(date => date.toISOString())).not.toContain('2026-12-21T04:30:00.000Z')
  })
  it('counts the exec\'s existing open tasks toward the 12-per-day cap', () => {
    const held = Array.from({ length: 10 }, (_, i) => task(`H${i}`, new Date(Date.UTC(2026, 11, 21, 8, i * 20)).toISOString(), { backfilled: false }))
    const plan = m13.buildPlan({ tasks: [...held, ...overdue(5)], crmSettings: null }, MON_0900)
    const monday = starts(plan).filter(date => ist(date).date === '2026-12-21').length
    expect(10 + monday).toBeLessThanOrEqual(12)
  })
})

describe('m14 lists clean', () => {
  const leads = values => values.map((value, i) => ({ id: `L${i}`, data: { city: value, partner: '' } }))
  const crm = { doc: { lists: { cities: [{ id: 'c-1', label: 'Bengaluru', active: true }], other: ['x'] }, keep: true } }
  const lists = { cities: [{ id: 'c-1', label: 'Bengaluru', active: true }], channelPartners: [] }

  it('without approved maps: 0 writes, suggestions for both', () => {
    const plan = m14.buildPlan({ leads: leads(['blr', 'Blr']), crmSettings: crm, lists })
    expect(plan.writes).toEqual([])
    expect(plan.suggestions.cities.length).toBe(2)
    expect(plan.suggestions.partners).toEqual([])
    expect(plan.report.city.approved).toBe(false)
  })
  it('maps every listed raw value exactly; unlisted values are left and counted; blank stays blank', () => {
    const plan = m14.buildPlan({ leads: leads(['blr', ' blr ', 'BLR', 'Hosur', '', '   ', null]), crmSettings: crm, lists }, { cityMap: { blr: 'Bengaluru' } }, MON_0900)
    expect(paths(plan.writes)).toEqual(['crm_leads/L0', 'crm_leads/L1'])
    expect(plan.report.city).toMatchObject({ approved: true, leadsWithValue: 4, changed: 2, unlistedLeads: 2, itemsAdded: 0 })
  })
  it('a lead already holding the canonical value is not rewritten', () => {
    const plan = m14.buildPlan({ leads: leads(['Bengaluru']), crmSettings: crm, lists }, { cityMap: { Bengaluru: 'Bengaluru' } })
    expect(plan.writes).toEqual([])
  })
  it('a canonical value not yet in the list is added once (case-insensitive), keeping the other settings', () => {
    const plan = m14.buildPlan({ leads: leads(['hsr', 'Hsr']), crmSettings: crm, lists }, { cityMap: { hsr: 'HSR Layout', Hsr: 'hsr layout', blr: 'BENGALURU' } }, MON_0900)
    const settings = plan.writes.find(write => write.update.name.endsWith('shared_documents/crm_settings'))
    const doc = settings.update.fields.doc.mapValue.fields
    const labels = doc.lists.mapValue.fields.cities.arrayValue.values.map(v => v.mapValue.fields.label.stringValue)
    expect(labels).toEqual(['Bengaluru', 'HSR Layout'])
    expect(doc.keep.booleanValue).toBe(true)
    expect(doc.lists.mapValue.fields.other).toBeDefined()
  })
  it('a re-run on the mapped data writes nothing', () => {
    const map = { blr: 'Bengaluru' }
    const first = m14.buildPlan({ leads: leads(['blr']), crmSettings: crm, lists }, { cityMap: map })
    expect(first.writes).toHaveLength(1)
    expect(m14.buildPlan({ leads: leads(['Bengaluru']), crmSettings: crm, lists }, { cityMap: map }).writes).toEqual([])
  })
  it('the CSV round-trips quotes, commas and email-looking values exactly', () => {
    const rows = [{ raw: 'a "b", c', suggested: 'A, B' }, { raw: 'ravi@gmail.com', suggested: 'Ravi' }, { raw: '  sp ace ', suggested: 'Space' }]
    const map = parseCityMap(cityMapCsv(rows))
    expect(map['a "b", c']).toBe('A, B')
    expect(map['ravi@gmail.com']).toBe('Ravi')
    expect(map['sp ace']).toBe('Space')
  })
  it('the CSV loader drops rows with an empty canonical, so they map nothing', () => {
    const map = parseCityMap('raw,canonical\n"blr",""\n"hsr","HSR"\n')
    expect(map).toEqual({ hsr: 'HSR' })
  })
  it('an email-looking partner is suggested as its company domain, and the report never holds raw values', () => {
    const rows = m14.suggestPartners(['ravi@abcrealty.com', 'ABC Realty', 'abc realty pvt ltd'])
    expect(new Set(rows.map(row => row.suggested))).toEqual(new Set(['ABC Realty']))
    const plan = m14.buildPlan({ leads: [{ id: 'L1', data: { city: '', partner: 'ravi@gmail.com' } }], crmSettings: crm, lists }, { cpMap: { 'ravi@gmail.com': 'Ravi Realty' } })
    noPii(plan.report)
  })
  // BUG: suggestPartners collapses inner whitespace in `raw`, but mapField looks up the trimmed-only lead value, so approved rows never match.
  it('a partner value with doubled inner spaces is mapped once its suggested row is approved', () => {
    const partnerLeads = [{ id: 'L1', data: { city: '', partner: 'Sky  Homes' } }]
    const rows = m14.suggestPartners(partnerLeads.map(lead => lead.data.partner))
    const cpMap = parseCityMap(m14.cpMapCsv(rows))
    const plan = m14.buildPlan({ leads: partnerLeads, crmSettings: crm, lists }, { cpMap })
    expect(plan.report.partner.unlistedLeads).toBe(0)
    expect(plan.report.partner.changed).toBe(1)
  })
  // BUG: the lead gets the raw canonical text while the list gets clean(canonical), so the lead value matches no list item.
  it('the value written on the lead equals the list label added for it', () => {
    const plan = m14.buildPlan({ leads: leads(['hsr']), crmSettings: crm, lists }, { cityMap: { hsr: 'HSR  Layout' } })
    const lead = plan.writes.find(write => write.update.name.endsWith('crm_leads/L0')).update.fields.city.stringValue
    const settings = plan.writes.find(write => write.update.name.endsWith('shared_documents/crm_settings'))
    const labels = settings.update.fields.doc.mapValue.fields.lists.mapValue.fields.cities.arrayValue.values.map(v => v.mapValue.fields.label.stringValue)
    expect(labels).toContain(lead)
  })
  // BUG: lead-form values go into the suggestion CSV as-is; a value starting with = + - @ runs as a formula when the admin opens it in Excel.
  it('the suggested CSV neutralises spreadsheet formulas in raw values', () => {
    const csv = m14.cpMapCsv(m14.suggestPartners(['=HYPERLINK("http://evil","x")', '@SUM(1)']))
    for (const line of csv.trim().split('\n').slice(1)) expect(line).not.toMatch(/^"[=+\-@]/)
  })
  // Suggestion quality: every gmail.com partner collapses into one "Gmail" company.
  it('a personal-mail address (gmail.com) is not suggested as the company "Gmail"', () => {
    const rows = m14.suggestPartners(['ravi@gmail.com', 'sita@gmail.com'])
    expect(rows.map(row => row.suggested)).not.toContain('Gmail')
  })
})
