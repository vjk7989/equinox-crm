import { PAGE_LABELS, type PageId } from '../auth/roles'
import { TopBar } from '../ui'
import type { HrEnv } from './env'
import { Empty } from './hrUi'
import { Attendance } from './pages/Attendance'
import { Employees } from './pages/Employees'
import { HrSettingsPage } from './pages/HrSettings'
import { MyHr, isMyHrTab } from './pages/MyHr'
import { Exits } from './pages/Exits'
import { Payroll } from './pages/Payroll'
import { Performance } from './pages/Performance'
import { Recruitment } from './pages/Recruitment'
import '../styles/hr.css'

export const HR_ROUTES: PageId[] = ['my-hr', 'hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-performance', 'hr-exits', 'hr-settings']
export const isHrPage = (page: string): page is PageId => (HR_ROUTES as string[]).includes(page)
// Everything after the page segment (an employee id plus its tab, e.g. "emp1/salary").
export const hrParam = (page: string) => page.split('/').slice(1).join('/')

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
