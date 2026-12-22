import { PAGE_LABELS, type PageId } from '../auth/roles'
import { TopBar } from '../ui'
import type { HrEnv } from './env'
import { Empty } from './hrUi'
import { lazyPage } from '../lazyPage'
import { isMyHrTab } from './myHrTabs'
import '../styles/hr.css'

export { HR_ROUTES, hrParam, isHrPage } from './routes'

export const HR_PAGES = {
  Attendance: lazyPage(() => import('./pages/Attendance').then(m => m.Attendance)),
  Employees: lazyPage(() => import('./pages/Employees').then(m => m.Employees)),
  HrSettingsPage: lazyPage(() => import('./pages/HrSettings').then(m => m.HrSettingsPage)),
  MyHr: lazyPage(() => import('./pages/MyHr').then(m => m.MyHr)),
  Exits: lazyPage(() => import('./pages/Exits').then(m => m.Exits)),
  Payroll: lazyPage(() => import('./pages/Payroll').then(m => m.Payroll)),
  Performance: lazyPage(() => import('./pages/Performance').then(m => m.Performance)),
  Recruitment: lazyPage(() => import('./pages/Recruitment').then(m => m.Recruitment)),
}
const { Attendance, Employees, HrSettingsPage, MyHr, Exits, Payroll, Performance, Recruitment } = HR_PAGES

// page is the first hash segment, param the rest (an employee id, or a My HR tab).
export function HrRouter({ page, param: rest, env }: { page: PageId; param: string; env: HrEnv }) {
  // Only Employees reads past the first segment (id/tab); the other pages compare it exactly.
  const param = page === 'hr-employees' ? rest : rest.split('/')[0]
  const body = (() => {
    switch (page) {
      case 'my-hr': {
        const tab = isMyHrTab(param) ? param : 'attendance'
        return <MyHr env={env} tab={tab} onTab={next => { location.hash = `#/my-hr/${next}` }} />
      }
      case 'hr-employees':
        return <Employees env={env} param={param} />
      case 'hr-settings':
        return <HrSettingsPage env={env} />
      case 'hr-attendance':
        return <Attendance env={env} param={param} />
      case 'hr-recruitment':
        return <Recruitment env={env} param={param} />
      case 'hr-payroll':
        return <Payroll settings={env.settings} notify={env.notify} />
      case 'hr-performance':
        return <Performance role={env.role} user={env.user} settings={env.settings} crm={{ visits: env.store.visits ?? [], deals: env.store.deals ?? [], payments: env.store.payments ?? [] }} notify={env.notify} />
      case 'hr-exits':
        return <Exits settings={env.settings} notify={env.notify} />
      default:
        return <div className="hr-page"><Empty>This page is not available yet.</Empty></div>
    }
  })()
  return <><TopBar title={PAGE_LABELS[page]} /><div className="pad hr-scroll">{body}</div></>
}
