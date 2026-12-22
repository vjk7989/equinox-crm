import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { visibleToFor } from '../../../functions/src/crm/teamScopeLib'
import { fromFields, toFields } from '../lib.mjs'
import { buildPlan } from '../m20-visible-to.mjs'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
vi.mock('node:fs', async original => ({ ...(await original()), writeFileSync: vi.fn(), mkdirSync: vi.fn() }))

const SCRIPT = fileURLToPath(new URL('../m20-visible-to.mjs', import.meta.url))
const MARKER = 'migrations/m20-visible-to'
const BACKUP = '--backup=gs://bucket/pre-m20'
const argv = process.argv
let store
let commits
let output
let failCommit
let beforeCommit

// Firestore REST as the script uses it: paged lists with a field mask, single gets and all-or-nothing commits.
async function firestore(url, { method, body }) {
  const reply = (status, json) => ({ status, ok: status < 400, json: async () => json, text: async () => JSON.stringify(json) })
  const { pathname, searchParams } = new URL(url)
  const path = decodeURIComponent(pathname.split('/documents')[1]).replace(/^\//, '')
  if (method === 'POST') {
    const { writes } = JSON.parse(body)
    commits.push(writes)
    beforeCommit?.()
    if (commits.length === failCommit) return reply(503, { error: 'unavailable' })
    const target = write => write.update.name.split('/documents/')[1]
    if (writes.length > 500) return reply(400, {})
    if (writes.some(write => write.currentDocument?.exists && !store.has(target(write)))) return reply(404, { error: 'No document to update' })
    for (const write of writes) store.set(target(write), { ...(write.updateMask ? store.get(target(write)) : {}), ...fromFields(write.update.fields) })
    return reply(200, {})
  }
  if (path.includes('/')) return store.has(path) ? reply(200, { name: path, fields: toFields(store.get(path)) }) : reply(404, {})
  const mask = searchParams.getAll('mask.fieldPaths')
  const start = Number(searchParams.get('pageToken') ?? 0)
  const size = Number(searchParams.get('pageSize'))
  const all = [...store].filter(([key]) => key.startsWith(`${path}/`))
  const documents = all.slice(start, start + size).map(([key, data]) => ({ name: `x/documents/${key}`, fields: toFields(Object.fromEntries(Object.entries(data).filter(([field]) => mask.includes(field)))) }))
  return reply(200, { documents, ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}) })
}

async function run(...args) {
  process.argv = ['node', SCRIPT, ...args]
  vi.resetModules()
  try { await import('../m20-visible-to.mjs') } finally { process.argv = argv }
}

