import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { enable, parseRoles, planEnable, accessWrites, planCreate, planDisable,QA_USERS, qaIdentity, ROTATION_DOCS, rotationHits, run, seedRecords } from '../m17-qa-role-users.mjs'

const NOW = new Date('2026-12-20T10:00:00Z')
const existing = (over = {}) => ({
  authUsers: new Map(), usernames: new Map(), allowlist: new Set(), accessEmails: new Set(),
  leadIds: new Set(), visitIds: new Set(), taskIds: new Set(),
  rotationDocs: { 'shared_documents/crm_settings': { doc: { website: { assignees: ['Sushma', 'Archana'] }, assignment: { weights: { availability: 1 } } } }, 'integrations/googleAds': { assignees: ['Sushma'] } },
  ...over,
})
const access = () => ({ doc: { users: [{ name: 'Real', email: 'r@sterlitee.com', roleId: 'executive', status: 'Active' }], roles: [] } })

describe('m17 plan building', () => {
  it('plans six users, one per role, with the requested names, usernames and emails', () => {
    const plan = planCreate(existing(), NOW)
    expect(plan.toCreate.map(p => [p.name, p.username, p.email, p.role])).toEqual([
      ['QA Admin', 'qa-admin', 'qa-admin@sterlitee.com', 'admin'], ['QA Manager', 'qa-manager', 'qa-manager@sterlitee.com', 'manager'],
      ['QA Executive', 'qa-executive', 'qa-executive@sterlitee.com', 'executive'], ['QA Accounts', 'qa-accounts', 'qa-accounts@sterlitee.com', 'accounts'],
      ['QA HR', 'qa-hr', 'qa-hr@sterlitee.com', 'hr'], ['QA GRE Desk', 'qa-gre-desk', 'qa-gre-desk@sterlitee.com', 'gre-desk'],
    ])
  })
  it('seeds 3 leads, 1 visit, 1 task, all QA TEST and flagged', () => {
    const { leads, visits, tasks } = seedRecords(NOW)
    expect(leads.map(l => [l.data.name, l.data.phone, l.data.source])).toEqual([['QA TEST Lead 1', '90000000001', 'Website'], ['QA TEST Lead 2', '90000000002', 'Website'], ['QA TEST Lead 3', '90000000003', 'Website']])
    expect([...leads, ...visits, ...tasks].every(item => item.data.qaTest === true && item.data.execEmail === 'qa-executive@sterlitee.com')).toBe(true)
    expect(visits[0].data.status).toBe('Scheduled')
    expect(tasks[0].data.status).toBe('Open')
    expect(tasks[0].data.title).toContain('QA TEST')
  })
  it('is idempotent: complete accounts and existing records are skipped', () => {
    const done = existing({
      authUsers: new Map(QA_USERS.map(p => [p.email, 'uid'])), usernames: new Map(QA_USERS.map(p => [p.username, p.email])), allowlist: new Set(QA_USERS.map(p => p.email)), accessEmails: new Set(QA_USERS.map(p => p.email)),
      leadIds: new Set(['L-QA-1', 'L-QA-2', 'L-QA-3']), visitIds: new Set(['V-QA-1']), taskIds: new Set(['T-QA-1']),
    })
    const plan = planCreate(done, NOW)
    expect(plan.toCreate).toEqual([])
    expect(plan.skipped).toHaveLength(6)
    expect(plan.seed).toEqual({ leads: [], visits: [], tasks: [] })
  })
  it('adds Active, qaTest access entries and flags the allowlist docs', () => {
    const writes = accessWrites(access(), QA_USERS, NOW)
    const users = writes[0].update.fields.doc.mapValue.fields.users.arrayValue.values
    expect(users).toHaveLength(7)
    expect(JSON.stringify(users.at(-1))).toContain('Active')
    expect(writes).toHaveLength(7)
  })
})

describe('m17 not in rotation', () => {
  it('finds nothing when the lists only hold real staff', () => {
    expect(rotationHits(existing().rotationDocs)).toEqual([])
  })
  it('finds a QA name, email or username anywhere in an assignment doc', () => {
    const docs = { 'shared_documents/crm_settings': { doc: { website: { assignees: ['Sushma', 'qa executive'] }, meta: { assignees: ['qa-hr@sterlitee.com'] }, assignment: { weights: { 'QA Admin': 2 } } } } }
    expect(rotationHits(docs)).toEqual(['shared_documents/crm_settings.doc.website.assignees[1]', 'shared_documents/crm_settings.doc.meta.assignees[0]', 'shared_documents/crm_settings.doc.assignment.weights.QA Admin'])
  })
  it('lists the checked docs in the plan and covers the assignment sources', () => {
    const plan = planCreate(existing(), NOW)
    expect(plan.rotation).toEqual({ checked: ['shared_documents/crm_settings', 'integrations/googleAds'], found: [] })
    expect(ROTATION_DOCS).toEqual(expect.arrayContaining(['shared_documents/crm_settings', 'integrations/googleAds']))
  })
})

