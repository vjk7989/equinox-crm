import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { fromFields } from '../lib.mjs'
import { STAFF, addAccessUsers, checkPasswordsFile, createAccount, planStaff, repairAccount, run, tempPassword } from '../m-staff-accounts.mjs'

const empty = () => ({ authUsers: new Map(), usernames: new Map(), allowlist: new Set(), accessEmails: new Set(), hrEmployees: [] })
const outDir = mkdtempSync(join(tmpdir(), 'staff-test-'))

describe('planStaff', () => {
  it('eight executives with firstname@sterlitee.com', () => {
    expect(STAFF).toHaveLength(8)
    expect(STAFF[0]).toEqual({ name: 'Sushma', username: 'sushma', email: 'sushma@sterlitee.com', role: 'executive' })
  })
  it('creates all when nothing exists', () => expect(planStaff(STAFF, empty()).toCreate).toHaveLength(8))
  it('skips a taken username or allowlist entry when there is no Auth user', () => {
    const existing = { ...empty(), usernames: new Map([['arnab', 'other@x.com']]), allowlist: new Set(['surumi@sterlitee.com']) }
    const plan = planStaff(STAFF, existing)
    expect(plan.toCreate.map(p => p.username)).not.toEqual(expect.arrayContaining(['arnab', 'surumi']))
    expect(plan.skipped.map(s => s.username).sort()).toEqual(['arnab', 'surumi'])
  })
  it('existing Auth user: repair only what is missing, never create', () => {
    const existing = { ...empty(), authUsers: new Map([['sudeep@sterlitee.com', 'uid-s'], ['arnab@sterlitee.com', 'uid-a']]), allowlist: new Set(['arnab@sterlitee.com']), usernames: new Map([['arnab', 'arnab@sterlitee.com']]), accessEmails: new Set(['arnab@sterlitee.com']) }
    const plan = planStaff(STAFF, existing)
    expect(plan.toCreate.map(p => p.username)).not.toContain('sudeep')
    expect(plan.repairs).toHaveLength(1)
    expect(plan.repairs[0]).toMatchObject({ uid: 'uid-s', add: { username: true, allowlist: true, access: true } })
    expect(plan.skipped).toEqual([{ username: 'arnab', email: 'arnab@sterlitee.com', reasons: ['already complete'] }])
  })
  it('reports HR matches by email and by first name, never changes them', () => {
    const plan = planStaff(STAFF, { ...empty(), hrEmployees: [{ id: 'E1', email: 'archana@sterlitee.com', name: 'X' }, { id: 'E2', email: 'a@b.com', name: 'Nishanth Rao' }] })
    expect(plan.hrLinks.find(l => l.username === 'archana').matches).toEqual([{ id: 'E1', name: 'X', email: 'archana@sterlitee.com', by: 'email' }])
    expect(plan.hrLinks.find(l => l.username === 'nishanth').matches[0]).toMatchObject({ id: 'E2', by: 'name' })
  })
})

describe('helpers', () => {
  it('addAccessUsers appends Invited executives once and bumps updatedAt', () => {
    const base = { doc: { roles: [], users: [{ name: 'Z', email: 'z@x.com', roleId: 'manager', status: 'Active' }], overrides: {}, removed: [] } }
    const next = addAccessUsers(base, STAFF.slice(0, 2), 5)
    expect(next.users).toHaveLength(3)
    expect(next.users[1]).toEqual({ name: 'Sushma', email: 'sushma@sterlitee.com', roleId: 'executive', status: 'Invited' })
    expect(addAccessUsers({ doc: next }, STAFF.slice(0, 2), 6).users).toHaveLength(3)
    expect(next.updatedAt).toBe(5)
  })
  it('temp passwords are 14 chars, random-looking and valid length', () => {
    const [a, b] = [tempPassword(), tempPassword()]
    expect(a).toHaveLength(14)
    expect(a).not.toBe(b)
  })
  it('passwords file must be outside the repo', () => {
    expect(() => checkPasswordsFile('')).toThrow()
    expect(() => checkPasswordsFile(join(process.cwd(), 'x.txt'))).toThrow(/outside/)
    expect(checkPasswordsFile(join(outDir, 'p.txt'))).toContain('p.txt')
  })
})

const fakeClient = (state = {}) => ({
  commits: [],
  get: async path => state[path] ?? null,
  list: async path => state[`list:${path}`] ?? [],
  commit: vi.fn(async function commit(writes) { this.commits.push(...writes) }),
})
const fakeIdentity = (over = {}) => ({ lookup: async () => new Map(), create: vi.fn(async () => 'uid-1'), remove: vi.fn(async () => undefined), ...over })

