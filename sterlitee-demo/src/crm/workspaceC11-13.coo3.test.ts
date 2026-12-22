import { describe, expect, it } from 'vitest'
import { assignChanges, auditDetail, patchMany, selectedRows, toggleAll, toggleId } from './bulkActions'
import { buildLeadViewContext, istWeek, matchesLeadView, visibleLeadViews } from './leadViews'
import { emptyColumnKeys, loadChoices, saveChoices, visibleColumns } from './columns'
import { DEFAULT_LEAD_VIEWS, sanitizeLeadViews } from './crmSettings'
import { LEAD_CONFIG, dateWindowProblem, findDuplicateEmail, lastContactProblem } from './recordConfig'

// C11 bulk actions, C12 saved lead views, C13 auto-hidden columns.
describe('C11 bulk actions', () => {
  const rows = [{ id: 'L1', exec: 'A' }, { id: 'L2', exec: 'A' }, { id: 'L3', exec: 'B' }]

  it('assign sets both exec and execEmail', () => {
    expect(assignChanges({ email: 'ravi@x.com', name: 'Ravi' })).toEqual({ exec: 'Ravi', execEmail: 'ravi@x.com' })
  })

  it('one patch for the batch: only the chosen rows change, others keep identity', () => {
    const next = patchMany(rows, ['L1', 'L3'], { status: 'sm-rnr' })
    expect(next.map(row => row.status)).toEqual(['sm-rnr', undefined, 'sm-rnr'])
    expect(next[1]).toBe(rows[1])
    expect(rows[0]).not.toHaveProperty('status')
  })

  it('numeric ids match their string selection', () => {
    expect(patchMany([{ id: 7 }], ['7'], { x: 1 })[0]).toEqual({ id: 7, x: 1 })
  })

  it('empty selection changes nothing', () => {
    expect(patchMany(rows, [], { status: 'x' })).toEqual(rows)
  })

  it('audit detail: counts only', () => {
    expect(auditDetail('assign', 3)).toEqual({ event: 'bulk_update', detail: 'assign 3' })
    expect(auditDetail('status', 1)).toEqual({ event: 'bulk_update', detail: 'status 1' })
    expect(auditDetail('export', 0)).toEqual({ event: 'export', detail: 'leads 0 rows' })
  })

  it('select-all selects only the shown (filtered) rows', () => {
    expect([...toggleAll(new Set(['HIDDEN']), ['L1', 'L2'])].sort()).toEqual(['L1', 'L2'])
  })

  it('select-all when all shown are selected clears; with no rows shown selects nothing', () => {
    expect(toggleAll(new Set(['L1', 'L2']), ['L1', 'L2']).size).toBe(0)
    expect(toggleAll(new Set(['L1']), []).size).toBe(0)
  })

  it('selectedRows drops ids no longer shown', () => {
    expect(selectedRows(rows.slice(0, 2), new Set(['L1', 'L3'])).map(row => row.id)).toEqual(['L1'])
  })

  it('toggleId never mutates its input', () => {
    const start = new Set(['L1'])
    expect([...toggleId(start, 'L2')].sort()).toEqual(['L1', 'L2'])
    expect([...toggleId(start, 'L1')]).toEqual([])
    expect([...start]).toEqual(['L1'])
  })
})

