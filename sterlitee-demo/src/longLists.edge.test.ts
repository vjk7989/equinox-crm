import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>
const store = vi.hoisted(() => ({ rows: {} as Record<string, Row[]> }))
const live = (name: string) => ({ rows: [...(store.rows[name] ?? [])], loading: false, error: '' })
vi.mock('./firebase', () => ({ auth: {}, db: {}, functions: {}, storage: {}, googleProvider: {} }))
vi.mock('./hr/store', async original => ({
  ...(await original<object>()),
  useCollection: (name: string) => live(name),
  useDocument: () => ({ data: null, loading: false, error: '' }),
  useEmployees: () => live('hr_employees'),
  useAllRequests: () => live('hr_requests'),
  useMyRequests: () => live('hr_requests'),
}))
vi.mock('./crm/context', async original => ({ ...(await original<object>()), useCrm: () => ({ role: { id: 'admin', name: 'Admin', view: [], create: [] }, user: { email: 'a@x.in', name: 'A' }, notify: () => {} }) }))

const { Tasks } = await import('./pages/Tasks')
const { BookingList } = await import('./pages/Bookings')
const { Recruitment } = await import('./hr/pages/Recruitment')
const { Employees } = await import('./hr/pages/Employees')
const { Exits } = await import('./hr/pages/Exits')
const { DEFAULT_CRM_SETTINGS } = await import('./crm/crmSettings')

const many = (count: number, make: (index: number) => Row) => Array.from({ length: count }, (_, index) => make(index))
const pad = (index: number) => String(index).padStart(3, '0')
const settings = { candidateStages: ['Applied', 'Interview'], departments: [], entities: [], exitClearances: [], letterTemplates: [], leaveTypes: [] }
const env = { settings, isHr: true, user: { email: 'a@x.in', name: 'A' }, role: { id: 'admin' }, directory: { users: [] }, notify: () => {} }
const render = (component: unknown, props: object) => renderToStaticMarkup(h(component as never, props as never))
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length

describe('screens draw 50 rows and keep the full numbers', () => {
  it('Tasks sorts all rows before cutting, so the soonest task is drawn even if stored last', () => {
    const tasks = many(119, index => ({ id: `t${index}`, title: `Task-${pad(index)};`, kind: 'call', exec: 'A', status: 'Open', start: `2026-12-22T10:00:00.${pad(index)}Z` }))
    tasks.push({ id: 'first', title: 'Soonest;', kind: 'call', exec: 'A', status: 'Open', start: '2020-01-01T00:00:00.000Z' })
    const html = render(Tasks, { tasks, visits: [], role: { id: 'admin', view: [], create: ['tasks', 'visits'] }, actions: { patchTask: () => {}, patchVisit: () => {} } })
    expect(html).toContain('Soonest;')
    expect(count(html, /type="checkbox"/g)).toBe(50)
    expect(html).toContain('Load more (70 left)')
  })
  it('Bookings tiles count every booking', () => {
    const rows = many(120, index => ({ id: `B${index}`, status: 'confirmed', kycComplete: false, customers: [], unitId: '', bookedOn: '2026-12-01' }))
    const html = render(BookingList, { rows, loading: false, failed: false, retry: () => {}, settings: DEFAULT_CRM_SETTINGS.bookings, onOpen: () => {} })
    expect(html).toContain('Load more (70 left)')
    expect(count(html, />120</g)).toBeGreaterThanOrEqual(2)
  })
  it('Recruitment pages each stage on its own and heads it with the full count', () => {
    store.rows = { hr_candidates: [...many(70, index => ({ id: `a${index}`, name: `App-${index};`, stage: 'Applied', createdAt: index })), ...many(50, index => ({ id: `i${index}`, name: `Int-${index};`, stage: 'Interview', createdAt: index }))] }
    const html = render(Recruitment, { env, param: 'board' })
    expect(html).toContain('>70<')
    expect([...html.matchAll(/Load more \((\d+) left\)/g)].map(match => match[1])).toEqual(['20'])
    expect(html).toContain('Int-0;')
    expect(html).not.toContain('App-0;')
    expect(html).toContain('App-69;')
  })
  it('Employees shows a manager outside the first 50', () => {
    store.rows = { hr_employees: [...many(60, index => ({ id: `e${index}`, name: `Emp-${pad(index)}`, status: 'active', joinDate: '2026-01-01', managerEmpId: 'boss' })), { id: 'boss', name: 'Zed Boss', status: 'active', joinDate: '2020-01-01' }] }
    const html = render(Employees, { env, param: '' })
    expect(html).toContain('Load more (11 left)')
    expect(count(html, /<td>Zed Boss<\/td>/g)).toBe(50)
  })
  it('Exits pages both lists, soonest last day first', () => {
    store.rows = {
      hr_exits: many(60, index => ({ id: `x${index}`, name: `Exit-${pad(index)};`, lastWorkingDay: `2027-${String(12 - Math.floor(index / 28)).padStart(2, '0')}-${String(28 - (index % 28)).padStart(2, '0')}`, status: 'notice', clearances: {}, handover: [], assets: [] })),
      hr_requests: many(55, index => ({ id: `r${index}`, type: 'resignation', status: 'pending', employeeEmail: `p${index}@x.in`, payload: {}, steps: [] })),
    }
    const html = render(Exits, { settings, notify: () => {} })
    expect(html).toContain('Load more (5 left)')
    expect(html).toContain('Load more (10 left)')
    expect(html).toContain('Exit-059;')
    expect(html).not.toContain('Exit-000;')
  })
})

describe('the cut list is only ever drawn', () => {
  it.each(['pages/Tasks.tsx', 'hr/pages/Employees.tsx', 'hr/pages/Recruitment.tsx', 'hr/pages/Exits.tsx', 'pages/crmSettings/QuestionnaireSection.tsx'])('%s', file => {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
    expect(source.match(/\.visible\b/g)!.length).toBe(source.match(/\.visible\.map\(/g)!.length)
  })
  it('exports and imports are fed the full lists', () => {
    const read = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
    expect(read('pages/crmSettings/QuestionnaireSection.tsx')).toContain('responsesToCsv(bank, rows)')
    expect(read('pages/crmSettings/QuestionnaireSection.tsx')).toContain('JSON.stringify(rows, null, 2)')
    expect(read('hr/pages/Employees.tsx')).toMatch(/<ImportModal env=\{env\} employees=\{rows\}/)
  })
})