const fakeClient = (rotation = {}) => {
  const commits = []
  return {
    commits,
    get: async path => (path === 'shared_documents/access' ? access() : rotation[path] ?? null),
    list: async () => [],
    commit: async writes => { commits.push(...writes) },
  }
}
const fakeIdentity = () => { const created = []; return { created, lookup: async () => new Map(), create: async ({ email, password }) => { created.push({ email, password }); return `uid-${email}` }, remove: async () => undefined } }

describe('m17 run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'm17-test-'))
  it('dry run writes nothing and creates nothing', async () => {
    const client = fakeClient()
    const identity = fakeIdentity()
    const { report, applied } = await run([], { client, identity, passwordsFile: join(dir, 'dry.txt') })
    expect(applied).toBe(false)
    expect(client.commits).toEqual([])
    expect(identity.created).toEqual([])
    expect(report.users.filter(u => u.action === 'create')).toHaveLength(6)
  })
  it('keeps passwords out of the report and out of stdout paths, only in the passwords file', async () => {
    let n = 0
    const password = () => `SecretPw${++n}xxxxxx`
    const file = join(dir, 'logins.txt')
    const { report, file: reportFile, applied } = await run(['--apply', '--backup=gs://b/p'], { client: fakeClient(), identity: fakeIdentity(), verify: () => undefined, password, passwordsFile: file, now: NOW })
    expect(applied).toBe(true)
    expect(report.created).toHaveLength(6)
    const reportText = readFileSync(reportFile, 'utf8') + JSON.stringify(report)
    expect(reportText).not.toMatch(/SecretPw/)
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    expect(lines[0]).toBe('username\temail\trole\tpassword')
    expect(lines).toHaveLength(7)
    expect(lines[1]).toBe('qa-admin\tqa-admin@sterlitee.com\tadmin\tSecretPw1xxxxxx')
  })
  it('creates accounts without the forced-password-change claim', async () => {
    const calls = []
    const identity = qaIdentity(async (url, body) => { calls.push({ url, body }); return { localId: 'u1' } })
    await identity.create({ email: 'qa-hr@sterlitee.com', name: 'QA HR', password: 'pw' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).not.toContain('accounts:update')
    expect(JSON.stringify(calls)).not.toContain('mustChangePassword')
  })
  it('apply refuses when a QA user sits in an assignment list', async () => {
    const rotation = { 'shared_documents/crm_settings': { doc: { meta: { assignees: ['QA Executive'] } } } }
    await expect(run(['--apply', '--backup=gs://b/p'], { client: fakeClient(rotation), identity: fakeIdentity(), verify: () => undefined, passwordsFile: join(dir, 'x.txt') })).rejects.toThrow(/assignment/)
  })
})