describe('C12 lead views', () => {
  const base = { email: 'Ravi@X.com', today: '2026-12-18', tasks: [], visits: [], doneVisitStatuses: ['Completed'], isFinal: (lead: Record<string, unknown>) => lead.status === 'sm-lost' }
  const ctx = (extra: Partial<typeof base> & Record<string, unknown> = {}) => buildLeadViewContext({ ...base, ...extra } as typeof base)

  it('My leads: execEmail case-insensitive; empty email matches nothing', () => {
    expect(matchesLeadView('my-leads', { execEmail: 'RAVI@x.com' }, ctx())).toBe(true)
    expect(matchesLeadView('my-leads', { execEmail: 'meera@x.com' }, ctx())).toBe(false)
    expect(matchesLeadView('my-leads', { execEmail: '' }, ctx({ email: '' }))).toBe(false)
  })

  it('My leads: surrounding spaces in the stored email still match', () => {
    expect(matchesLeadView('my-leads', { execEmail: ' ravi@x.com ' }, ctx())).toBe(true)
  })

  it.each([
    ['2026-12-17T18:30:00.000Z', true],
    ['2026-12-17T18:29:59.000Z', false],
    ['2026-12-18T18:29:59.000Z', true],
    ['2026-12-18T18:30:00.000Z', false],
    ['2026-12-18', true],
    ['', false],
    ['garbage', false],
  ])('New today: created %j -> %s (IST day)', (created, expected) => {
    expect(matchesLeadView('new-today', { created }, ctx())).toBe(expected)
  })

  it('Overdue: follow-up date before IST today; today is not overdue', () => {
    expect(matchesLeadView('overdue', { id: 'L1', followUpDate: '2026-12-17' }, ctx())).toBe(true)
    expect(matchesLeadView('overdue', { id: 'L1', followUpDate: '2026-12-18' }, ctx())).toBe(false)
    expect(matchesLeadView('overdue', { id: 'L1' }, ctx())).toBe(false)
  })

  it('Overdue: a final lead is excluded even if overdue', () => {
    expect(matchesLeadView('overdue', { id: 'L1', status: 'sm-lost', followUpDate: '2026-01-01' }, ctx())).toBe(false)
  })

  it('Overdue: open task started before today counts; done task does not', () => {
    const tasks = [{ leadId: 'L1', status: 'Open', start: '2026-12-17T05:30:00.000Z' }, { leadId: 'L2', status: 'Done', start: '2026-12-01T05:30:00.000Z' }]
    const context = ctx({ tasks } as never)
    expect(matchesLeadView('overdue', { id: 'L1' }, context)).toBe(true)
    expect(matchesLeadView('overdue', { id: 'L2' }, context)).toBe(false)
  })

  it('Overdue: task at 23:59 IST yesterday counts, 00:00 IST today does not', () => {
    const tasks = [{ leadId: 'L1', status: 'Open', start: '2026-12-17T18:29:00.000Z' }, { leadId: 'L2', status: 'Open', start: '2026-12-17T18:30:00.000Z' }]
    const context = ctx({ tasks } as never)
    expect(matchesLeadView('overdue', { id: 'L1' }, context)).toBe(true)
    expect(matchesLeadView('overdue', { id: 'L2' }, context)).toBe(false)
  })

  it('Overdue: a task with no status is open (as in the triggers and M5)', () => {
    const context = ctx({ tasks: [{ leadId: 'L1', start: '2026-12-01T05:30:00.000Z' }] } as never)
    expect(matchesLeadView('overdue', { id: 'L1' }, context)).toBe(true)
  })

  it('istWeek is Monday to Sunday, including when today is Sunday or Monday', () => {
    expect(istWeek('2026-12-18')).toEqual({ start: '2026-12-14', end: '2026-12-20' })
    expect(istWeek('2026-12-20')).toEqual({ start: '2026-12-14', end: '2026-12-20' })
    expect(istWeek('2026-12-21')).toEqual({ start: '2026-12-21', end: '2026-12-27' })
  })

  it.each([
    ['Mon 00:00 IST', '2026-12-13T18:30:00.000Z', true],
    ['Sun before 23:59 IST previous week', '2026-12-13T18:29:00.000Z', false],
    ['Sun 23:59 IST', '2026-12-20T18:29:00.000Z', true],
    ['next Mon 00:00 IST', '2026-12-20T18:30:00.000Z', false],
  ])('Visited this week: %s', (_label, when, expected) => {
    const context = ctx({ visits: [{ leadId: 'L1', status: 'Completed', when }] } as never)
    expect(matchesLeadView('visited-week', { id: 'L1' }, context)).toBe(expected)
  })

  it('Visited this week: only done visit statuses count', () => {
    const context = ctx({ visits: [{ leadId: 'L1', status: 'Scheduled', when: '2026-12-16T05:00:00.000Z' }] } as never)
    expect(matchesLeadView('visited-week', { id: 'L1' }, context)).toBe(false)
  })

  it('labels and visibility come from settings', () => {
    const views = sanitizeLeadViews({ overdue: { label: 'Late', visible: true }, 'new-today': { visible: false } })
    expect(visibleLeadViews(views)).toEqual([{ id: 'my-leads', label: 'My leads' }, { id: 'overdue', label: 'Late' }, { id: 'visited-week', label: 'Visited this week' }, { id: 'neglected', label: 'Neglected' }, { id: 'reactivation', label: 'Reactivation' }, { id: 'gre-desk', label: 'Walk-in (GRE)' }])
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS)).toHaveLength(7)
  })
})

