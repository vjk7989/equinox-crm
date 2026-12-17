export type PageId = 'dashboard' | 'leads' | 'deals' | 'inventory' | 'visits' | 'payments' | 'tasks' | 'team' | 'settings' | 'admin-console' | 'my-day' | 'collections-overview' | 'rates' | 'templates' | 'lead-statuses' | 'my-hr' | 'hr-employees' | 'hr-recruitment' | 'hr-attendance' | 'hr-payroll' | 'hr-performance' | 'hr-exits' | 'hr-settings'
export type Role = { id: string; label: string; person: string; email: string; description: string; home: PageId; view: PageId[]; create: PageId[]; ownOnly?: boolean; builtIn?: boolean }
type Rows = Record<string, any>[]

export const PAGE_LABELS: Record<PageId, string> = {
  dashboard: 'Dashboard', leads: 'Leads', deals: 'Deals', inventory: 'Inventory', visits: 'Site Visits', payments: 'Collections', tasks: 'Tasks', team: 'Sales Team', settings: 'Settings',
  'admin-console': 'Admin Console', 'my-day': 'My Day', 'collections-overview': 'Collections Overview', rates: 'Rates', templates: 'Templates', 'lead-statuses': 'Statuses & Stages',
  'my-hr': 'My HR', 'hr-employees': 'Employees', 'hr-recruitment': 'Recruitment', 'hr-attendance': 'Attendance & Leave', 'hr-payroll': 'Payroll', 'hr-performance': 'Performance', 'hr-exits': 'Exits', 'hr-settings': 'HR Settings',
}

// my-hr is self-service for every signed-in user, so it is not a grantable module.
export const HR_PAGES: PageId[] = ['hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-performance', 'hr-exits', 'hr-settings']
export const MODULES: PageId[] = ['dashboard', 'leads', 'deals', 'inventory', 'visits', 'payments', 'tasks', 'team', 'settings', 'templates', 'lead-statuses', ...HR_PAGES]

const OWN_PAGES: PageId[] = ['leads', 'deals', 'visits', 'tasks']
const ALL_DATA_PAGES: PageId[] = ['leads', 'deals', 'inventory', 'visits', 'payments', 'tasks']

export const ROLES: Role[] = ([
  { id: 'admin', label: 'Admin', person: '', email: '', home: 'admin-console', description: 'Full access to every module including Settings and Sales Team. Can create records.', view: ['admin-console', 'dashboard', ...ALL_DATA_PAGES, 'team', 'settings', 'templates', 'lead-statuses', 'rates', ...HR_PAGES], create: [...ALL_DATA_PAGES, 'templates', 'lead-statuses', 'rates', ...HR_PAGES] },
  { id: 'manager', label: 'Sales Manager', person: '', email: '', home: 'dashboard', description: 'Team dashboard, pipeline, inventory and Sales Team. No Settings or Collections.', view: ['dashboard', 'leads', 'deals', 'inventory', 'visits', 'tasks', 'team', 'templates', 'lead-statuses'], create: ['leads', 'deals', 'inventory', 'visits', 'tasks', 'templates'] },
  { id: 'executive', label: 'Sales Executive', person: '', email: '', home: 'my-day', description: 'Own leads, deals, site visits and tasks only. Inventory is read-only. Can create leads, visits and tasks.', view: ['my-day', 'leads', 'deals', 'visits', 'tasks', 'inventory', 'templates'], create: ['leads', 'visits', 'tasks'] },
  { id: 'accounts', label: 'Accounts', person: '', email: '', home: 'collections-overview', description: 'CRM Finance. Records and manages Collections; dashboard, with read-only access to Deals and Inventory.', view: ['collections-overview', 'dashboard', 'payments', 'deals', 'inventory'], create: ['payments'] },
  { id: 'hr', label: 'HR', person: '', email: '', home: 'hr-employees', description: 'People operations: employees, recruitment, attendance, payroll, performance and exits. No sales, rates or pricing.', view: [...HR_PAGES], create: [...HR_PAGES] },
] as Role[]).map(role => ({ ...role, builtIn: true, ownOnly: role.id === 'executive' }))

export const canView = (role: Role, page: PageId) => page === 'my-hr' || role.view.includes(page)
export const canCreate = (role: Role, page: PageId) => role.create.includes(page)
export const isPageId = (value: string): value is PageId => value in PAGE_LABELS

export function scopeRows(role: Role, page: PageId, rows: Rows): Rows {
  // A blank person would match unassigned rows ('' === ''), so own-records roles see nothing instead.
  if (role.ownOnly && OWN_PAGES.includes(page)) return role.person.trim() === '' ? [] : rows.filter(row => row.exec === role.person)
  return rows
}

export const seesAllRecords = (role: Role, page: PageId) => !(role.ownOnly && OWN_PAGES.includes(page))

// Prices and rates are admin-only; unit status is the sales team's; booking creates a deal, so only admin and manager.
export const canEditPricing = (role: Role) => role.id === 'admin'
export const canChangeUnitStatus = (role: Role) => ['admin', 'manager', 'executive'].includes(role.id)
export const canBookUnit = (role: Role) => ['admin', 'manager'].includes(role.id)
