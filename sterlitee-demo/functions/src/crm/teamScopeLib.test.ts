import { describe, expect, it } from 'vitest'
import { restampTeam, stampRow, visibleToFor } from './teamScopeLib'

type Data = Record<string, unknown>

function fakeDb(seed: Record<string, Data>) {
  const docs = new Map(Object.entries(seed))
  const writes: string[] = []
  let reads = 0
  const ref = (path: string) => ({ path, get: async () => ({ ref: ref(path), data: () => docs.get(path) }), update: async (changes: Data) => { writes.push(path); docs.set(path, { ...docs.get(path), ...changes }) } })
  const db = {
    doc: ref,
    collection: (name: string) => {
      const query = (match: (data: Data) => boolean) => ({
        get: async () => {
          reads += 1
          return { docs: [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && match(data)).map(([path, data]) => ({ ref: ref(path), data: () => data })) }
        },
      })
      return { ...query(() => true), where: (field: string, _op: string, value: unknown) => query(data => data[field] === value) }
    },
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      get: (target: { get: () => Promise<unknown> }) => target.get(),
      update: (target: ReturnType<typeof ref>, changes: Data) => { void target.update(changes) },
    }),
  }
  return { db: db as never, docs, writes, reads: () => reads }
}

const EMPLOYEES = { 'hr_employees/1': { email: 'e@x.com', managerEmail: 'Lead@x.com' }, 'hr_employees/2': { email: 'solo@x.com', managerEmail: '' } }

describe('visibleToFor', () => {
  it('lists the executive and manager once each, lower-case, without blanks', () => {
    expect(visibleToFor('E@x.com ', 'lead@x.com')).toEqual(['e@x.com', 'lead@x.com'])
    expect(visibleToFor('e@x.com', 'E@x.com')).toEqual(['e@x.com'])
    expect(visibleToFor('', undefined)).toEqual([])
  })
})

describe('stampRow', () => {
  it('stamps a new row with the executive and reporting manager', async () => {
    const fake = fakeDb({ ...EMPLOYEES, 'crm_leads/a': { execEmail: 'e@x.com' } })
    expect(await stampRow(fake.db, 'crm_leads/a', undefined, { execEmail: 'e@x.com' })).toBe(true)
    expect(fake.docs.get('crm_leads/a')?.visibleTo).toEqual(['e@x.com', 'lead@x.com'])
  })
  it('restamps a row that changed hands, so the old team stops seeing it', async () => {
    const fake = fakeDb({ ...EMPLOYEES, 'crm_leads/a': { execEmail: 'solo@x.com', visibleTo: ['e@x.com', 'lead@x.com'] } })
    const before = { execEmail: 'e@x.com', visibleTo: ['e@x.com', 'lead@x.com'] }
    await stampRow(fake.db, 'crm_leads/a', before, { ...before, execEmail: 'solo@x.com' })
    expect(fake.docs.get('crm_leads/a')?.visibleTo).toEqual(['solo@x.com'])
  })
  it('does nothing on a delete, an unrelated edit or its own write', async () => {
    const fake = fakeDb({ ...EMPLOYEES })
    const row = { execEmail: 'e@x.com', visibleTo: ['e@x.com', 'lead@x.com'] }
    expect(await stampRow(fake.db, 'crm_leads/a', row, undefined)).toBe(false)
    expect(await stampRow(fake.db, 'crm_leads/a', row, { ...row, name: 'n' })).toBe(false)
    expect(await stampRow(fake.db, 'crm_leads/a', { execEmail: 'e@x.com' }, row)).toBe(false)
    expect(fake.reads()).toBe(0)
    expect(fake.writes).toEqual([])
  })
})

describe('restampTeam', () => {
  const rows = () => ({
    'hr_employees/1': { email: 'e@x.com', managerEmail: 'new@x.com' },
    ...Object.fromEntries(['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks'].map(name => [`${name}/a`, { execEmail: 'e@x.com', visibleTo: ['e@x.com', 'old@x.com'] }])),
    'crm_leads/other': { execEmail: 'o@x.com', visibleTo: ['o@x.com'] },
    'crm_payments/a': { execEmail: 'e@x.com' },
  })
  it('restamps all four collections after a manager change, and nothing else', async () => {
    const fake = fakeDb(rows())
    expect(await restampTeam(fake.db, { email: 'e@x.com', managerEmail: 'old@x.com' }, { email: 'e@x.com', managerEmail: 'new@x.com' })).toBe(4)
    expect(fake.writes.sort()).toEqual(['crm_deals/a', 'crm_leads/a', 'crm_tasks/a', 'crm_visits/a'])
    expect(fake.docs.get('crm_tasks/a')?.visibleTo).toEqual(['e@x.com', 'new@x.com'])
  })
  it('drops the manager when the employee record is deleted', async () => {
    const seed: Record<string, Data> = rows()
    delete seed['hr_employees/1']
    const fake = fakeDb(seed)
    await restampTeam(fake.db, { email: 'e@x.com', managerEmail: 'old@x.com' }, undefined)
    expect(fake.docs.get('crm_leads/a')?.visibleTo).toEqual(['e@x.com'])
  })
  it('ignores an HR edit that leaves the reporting line alone', async () => {
    const fake = fakeDb(rows())
    expect(await restampTeam(fake.db, { email: 'e@x.com', managerEmail: 'a@x.com', name: 'A' }, { email: 'E@x.com', managerEmail: 'a@x.com', name: 'B' })).toBe(0)
    expect(fake.reads()).toBe(0)
  })
})