describe('m17 --disable', () => {
  const state = () => {
    const users = QA_USERS.map(p => ({ name: p.name, email: p.email, roleId: p.role, status: 'Active', qaTest: true }))
    return {
      access: { doc: { users: [{ name: 'Real', email: 'r@sterlitee.com', roleId: 'executive', status: 'Active' }, ...users] } },
      leads: [...[1, 2, 3].map(n => ({ id: `L-QA-${n}`, data: { name: `QA TEST Lead ${n}`, qaTest: true } })), { id: 'L-real', data: { name: 'Real lead' } }],
      visits: [{ id: 'V-QA-1', data: { leadId: 'L-QA-1', status: 'Scheduled', qaTest: true } }, { id: 'V-real', data: { leadId: 'L-real', status: 'Scheduled' } }],
      tasks: [{ id: 'T-QA-1', data: { leadId: 'L-QA-1', status: 'Open', qaTest: true } }, { id: 'fu-L-QA-2-x', data: { leadId: 'L-QA-2', status: 'Open' } }, { id: 'T-real', data: { leadId: 'L-real', status: 'Open' } }],
    }
  }
  it('archives and cancels, never deletes, and leaves real records alone', () => {
    const { report, writes, authDisable } = planDisable(state(), NOW)
    expect(writes.every(w => 'update' in w && !('delete' in w))).toBe(true)
    expect(report.leads).toEqual(['L-QA-1', 'L-QA-2', 'L-QA-3'])
    expect(report.visits).toEqual(['V-QA-1'])
    expect(report.tasks).toEqual(['T-QA-1', 'fu-L-QA-2-x'])
    const touched = writes.map(w => w.update.name.split('/documents/')[1])
    expect(touched).not.toContain('crm_leads/L-real')
    expect(touched).not.toContain('crm_visits/V-real')
    expect(touched).not.toContain('crm_tasks/T-real')
    const leadWrite = writes.find(w => w.update.name.endsWith('crm_leads/L-QA-1'))
    expect(leadWrite.update.fields.archived).toEqual({ booleanValue: true })
    expect(leadWrite.updateMask.fieldPaths).toContain('archived')
    expect(report.users).toHaveLength(6)
    expect(authDisable).toEqual(QA_USERS.map(p => p.email))
  })
  it('sets the six access users to Deactivated and keeps the real one Active', () => {
    const { writes } = planDisable(state(), NOW)
    const access = writes.find(w => w.update.name.endsWith('shared_documents/access'))
    const text = JSON.stringify(access)
    expect(text.match(/Deactivated/g)).toHaveLength(6)
    expect(text.match(/"Active"/g)).toHaveLength(1)
  })
  it('refuses an access entry with a QA email that is not flagged qaTest', () => {
    const s = state()
    delete s.access.doc.users[1].qaTest
    expect(() => planDisable(s, NOW)).toThrow(/qaTest/)
  })
  it('is a no-op for records already archived', () => {
    const s = state()
    s.leads.forEach(l => { l.data.archived = true })
    expect(planDisable(s, NOW).report.leads).toEqual([])
  })
})

describe('m17 --enable', () => {
  const off = QA_USERS.map(p => ({ name: p.name, email: p.email, roleId: p.role, status: 'Deactivated', qaTest: true }))
  const impostor = { name: 'Real HR', email: 'real-hr@sterlitee.com', roleId: 'hr', status: 'Deactivated' }
  const access = { doc: { users: [impostor, ...off] } }
  const statusOf = (writes, email) => {
    const values = writes[0].update.fields.doc.mapValue.fields.users.arrayValue.values.map(v => v.mapValue.fields)
    return values.find(f => f.email.stringValue === email).status.stringValue
  }
  it('enables only the named qaTest users', () => {
    const { report, writes, authEnable } = planEnable({ access }, ['admin', 'hr'], NOW)
    expect(report.users.map(u => u.email)).toEqual(['qa-admin@sterlitee.com', 'qa-hr@sterlitee.com'])
    expect(authEnable).toEqual(['qa-admin@sterlitee.com', 'qa-hr@sterlitee.com'])
    expect(statusOf(writes, 'qa-admin@sterlitee.com')).toBe('Active')
    expect(statusOf(writes, 'qa-manager@sterlitee.com')).toBe('Deactivated')
    expect(writes.map(w => w.update.name).join()).not.toMatch(/crm_/)
  })
  it('ignores non-QA users with the same role and QA emails not flagged qaTest', () => {
    const users = [impostor, { ...off[4], qaTest: undefined }]
    const { report, writes } = planEnable({ access: { doc: { users } } }, ['hr'], NOW)
    expect(report.users).toEqual([])
    expect(writes).toEqual([])
  })
  it('rejects unknown role ids and an empty list', () => {
    expect(() => parseRoles('admin,bogus')).toThrow(/unknown role/)
    expect(() => parseRoles('')).toThrow(/comma list/)
    expect(() => parseRoles(undefined)).toThrow(/comma list/)
  })
  it('an unknown role errors before anything is read', async () => {
    const client = { get: async () => { throw new Error('read') } }
    await expect(enable(['--enable=nope'], { client })).rejects.toThrow(/unknown role/)
  })
  it('defaults to a dry run: nothing committed, no Auth call', async () => {
    const commits = []
    let authCalls = 0
    const client = { get: async () => access, commit: async w => { commits.push(w) } }
    const { applied, report } = await enable(['--enable=hr'], { client, enableAccounts: async () => { authCalls += 1 } })
    expect(applied).toBe(false)
    expect(report.mode).toBe('dry-run')
    expect(report.users).toHaveLength(1)
    expect(commits).toEqual([])
    expect(authCalls).toBe(0)
  })
  it('--apply without --backup is rejected', async () => {
    await expect(enable(['--enable=hr', '--apply'], { client: { get: async () => access } })).rejects.toThrow(/--backup/)
  })
})
