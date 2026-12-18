import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { fromFields } from '../lib.mjs'
import { STAFF, checkPasswordsFile, createAccount, planStaff, run } from '../m-staff-accounts.mjs'

// m-staff-accounts edge cases: passwords file location, rollback paths, partial failure, create-only planning.
const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const GIT_ROOT = resolve(APP_ROOT, '..')
const outDir = mkdtempSync(join(tmpdir(), 'staff-coo3-'))
const empty = () => ({ authUsers: new Map(), usernames: new Map(), allowlist: new Set(), accessEmails: new Set(), hrEmployees: [] })
const fakeClient = (state = {}) => {
  const client = { commits: [], get: async path => state[path] ?? null, list: async path => state[`list:${path}`] ?? [] }
  client.commit = vi.fn(async writes => { client.commits.push(...writes) })
  return client
}
const fakeIdentity = (over = {}) => ({ lookup: async () => new Map(), create: vi.fn(async () => 'uid-1'), remove: vi.fn(async () => undefined), ...over })

afterAll(() => {
  const dir = new URL('../reports/', import.meta.url)
  for (const f of readdirSync(dir)) if (f.startsWith('m-staff-accounts-')) rmSync(new URL(f, dir))
  rmSync(outDir, { recursive: true, force: true })
})

describe('passwords file must be outside the repo', () => {
  it('inside the app folder is refused', () => expect(() => checkPasswordsFile(join(APP_ROOT, 'scripts', 'migrate', 'pw.txt'))).toThrow(/outside/))

  it('a relative path is resolved before the check', () => {
    const cwd = process.cwd()
    try {
      process.chdir(APP_ROOT)
      expect(() => checkPasswordsFile('pw.txt')).toThrow(/outside/)
      expect(() => checkPasswordsFile('./scripts/../pw.txt')).toThrow(/outside/)
    } finally { process.chdir(cwd) }
  })

  it('a folder whose name starts with ".." inside the repo is still inside', () => {
    expect(() => checkPasswordsFile(join(APP_ROOT, '..secrets', 'pw.txt'))).toThrow(/outside/)
  })

  it('inside the git repository root (above the app folder) is refused', () => {
    expect(() => checkPasswordsFile(join(GIT_ROOT, 'pw.txt'))).toThrow(/outside/)
  })

  it.runIf(process.platform === 'win32')('Windows: a different-case spelling of the repo path is refused', () => {
    expect(() => checkPasswordsFile(join(APP_ROOT.toUpperCase(), 'pw.txt'))).toThrow(/outside/)
  })

  it.runIf(process.platform === 'win32')('Windows: forward-slash spelling of the repo path is refused', () => {
    expect(() => checkPasswordsFile(join(APP_ROOT, 'pw.txt').replace(/\\/g, '/'))).toThrow(/outside/)
  })

  it('the OS temp folder is accepted', () => expect(checkPasswordsFile(join(outDir, 'pw.txt'))).toBe(resolve(outDir, 'pw.txt')))

  it.each([undefined, ''])('%j is refused', path => expect(() => checkPasswordsFile(path)).toThrow(/passwords-file/))
})

describe('createAccount rollback', () => {
  it('username already claimed (create-only write fails): no Auth user is created', async () => {
    const client = { commit: vi.fn().mockRejectedValueOnce(new Error('ALREADY_EXISTS')) }
    const identity = fakeIdentity()
    await expect(createAccount(STAFF[0], 'pw', { client, identity })).rejects.toThrow('ALREADY_EXISTS')
    expect(identity.create).not.toHaveBeenCalled()
  })

  it('Auth create fails: username claim is deleted, nothing to remove in Auth', async () => {
    const client = { commit: vi.fn(async () => undefined) }
    const identity = fakeIdentity({ create: vi.fn(async () => { throw new Error('EMAIL_EXISTS') }) })
    await expect(createAccount(STAFF[1], 'pw', { client, identity })).rejects.toThrow('EMAIL_EXISTS')
    expect(client.commit.mock.calls.at(-1)[0][0].delete).toMatch(/usernames\/archana$/)
    expect(identity.remove).not.toHaveBeenCalled()
  })

  it('rollback failures do not hide the original error', async () => {
    const client = { commit: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('rollback broke')) }
    const identity = fakeIdentity({ remove: vi.fn(async () => { throw new Error('remove broke') }) })
    await expect(createAccount(STAFF[2], 'pw', { client, identity })).rejects.toThrow('rollback broke')
  })
})

describe('planStaff create-only', () => {
  it('username owned by the same email but no Auth user: skipped, not overwritten', () => {
    const plan = planStaff(STAFF, { ...empty(), usernames: new Map([['sushma', 'sushma@sterlitee.com']]) })
    expect(plan.toCreate.map(p => p.username)).not.toContain('sushma')
    expect(plan.skipped.find(s => s.username === 'sushma').reasons).toEqual(['username taken'])
  })

  it('existing Auth user whose username belongs to someone else: skipped, no repair', () => {
    const plan = planStaff(STAFF, { ...empty(), authUsers: new Map([['arnab@sterlitee.com', 'u']]), usernames: new Map([['arnab', 'x@y.com']]) })
    expect(plan.repairs).toEqual([])
    expect(plan.skipped[0].reasons).toEqual(['username taken by another email'])
  })

  it('access entry only missing: repair adds access, nothing else', () => {
    const existing = { ...empty(), authUsers: new Map([['sudeep@sterlitee.com', 'u']]), usernames: new Map([['sudeep', 'sudeep@sterlitee.com']]), allowlist: new Set(['sudeep@sterlitee.com']) }
    const repair = planStaff(STAFF, existing).repairs.find(item => item.person.username === 'sudeep')
    expect(repair.add).toEqual({ username: false, allowlist: false, access: true })
  })
})

describe('run with a failure', () => {
  const apply = file => ['--apply', '--backup=gs://b/x', `--passwords-file=${file}`]

  it('a failed account: reported, no access entry for it, no marker, secret never in report/console', async () => {
    const file = join(outDir, 'fail.txt')
    const log = vi.spyOn(console, 'log')
    const client = fakeClient({ 'shared_documents/access': { doc: { users: [] } } })
    let call = 0
    const identity = fakeIdentity({ create: vi.fn(async ({ email }) => { call++; if (email.startsWith('arnab')) throw new Error(`bad password SECRET-${call}`); return `uid-${call}` }) })
    let n = 0
    const result = await run(apply(file), { client, identity, verify: () => undefined, password: () => `SECRET-${++n}` })
    expect(result.report.failed.map(f => f.username)).toEqual(['arnab'])
    expect(result.report.created).toHaveLength(7)
    const access = client.commits.find(w => w.update?.name.endsWith('shared_documents/access'))
    expect(fromFields(access.update.fields).doc.users.map(u => u.email)).not.toContain('arnab@sterlitee.com')
    expect(client.commits.some(w => w.update?.name.includes('migrations/'))).toBe(false)
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/SECRET-/)
    expect(JSON.stringify(result.report)).not.toMatch(/SECRET-/)
    log.mockRestore()
  })

  it('backup verification failure stops before any write or password file', async () => {
    const file = join(outDir, 'never.txt')
    const client = fakeClient()
    await expect(run(apply(file), { client, identity: fakeIdentity(), verify: () => { throw new Error('no backup') } })).rejects.toThrow('no backup')
    expect(client.commit).not.toHaveBeenCalled()
    expect(() => readFileSync(file)).toThrow()
  })
})
