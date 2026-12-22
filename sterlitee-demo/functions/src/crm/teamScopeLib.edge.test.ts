import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bookingExecRestamp, dealTeamScope, leadTeamScope, managerTeamScope, taskTeamScope, visitTeamScope } from '../execRestamp'
import { restampTeam, stampRow, TEAM_COLLECTIONS, visibleToFor } from './teamScopeLib'

type Data = Record<string, unknown>
type Hooks = { beforeWrite?: () => void; failOnCommit?: number }

// Supports direct reads, batches and transactions, so a fix may use any of them.
function fakeDb(seed: Record<string, Data>, hooks: Hooks = {}) {
  const docs = new Map(Object.entries(seed))
  const writes: string[] = []
  let commits = 0
  let hooked = false
  const beforeWrite = () => { if (!hooked) { hooked = true; hooks.beforeWrite?.() } }
  const apply = (path: string, changes: Data) => {
    if (!docs.has(path)) throw Object.assign(new Error('5 NOT_FOUND'), { code: 5 })
    writes.push(path)
    docs.set(path, { ...docs.get(path), ...changes })
  }
  const snapshot = (path: string) => { const data = docs.get(path); return { exists: data !== undefined, id: path.split('/').pop(), ref: ref(path), data: () => data } }
  const ref = (path: string): { path: string; get: () => Promise<unknown>; update: (changes: Data) => Promise<void> } => ({
    path, get: async () => snapshot(path), update: async changes => { beforeWrite(); apply(path, changes) },
  })
  const batch = () => {
    const queued: [string, Data][] = []
    return {
      update: (target: { path: string }, changes: Data) => { queued.push([target.path, changes]) },
      commit: async () => {
        beforeWrite()
        commits += 1
        if (commits === hooks.failOnCommit) throw new Error('unavailable')
        if (queued.length > 500) throw new Error('batch too large')
        for (const [path, changes] of queued) apply(path, changes)
      },
    }
  }
  const matching = (name: string, filters: [string, string, unknown][]) => {
    const get = async () => {
      const found = [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => (op === 'in' ? (value as unknown[]).includes(data[field]) : data[field] === value)))
      return { docs: found.map(([path]) => { const data = docs.get(path); return { ...snapshot(path), data: () => data } }) }
    }
    return { get, where: (field: string, op: string, value: unknown) => matching(name, [...filters, [field, op, value]]) }
  }
  const db = {
    doc: ref, batch, collection: (name: string) => matching(name, []),
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      beforeWrite()
      const queue = batch()
      const result = await run({ get: (target: { get: () => Promise<unknown> }) => target.get(), update: queue.update })
      await queue.commit()
      return result
    },
  }
  return { db: db as never, docs, writes, stamp: (path: string) => docs.get(path)?.visibleTo }
}

const hr = (email: string, managerEmail: string, more: Data = {}) => ({ email, managerEmail, ...more })
const LEAD = 'crm_leads/a'

describe('visibleToFor', () => {
  it.each([[null, null], [7, {}], ['  ', '\t'], [[], undefined]])('junk %j and %j name nobody', (exec, manager) => {
    expect(visibleToFor(exec, manager)).toEqual([])
  })
  it('keeps the manager of an unassigned row out only when there is none', () => {
    expect(visibleToFor(' E@X.com', ' ')).toEqual(['e@x.com'])
  })
})

describe('stampRow: who is named', () => {
  const run = async (employees: Data[], execEmail: unknown) => {
    const row = execEmail === undefined ? {} : { execEmail }
    const fake = fakeDb({ [LEAD]: row, ...Object.fromEntries(employees.map((data, index) => [`hr_employees/${index}`, data])) })
    await stampRow(fake.db, LEAD, undefined, row)
    return fake.stamp(LEAD)
  }
  it('only the direct manager, not the whole chain', async () => {
    expect(await run([hr('e@x.com', 'm@x.com'), hr('m@x.com', 'top@x.com')], 'e@x.com')).toEqual(['e@x.com', 'm@x.com'])
  })
  it('two people managing each other, or someone managing themselves, ends', async () => {
    expect(await run([hr('e@x.com', 'm@x.com'), hr('m@x.com', 'e@x.com')], 'e@x.com')).toEqual(['e@x.com', 'm@x.com'])
    expect(await run([hr('e@x.com', 'e@x.com')], 'e@x.com')).toEqual(['e@x.com'])
  })
  it('no employee record, no manager, a missing or junk executive', async () => {
    expect(await run([], 'e@x.com')).toEqual(['e@x.com'])
    expect(await run([{ email: 'e@x.com' }], 'e@x.com')).toEqual(['e@x.com'])
    for (const exec of [undefined, null, '', 7]) expect(await run([hr('', 'm@x.com')], exec)).toEqual([])
  })
  it('a row with a mixed-case executive still finds the manager', async () => {
    expect(await run([hr('e@x.com', 'M@X.com')], 'E@X.com')).toEqual(['e@x.com', 'm@x.com'])
  })
  it('a rehired person has the current record\'s manager, not the exited one\'s', async () => {
    expect(await run([hr('e@x.com', 'old@x.com', { status: 'exited' }), hr('e@x.com', 'new@x.com', { status: 'active' })], 'e@x.com')).toEqual(['e@x.com', 'new@x.com'])
  })
})