describe('createAccount', () => {
  it('claims the username first, then writes uid and allowlist', async () => {
    const client = fakeClient()
    client.commit = vi.fn(async writes => client.commits.push(...writes))
    await createAccount(STAFF[0], 'pw', { client, identity: fakeIdentity() })
    expect(client.commits[0].currentDocument).toEqual({ exists: false })
    expect(fromFields(client.commits[1].update.fields)).toEqual({ email: 'sushma@sterlitee.com', uid: 'uid-1' })
    expect(fromFields(client.commits[2].update.fields)).toEqual({ role: 'executive', email: 'sushma@sterlitee.com', username: 'sushma' })
  })
  it('rolls back the username and Auth user on failure', async () => {
    const client = { commit: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined) }
    const identity = fakeIdentity()
    await expect(createAccount(STAFF[0], 'pw', { client, identity })).rejects.toThrow('boom')
    expect(client.commit.mock.calls[2][0][0]).toHaveProperty('delete')
    expect(identity.remove).toHaveBeenCalledWith('uid-1')
  })
})

describe('repairAccount', () => {
  it('writes create-only usernames/allowlist and never touches Auth', async () => {
    const client = { commit: vi.fn(async () => undefined) }
    await repairAccount({ person: STAFF[3], uid: 'uid-s', add: { username: true, allowlist: true, access: false } }, { client })
    const writes = client.commit.mock.calls[0][0]
    expect(writes.every(w => w.currentDocument?.exists === false)).toBe(true)
    expect(fromFields(writes[0].update.fields)).toEqual({ email: 'sudeep@sterlitee.com', uid: 'uid-s' })
    expect(fromFields(writes[1].update.fields)).toEqual({ role: 'executive', email: 'sudeep@sterlitee.com', username: 'sudeep' })
  })
  it('allowlist already present: only the missing username doc is written', async () => {
    const client = { commit: vi.fn(async () => undefined) }
    await repairAccount({ person: STAFF[3], uid: 'u', add: { username: true, allowlist: false, access: false } }, { client })
    expect(client.commit.mock.calls[0][0]).toHaveLength(1)
  })
})

describe('run', () => {
  afterAll(() => {
    const dir = new URL('../reports/', import.meta.url)
    for (const f of readdirSync(dir)) if (f.startsWith('m-staff-accounts-')) rmSync(new URL(f, dir))
  })
  it('dry-run creates nothing', async () => {
    const client = fakeClient()
    const identity = fakeIdentity()
    const result = await run([], { client, identity })
    expect(result.applied).toBe(false)
    expect(result.report.wouldCreate).toHaveLength(8)
    expect(client.commit).not.toHaveBeenCalled()
    expect(identity.create).not.toHaveBeenCalled()
  })
  it('apply writes passwords only to the file, never to the report or console', async () => {
    const file = join(outDir, 'passwords.txt')
    const log = vi.spyOn(console, 'log')
    const client = fakeClient({ 'shared_documents/access': { doc: { users: [], roles: [], overrides: {}, removed: [] } } })
    const result = await run(['--apply', '--backup=gs://b/x', `--passwords-file=${file}`], { client, identity: fakeIdentity(), verify: () => undefined, password: () => 'SECRETSECRET12' })
    expect(result.applied).toBe(true)
    expect(result.report.created).toHaveLength(8)
    expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(8)
    expect(JSON.stringify(result.report)).not.toContain('SECRETSECRET12')
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRETSECRET12')
    const access = client.commits.find(w => w.update?.name.endsWith('shared_documents/access'))
    expect(fromFields(access.update.fields).doc.users).toHaveLength(8)
    log.mockRestore()
  })
  it('apply refuses without a passwords file or when marker exists', async () => {
    await expect(run(['--apply', '--backup=gs://b/x'], { client: fakeClient(), identity: fakeIdentity(), verify: () => undefined })).rejects.toThrow(/passwords-file/)
    const client = fakeClient({ 'migrations/m-staff-accounts': { id: 'm-staff-accounts' } })
    const result = await run(['--apply', '--backup=gs://b/x', `--passwords-file=${join(outDir, 'q.txt')}`], { client, identity: fakeIdentity(), verify: () => undefined })
    expect(result.applied).toBe(false)
  })
})
