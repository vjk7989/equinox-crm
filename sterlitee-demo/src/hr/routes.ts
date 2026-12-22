import type { PageId } from '../auth/roles'

export const HR_ROUTES: PageId[] = ['my-hr', 'hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-performance', 'hr-exits', 'hr-settings']
export const isHrPage = (page: string): page is PageId => (HR_ROUTES as string[]).includes(page)
// Everything after the page segment (an employee id plus its tab, e.g. "emp1/salary").
export const hrParam = (page: string) => page.split('/').slice(1).join('/')
