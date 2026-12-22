import { describe, expect, it } from 'vitest'
import type { ReactElement } from 'react'
import { HrRouter, hrParam, HR_PAGES } from './HrRouter'
import { Employees } from './pages/Employees'
import { Attendance } from './pages/Attendance'
import { Recruitment } from './pages/Recruitment'
import { MyHr } from './pages/MyHr'
import { resolveLegacyPage } from '../nav'
import type { HrEnv } from './env'
import type { PageId } from '../auth/roles'

// The App strips "#/" from the hash, resolves legacy ids, then hands HrRouter page base + hrParam(page).
const pageOf = (hash: string) => resolveLegacyPage(hash.replace(/^#\/?/, ''))
const env = {} as HrEnv

type El = ReactElement<Record<string, any>>
const find = (node: unknown, type: unknown): El | undefined => {
  if (Array.isArray(node)) { for (const child of node) { const hit = find(child, type); if (hit) return hit } return undefined }
  if (!node || typeof node !== 'object') return undefined
  const el = node as El
  // HrRouter renders each page through its lazy wrapper.
  if (el.type === (HR_PAGES[(type as { name: string }).name as keyof typeof HR_PAGES] ?? type)) return el
  return find(el.props?.children, type)
}
// Route a hash the way App does and return what the HR page receives.
const route = (hash: string) => {
  const page = pageOf(hash)
  const base = page.split('/')[0] as PageId
  return HrRouter({ page: base, param: hrParam(page), env })
}
// For hr-employees: what Employees renders (Directory or EmployeeFile with empId/tab).
const employeeView = (hash: string) => {
  const employees = find(route(hash), Employees)
  if (!employees) throw new Error('Employees not routed for ' + hash)
  return Employees(employees.props as { env: HrEnv; param: string }) as El
}
// What other HR pages saw before the change: only the second hash segment.
const legacyParam = (page: string) => page.split('/')[1] ?? ''

const FILE_TABS = ['job', 'personal', 'salary', 'documents', 'onboarding', 'assets', 'letters']

describe('A. employee file tabs via hrParam', () => {
  it.each(FILE_TABS)('deep link #/hr-employees/emp1/%s opens that tab', tab => {
    const view = employeeView(`#/hr-employees/emp1/${tab}`)
    expect(view.props.empId).toBe('emp1')
    expect(view.props.tab).toBe(tab)
  })

  it('passes id/tab to HrRouter, not just the id', () => {
    const employees = find(route('#/hr-employees/emp1/salary'), Employees)!
    expect(employees.props.param).toBe('emp1/salary')
  })

  it('bare #/hr-employees shows the directory', () => {
    const view = employeeView('#/hr-employees')
    expect(view.props.empId).toBeUndefined()
    expect((view.type as { name?: string }).name).toBe('Directory')
    expect(hrParam('hr-employees')).toBe('')
  })

  it('#/hr-employees/<id> opens the file on the default Job tab', () => {
    const view = employeeView('#/hr-employees/emp1')
    expect(view.props.empId).toBe('emp1')
    expect(view.props.tab).toBe('job')
  })

  it('trailing slash after the tab still opens the tab', () => {
    const view = employeeView('#/hr-employees/emp1/salary/')
    expect(view.props).toMatchObject({ empId: 'emp1', tab: 'salary' })
  })

  it('trailing slash after the id still opens that employee', () => {
    expect(employeeView('#/hr-employees/emp1/').props.empId).toBe('emp1')
  })

  it('extra segments after the tab keep id and tab', () => {
    expect(employeeView('#/hr-employees/emp1/documents/x/y').props).toMatchObject({ empId: 'emp1', tab: 'documents' })
  })

  it('encoded id is decoded for lookup and kept encoded in the tab link', () => {
    const view = employeeView('#/hr-employees/emp%2F1%20A/salary')
    expect(view.props).toMatchObject({ empId: 'emp/1 A', tab: 'salary' })
    const saved = (globalThis as { location?: unknown }).location
    const fake = { hash: '' }
    ;(globalThis as { location?: unknown }).location = fake
    try {
      view.props.onTab('documents')
      expect(fake.hash).toBe('#/hr-employees/emp%2F1%20A/documents')
    } finally { (globalThis as { location?: unknown }).location = saved }
  })

  it('hrParam leaves percent-encoding alone (decoding happens once, in Employees)', () => {
    expect(hrParam('hr-employees/a%2Fb/salary')).toBe('a%2Fb/salary')
  })

  it('empty id segment falls back to the directory, not a blank file', () => {
    const view = employeeView('#/hr-employees//salary')
    expect(view.props.empId).toBeUndefined()
  })

  it('query-ish suffix does not lose the employee id', () => {
    expect(employeeView('#/hr-employees/emp1/salary?from=mail').props.empId).toBe('emp1')
  })

  it('empty page string gives an empty param', () => {
    expect(hrParam('')).toBe('')
  })
})

describe('A. other HR pages read param as before', () => {
  const pages: Array<[string, unknown]> = [
    ['hr-attendance', Attendance], ['hr-attendance/month', Attendance], ['hr-attendance/leave', Attendance], ['hr-attendance/bulk', Attendance],
    ['hr-recruitment', Recruitment], ['hr-recruitment/requisitions', Recruitment], ['hr-recruitment/board', Recruitment],
  ]
  it.each(pages)('%s passes the same bare tab id as before', (page, component) => {
    const el = find(route('#/' + page), component)!
    expect(el.props.param).toBe(legacyParam(page))
  })

  it.each(['my-hr', 'my-hr/leave', 'my-hr/payslips'])('%s opens the same My HR tab as before', page => {
    const el = find(route('#/' + page), MyHr)!
    expect(el.props.tab).toBe(legacyParam(page) || 'attendance')
  })

  // Edges: before the change these pages got only the second segment.
  it.each([
    ['hr-attendance/month/', Attendance], ['hr-attendance/leave/extra', Attendance],
    ['hr-recruitment/requisitions/', Recruitment], ['hr-recruitment/requisitions?x=1', Recruitment],
  ] as Array<[string, unknown]>)('%s still gives the page its bare tab id', (page, component) => {
    const el = find(route('#/' + page), component)!
    expect(el.props.param).toBe(legacyParam(page))
  })

  it.each(['my-hr/leave/', 'my-hr/payslips/2026-11'])('%s still opens the My HR tab from the second segment', page => {
    const el = find(route('#/' + page), MyHr)!
    expect(el.props.tab).toBe(page.split('/')[1])
  })
})