describe('stampRow: events late, repeated or for a gone row', () => {
  const EMPLOYEES = { 'hr_employees/1': hr('a@x.com', 'ma@x.com'), 'hr_employees/2': hr('b@x.com', 'mb@x.com'), 'hr_employees/3': hr('c@x.com', 'mc@x.com') }
  const at = (exec: string) => ({ execEmail: `${exec}@x.com`, visibleTo: ['a@x.com', 'ma@x.com'] })

  it('two reassignments handled in reverse order end with the last executive\'s team', async () => {
    const fake = fakeDb({ ...EMPLOYEES, [LEAD]: at('c') })
    await stampRow(fake.db, LEAD, at('b'), at('c'))
    await stampRow(fake.db, LEAD, at('a'), at('b'))
    expect(fake.stamp(LEAD)).toEqual(['c@x.com', 'mc@x.com'])
  })
  it('a late create event does not undo a reassignment', async () => {
    const fake = fakeDb({ ...EMPLOYEES, [LEAD]: { execEmail: 'b@x.com', visibleTo: ['b@x.com', 'mb@x.com'] } })
    await stampRow(fake.db, LEAD, undefined, { execEmail: 'a@x.com' })
    expect(fake.stamp(LEAD)).toEqual(['b@x.com', 'mb@x.com'])
  })
  it('the same event twice ends in the same stamp', async () => {
    const fake = fakeDb({ ...EMPLOYEES, [LEAD]: at('b') })
    for (let turn = 0; turn < 2; turn += 1) await stampRow(fake.db, LEAD, at('a'), at('b'))
    expect(fake.stamp(LEAD)).toEqual(['b@x.com', 'mb@x.com'])
  })
  it('a row deleted before the event runs is skipped quietly', async () => {
    const fake = fakeDb(EMPLOYEES)
    await expect(stampRow(fake.db, LEAD, undefined, { execEmail: 'a@x.com' })).resolves.toBe(false)
  })
  it.each([{ execEmail: 'a@x.com' }, { execEmail: '' }, {}, { execEmail: 'A@X.com' }])('its own write never triggers another: %j', async (row: Data) => {
    const fake = fakeDb({ ...EMPLOYEES, [LEAD]: row })
    let before: Data | undefined
    let after: Data | undefined = row
    let rounds = 0
    while (await stampRow(fake.db, LEAD, before, after) && rounds < 10) { rounds += 1; before = after; after = fake.docs.get(LEAD) }
    expect(rounds).toBe(1)
    expect(fake.writes).toHaveLength(1)
  })
  it('changing only the letter case of the executive does not write', async () => {
    const fake = fakeDb(EMPLOYEES)
    expect(await stampRow(fake.db, LEAD, at('a'), { ...at('a'), execEmail: 'A@x.com' })).toBe(false)
  })
})