beforeEach(() => {
  commits = []
  output = []
  failCommit = 0
  beforeCommit = undefined
  store = new Map([
    ['hr_employees/1', { name: 'Asha Rao', email: 'Exec@x.com', managerEmail: 'Boss@x.com' }],
    ['crm_leads/a', { name: 'Kiran Buyer', phone: '9876543210', execEmail: 'exec@x.com' }],
    ['crm_deals/a', { customer: 'Kiran Buyer', execEmail: 'EXEC@x.com' }],
    ['crm_visits/a', { execEmail: 'solo@x.com', visibleTo: ['old@x.com'] }],
    ['crm_tasks/a', { title: 't' }],
    ['crm_payments/a', { execEmail: 'exec@x.com' }],
  ])
  writeFileSync.mockReset()
  execFileSync.mockReset().mockImplementation((_command, args) => (args[0] === 'storage' ? 'gs://bucket/pre-m20/' : 'token'))
  vi.stubGlobal('fetch', vi.fn(firestore))
  for (const level of ['log', 'info', 'warn', 'error']) vi.spyOn(console, level).mockImplementation((...parts) => { output.push(parts.join(' ')) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); process.argv = argv })

describe('dry run', () => {
  it('is the default and writes nothing, not even the marker', async () => {
    const before = structuredClone([...store])
    await run()
    expect(commits).toEqual([])
    expect([...store]).toEqual(before)
    expect(output.join('\n')).toContain('mode: dry-run  writes: 4  applied: false')
  })
  it('importing the module runs nothing', () => { expect(fetch).not.toHaveBeenCalled() })
})

describe('apply', () => {
  it.each([[['--apply']], [['--apply', '--backup=']], [['--apply', '--backup=C:/x']], [['--apply', '--backup=gs://bucket']], [['--aply']]])('%j is refused before any write', async args => {
    await expect(run(...args)).rejects.toThrow()
    expect(commits).toEqual([])
  })
  it('a backup that is missing or empty is refused', async () => {
    execFileSync.mockImplementation((_command, args) => (args[0] === 'storage' ? '' : 'token'))
    await expect(run('--apply', BACKUP)).rejects.toThrow(/empty or missing/)
    execFileSync.mockImplementation((_command, args) => { if (args[0] === 'storage') throw new Error('404'); return 'token' })
    await expect(run('--apply', BACKUP)).rejects.toThrow(/not found/)
    expect(commits).toEqual([])
  })
  it('stamps the four collections, changes no other field, and writes the marker last', async () => {
    await run('--apply', BACKUP)
    expect(store.get('crm_leads/a')).toEqual({ name: 'Kiran Buyer', phone: '9876543210', execEmail: 'exec@x.com', visibleTo: ['exec@x.com', 'boss@x.com'] })
    expect(store.get('crm_deals/a').visibleTo).toEqual(['exec@x.com', 'boss@x.com'])
    expect(store.get('crm_visits/a').visibleTo).toEqual(['solo@x.com'])
    expect(store.get('crm_tasks/a').visibleTo).toEqual([])
    expect(store.get('crm_payments/a')).not.toHaveProperty('visibleTo')
    expect(commits.at(-1)[0].update.name).toContain(MARKER)
    expect(commits.slice(0, -1).flat().some(write => write.update.name.includes('migrations/'))).toBe(false)
  })
  it('a second run writes nothing; --force plans only what is wrong', async () => {
    await run('--apply', BACKUP)
    const count = commits.length
    await run('--apply', BACKUP)
    expect(commits).toHaveLength(count)
    store.get('crm_tasks/a').visibleTo = ['junk@x.com']
    await run('--apply', '--force', BACKUP)
    expect(commits[count]).toHaveLength(1)
  })
  it('a failure halfway leaves no marker, and the next run finishes the rest', async () => {
    for (let index = 0; index < 900; index += 1) store.set(`crm_leads/n${index}`, { execEmail: 'exec@x.com' })
    failCommit = 2
    await expect(run('--apply', BACKUP)).rejects.toThrow('503')
    expect(store.has(MARKER)).toBe(false)
    commits = []
    failCommit = 0
    await run('--apply', BACKUP)
    expect(commits.slice(0, -1).flat()).toHaveLength(504)
    expect(store.has(MARKER)).toBe(true)
    expect([...store].filter(([key, data]) => /^crm_(leads|deals|visits|tasks)\//.test(key) && !data.visibleTo)).toEqual([])
  })
  it('a failed marker write is an error, and the next run writes it', async () => {
    failCommit = 2
    await expect(run('--apply', BACKUP)).rejects.toThrow('503')
    expect(store.has(MARKER)).toBe(false)
    await run('--apply', BACKUP)
    expect(store.has(MARKER)).toBe(true)
  })
  // Firestore answers 404 to the whole commit when one row of it is gone.
  it('a row deleted while it runs never ends in a marker with other rows unstamped', async () => {
    beforeCommit = () => { store.delete('crm_tasks/a') }
    await run('--apply', BACKUP).catch(() => undefined)
    const unstamped = ['crm_leads/a', 'crm_deals/a'].filter(key => !store.get(key).visibleTo)
    expect({ marker: store.has(MARKER), unstamped }).not.toEqual({ marker: true, unstamped: ['crm_leads/a', 'crm_deals/a'] })
  })
  it('prints and reports no personal data', async () => {
    await run()
    await run('--apply', BACKUP)
    const text = [...output, ...writeFileSync.mock.calls.map(call => String(call[1]))].join('\n')
    expect(writeFileSync).toHaveBeenCalledTimes(2)
    expect(text).not.toMatch(/@x\.com|Asha|Kiran|9876543210/)
  })
})

describe('buildPlan agrees with the trigger', () => {
  const plan = (employees, data) => {
    const [write] = buildPlan({ employees: employees.map((employee, index) => ({ id: String(index), data: employee })), rows: { crm_leads: [{ id: 'a', data }] } }).writes
    return write && fromFields(write.update.fields).visibleTo
  }
  it('empty database', () => {
    expect(buildPlan({ employees: [], rows: {} })).toEqual({ report: { stamped: {}, noExecutive: 0 }, writes: [] })
  })
  it.each([
    ['chain', [{ email: 'e@x.com', managerEmail: 'm@x.com' }, { email: 'm@x.com', managerEmail: 'top@x.com' }], 'm@x.com'],
    ['cycle', [{ email: 'e@x.com', managerEmail: 'm@x.com' }, { email: 'm@x.com', managerEmail: 'e@x.com' }], 'm@x.com'],
    ['own manager', [{ email: 'e@x.com', managerEmail: 'e@x.com' }], 'e@x.com'],
    ['no manager', [{ email: 'e@x.com' }], ''],
    ['first record blank', [{ email: 'e@x.com', managerEmail: '' }, { email: 'e@x.com', managerEmail: 'M@x.com' }], 'm@x.com'],
  ])('%s', (_label, employees, manager) => {
    expect(plan(employees, { execEmail: 'E@x.com ' })).toEqual(visibleToFor('e@x.com', manager))
  })
  // HR allows an employee without an address (src/hr/employeeForm.ts toEmployeeDoc).
  it('a row without an executive is shown to nobody, even when an employee has no address', () => {
    for (const employee of [{ managerEmail: 'm@x.com' }, { email: '', managerEmail: 'm@x.com' }]) expect(plan([employee], { execEmail: '' })).toEqual([])
  })
})