describe('C13 columns', () => {
  const columns = [{ key: 'name' }, { key: 'status' }, { key: 'city' }, { key: 'budget', kind: 'money' }, { key: 'notes' }]
  const keep = ['name', 'status']

  it.each([[''], [null], [undefined], ['undefined'], ['null']])('column with only %j is hidden', value => {
    expect(emptyColumnKeys(columns, [{ name: 'A', city: value }, { name: 'B', city: value }], keep)).toContain('city')
  })

  it('money column with 0 / "0" everywhere is hidden; one non-zero keeps it', () => {
    expect(emptyColumnKeys(columns, [{ budget: 0 }, { budget: '0' }], keep)).toContain('budget')
    expect(emptyColumnKeys(columns, [{ budget: 0 }, { budget: 5 }], keep)).not.toContain('budget')
  })

  it('0 in a non-money column is a value', () => {
    expect(emptyColumnKeys([{ key: 'floor' }], [{ floor: 0 }], [])).toEqual([])
  })

  it('title and status always shown even when empty', () => {
    expect(emptyColumnKeys(columns, [{}], keep)).not.toEqual(expect.arrayContaining(['name', 'status']))
  })

  it('no rows: nothing hidden (avoid hiding everything while loading)', () => {
    expect(emptyColumnKeys(columns, [], keep)).toEqual([])
  })

  it('user choice overrides auto-hide both ways', () => {
    const rows = [{ name: 'A', city: '', notes: 'x' }]
    const shown = visibleColumns(columns, rows, { city: true, notes: false }, keep).map(column => column.key)
    expect(shown).toContain('city')
    expect(shown).not.toContain('notes')
  })

  it('a stored choice cannot hide the title column', () => {
    expect(visibleColumns(columns, [{ name: 'A' }], { name: false }, keep).map(column => column.key)).toContain('name')
  })

  it('persisted per email (case-insensitive) and module', () => {
    const data = new Map<string, string>()
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) }
    saveChoices('Ravi@X.com', 'leads', { city: true }, storage)
    expect(loadChoices('ravi@x.com', 'leads', storage)).toEqual({ city: true })
    expect(loadChoices('ravi@x.com', 'deals', storage)).toEqual({})
    expect(loadChoices('meera@x.com', 'leads', storage)).toEqual({})
  })

  it.each(['not json', '[1,2]', 'null', '"text"', '{"city":"yes","notes":false}'])('malformed stored value %j is safe', raw => {
    const result = loadChoices('a@x.com', 'leads', { getItem: () => raw })
    expect(Object.values(result).every(value => typeof value === 'boolean')).toBe(true)
  })

  it('storage that throws on read or write is safe', () => {
    expect(loadChoices('a@x.com', 'leads', { getItem: () => { throw new Error('denied') } })).toEqual({})
    expect(() => saveChoices('a@x.com', 'leads', {}, { setItem: () => { throw new Error('quota') } })).not.toThrow()
  })

  it('no explicit storage and localStorage blocked: still safe', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('SecurityError') } })
    try {
      expect(loadChoices('a@x.com', 'leads')).toEqual({})
      expect(() => saveChoices('a@x.com', 'leads', {})).not.toThrow()
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })
})

describe('QA-10 lead page checks', () => {
  const now = new Date(2026, 11, 19)
  it('date window runs from today to one year ahead', () => {
    expect(dateWindowProblem('2026-12-19', now)).toBe('')
    expect(dateWindowProblem('2027-12-19', now)).toBe('')
    expect(dateWindowProblem('2026-12-18', now)).not.toBe('')
    expect(dateWindowProblem('2027-12-20', now)).not.toBe('')
    expect(dateWindowProblem('', now)).toBe('')
  })
  it('finds a duplicate email, case-insensitive and trimmed, ignoring itself', () => {
    const leads = [{ id: 'L-1', name: 'Asha', email: 'Asha@X.com ' }, { id: 'L-2', name: 'Ravi', email: 'r@x.com' }]
    expect(findDuplicateEmail(' asha@x.COM', leads)?.name).toBe('Asha')
    expect(findDuplicateEmail('asha@x.com', leads, 'L-1')).toBeUndefined()
    expect(findDuplicateEmail('', leads)).toBeUndefined()
  })
  it('refuses clearing the last of phone and email', () => {
    expect(lastContactProblem({ phone: '', email: 'a@x.com' }, 'email', '')).toBe('Keep a phone or an email')
    expect(lastContactProblem({ phone: '9999999999', email: 'a@x.com' }, 'email', '')).toBe('')
    expect(lastContactProblem({ phone: '', email: 'a@x.com' }, 'email', 'b@x.com')).toBe('')
  })
  it('lead email is validated on edit', () => {
    const email = LEAD_CONFIG.details.find(field => field.kind === 'text' && field.key === 'email')
    expect(email && email.kind === 'text' && email.validate?.('nope')).toBeTruthy()
    expect(email && email.kind === 'text' && email.validate?.('a@x.com')).toBe('')
  })
})