describe('restampTeam', () => {
  const old = ['e@x.com', 'old@x.com']
  const change = [hr('e@x.com', 'old@x.com'), hr('e@x.com', 'new@x.com')] as const
  const seed = (count: number, employee: Data = change[1]) => ({ 'hr_employees/1': employee, ...Object.fromEntries(Array.from({ length: count }, (_unused, index) => [`crm_leads/${index}`, { execEmail: 'e@x.com', visibleTo: old }])) }) as Record<string, Data>

  it.each([399, 400, 401, 801])('%i rows are all restamped', async count => {
    const fake = fakeDb(seed(count))
    expect(await restampTeam(fake.db, ...change)).toBe(count)
    expect(Array.from({ length: count }, (_unused, index) => fake.stamp(`crm_leads/${index}`)).every(stamp => JSON.stringify(stamp) === '["e@x.com","new@x.com"]')).toBe(true)
  })
  it('an error halfway is raised, and a second run finishes the rest only', async () => {
    const fake = fakeDb(seed(900), { failOnCommit: 2 })
    await expect(restampTeam(fake.db, ...change)).rejects.toThrow('unavailable')
    expect(await restampTeam(fake.db, ...change)).toBe(500)
    expect(await restampTeam(fake.db, ...change)).toBe(0)
  })
  it('a late event uses the manager of now, not the one it carries', async () => {
    const fake = fakeDb(seed(1, hr('e@x.com', 'newest@x.com')))
    await restampTeam(fake.db, ...change)
    expect(fake.stamp('crm_leads/0')).toEqual(['e@x.com', 'newest@x.com'])
  })
  it('a row reassigned while the restamp runs keeps its new team', async () => {
    const hooks: Hooks = {}
    const fake = fakeDb(seed(1), hooks)
    hooks.beforeWrite = () => { fake.docs.set('crm_leads/0', { execEmail: 'z@x.com', visibleTo: ['z@x.com'] }) }
    await restampTeam(fake.db, ...change)
    expect(fake.stamp('crm_leads/0')).toEqual(['z@x.com'])
  })
  it('a new hire, a removed manager and an address change', async () => {
    const hired = fakeDb(seed(1))
    expect(await restampTeam(hired.db, undefined, change[1])).toBe(1)
    const removed = fakeDb(seed(1, hr('e@x.com', '')))
    await restampTeam(removed.db, change[0], hr('e@x.com', ''))
    expect(removed.stamp('crm_leads/0')).toEqual(['e@x.com'])
    const moved = fakeDb({ ...seed(1, hr('e2@x.com', 'new@x.com')), 'crm_leads/new': { execEmail: 'e2@x.com' } })
    await restampTeam(moved.db, change[0], hr('e2@x.com', 'new@x.com'))
    expect(moved.stamp('crm_leads/0')).toEqual(['e@x.com'])
    expect(moved.stamp('crm_leads/new')).toEqual(['e2@x.com', 'new@x.com'])
  })
  it('rows stored with a mixed-case executive lose the old manager too', async () => {
    const fake = fakeDb({ ...seed(0), [LEAD]: { execEmail: 'E@x.com', visibleTo: old } })
    await restampTeam(fake.db, ...change)
    expect(fake.stamp(LEAD)).toEqual(['e@x.com', 'new@x.com'])
  })
  it('an employee without an address touches nothing', async () => {
    const fake = fakeDb({ 'hr_employees/1': hr('', 'm@x.com'), [LEAD]: { execEmail: '', visibleTo: [] } })
    expect(await restampTeam(fake.db, hr('', 'a@x.com'), hr('', 'm@x.com'))).toBe(0)
    expect(await restampTeam(fake.db, undefined, undefined)).toBe(0)
  })
})

describe('triggers', () => {
  type Endpoint = { eventTrigger: { eventType: string; eventFilterPathPatterns?: Record<string, string>; retry?: unknown } }
  const endpoint = (trigger: unknown) => (trigger as { __endpoint: Endpoint }).__endpoint.eventTrigger
  beforeEach(() => { vi.restoreAllMocks() })
  it('watch every team collection and HR, on every write', () => {
    const triggers = [leadTeamScope, dealTeamScope, visitTeamScope, taskTeamScope]
    expect(triggers.map(trigger => endpoint(trigger).eventFilterPathPatterns?.document)).toEqual(TEAM_COLLECTIONS.map(name => `${name}/{id}`))
    expect(endpoint(managerTeamScope).eventFilterPathPatterns?.document).toBe('hr_employees/{empId}')
    for (const trigger of [...triggers, managerTeamScope]) expect(endpoint(trigger).eventType).toBe('google.cloud.firestore.document.v1.written')
    expect(endpoint(bookingExecRestamp).eventType).toBe('google.cloud.firestore.document.v1.updated')
  })
  // Without a retry, a restamp that fails halfway leaves the old manager reading the remaining rows for good.
  it('are retried after an error', () => {
    for (const trigger of [leadTeamScope, dealTeamScope, visitTeamScope, taskTeamScope, managerTeamScope]) expect(endpoint(trigger).retry).toBe(true)
  })
})
