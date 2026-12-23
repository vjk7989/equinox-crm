export type PageId = 'dashboard' | 'command' | 'leads' | 'deals' | 'inventory' | 'visits' | 'payments' | 'tasks' | 'call-logs' | 'team' | 'settings' | 'admin-console' | 'my-day' | 'collections-overview' | 'approvals' | 'rates' | 'crm-settings' | 'templates' | 'lead-statuses' | 'my-hr' | 'hr-employees' | 'hr-recruitment' | 'hr-attendance' | 'hr-payroll' | 'hr-performance' | 'hr-exits' | 'hr-settings' | 'gre-desk' | 'meta' | 'whatsapp' | 'marketing' | 'bookings' | 'receivables' | 'service' | 'payables' | 'commissions' | 'bank-cash' | 'profitability' | 'tax-registers' | 'partners' | 'privacy' | 'legal' | 'purchase' | 'construction'
export type Role = { id: string; label: string; person: string; email: string; description: string; home: PageId; view: PageId[]; create: PageId[]; ownOnly?: boolean; builtIn?: boolean }
type Rows = Record<string, any>[]

export const PAGE_LABELS: Record<PageId, string> = {
  dashboard: 'Dashboard', command: 'Command centre', leads: 'Leads', deals: 'Deals', inventory: 'Inventory', visits: 'Site Visits', payments: 'Collections', tasks: 'Tasks', 'call-logs': 'Call logs', team: 'Sales Team', settings: 'Settings',
  'admin-console': 'Admin Console', 'my-day': 'My Day', 'collections-overview': 'Collections Overview', rates: 'Rates', approvals: 'Approvals', 'crm-settings': 'CRM Settings', templates: 'Templates', 'lead-statuses': 'Statuses & Stages',
  meta: 'Meta Ads', whatsapp: 'WhatsApp', 'my-hr': 'My HR', 'hr-employees': 'Employees', 'hr-recruitment': 'Recruitment', 'hr-attendance': 'Attendance & Leave', 'hr-payroll': 'Payroll', 'hr-performance': 'Performance', 'hr-exits': 'Exits', 'hr-settings': 'HR Settings', 'gre-desk': 'GRE Desk', bookings: 'Bookings', receivables: 'Receivables', service: 'Service requests',
  payables: 'Bills and vendors', commissions: 'Commissions', partners: 'Partners', marketing: 'Marketing', 'bank-cash': 'Bank and cash', profitability: 'Profitability', 'tax-registers': 'Tax registers', privacy: 'Privacy', legal: 'Legal', purchase: 'Purchase', construction: 'Construction',
}

// my-hr is self-service for every signed-in user, so it is not a grantable module.
export const HR_PAGES: PageId[] = ['hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-performance', 'hr-exits', 'hr-settings']
// Finance pages are not part of any role's fixed view list: permissions.financeRoles decides who gets them (see withPermissions).
export const FINANCE_PAGES: PageId[] = ['payables', 'commissions', 'partners', 'bank-cash', 'profitability', 'tax-registers']
export const MODULES: PageId[] = ['dashboard', 'command', 'leads', 'deals', 'inventory', 'visits', 'payments', 'tasks', 'team', 'settings', 'templates', 'lead-statuses', 'bookings', 'receivables', 'service', ...HR_PAGES]

const OWN_PAGES: PageId[] = ['leads', 'deals', 'visits', 'tasks']
const ALL_DATA_PAGES: PageId[] = ['leads', 'deals', 'inventory', 'visits', 'payments', 'tasks']

export const ROLES: Role[] = ([
  { id: 'admin', label: 'Admin', person: '', email: '', home: 'dashboard', description: 'Full access to every module including Settings and Sales Team. Can create records.', view: ['command', 'admin-console', 'dashboard', ...ALL_DATA_PAGES, 'call-logs', 'approvals', 'team', 'settings', 'templates', 'lead-statuses', 'rates', 'crm-settings', 'meta', 'whatsapp', 'bookings', 'receivables', 'service', 'gre-desk', 'privacy', 'legal', 'purchase', 'construction', ...HR_PAGES], create: ['dashboard', ...ALL_DATA_PAGES, 'team', 'settings', 'templates', 'lead-statuses', 'rates', 'crm-settings', ...HR_PAGES] },
  { id: 'manager', label: 'Sales Manager', person: '', email: '', home: 'dashboard', description: 'Team dashboard, pipeline, inventory and Sales Team. No Settings or Collections.', view: ['command', 'dashboard', 'leads', 'deals', 'inventory', 'visits', 'tasks', 'call-logs', 'approvals', 'team', 'templates', 'lead-statuses', 'bookings', 'receivables', 'service'], create: ['leads', 'deals', 'inventory', 'visits', 'tasks', 'templates'] },
  { id: 'executive', label: 'Sales Executive', person: '', email: '', home: 'my-day', description: 'Own leads, deals, site visits and tasks only. Inventory is read-only. Can create leads, visits and tasks.', view: ['command', 'my-day', 'leads', 'deals', 'visits', 'tasks', 'call-logs', 'inventory', 'templates', 'bookings', 'service'], create: ['leads', 'visits', 'tasks'] },
  { id: 'accounts', label: 'Accounts', person: '', email: '', home: 'collections-overview', description: 'CRM Finance. Records and manages Collections; dashboard, with read-only access to Deals and Inventory.', view: ['command', 'collections-overview', 'dashboard', 'payments', 'deals', 'inventory', 'bookings', 'receivables', 'service'], create: ['payments'] },
  { id: 'hr', label: 'HR', person: '', email: '', home: 'hr-attendance', description: 'People operations: employees, recruitment, attendance, payroll, performance and exits. No sales, rates or pricing.', view: [...HR_PAGES], create: [...HR_PAGES] },
  { id: 'gre-desk', label: 'GRE Desk', person: '', email: '', home: 'gre-desk', description: 'Front-desk tablet: visitor check-ins only. Username and password sign-in.', view: ['gre-desk'], create: ['gre-desk'] },
] as Role[]).map(role => ({ ...role, builtIn: true, ownOnly: role.id === 'executive' }))

export const canView = (role: Role, page: PageId) => page === 'my-hr' || role.view.includes(page)
export const canCreate = (role: Role, page: PageId) => role.create.includes(page)
export const isPageId = (value: string): value is PageId => Object.prototype.hasOwnProperty.call(PAGE_LABELS, value)

export function scopeRows(role: Role, page: PageId, rows: Rows): Rows {
  // A blank person would match unassigned rows ('' === ''), so own-records roles see nothing instead.
  if (role.ownOnly && OWN_PAGES.includes(page)) return role.person.trim() === '' ? [] : rows.filter(row => row.exec === role.person)
  return rows
}

export const seesAllRecords = (role: Role, page: PageId) => !(role.ownOnly && OWN_PAGES.includes(page))

// Which roles may do what beyond admin (who always can). Defaults reproduce the fixed rules this replaced.
// Pages whose roles are kept in that page's own settings. The server copies each list into permissions
// (functions/src/pageRoles.ts) so the menu can show the page; it grants nothing else. A module adds one line.
export const ROLE_LIST_PAGES = { privacyRoles: 'privacy', legalRoles: 'legal', purchaseRoles: 'purchase', constructionRoles: 'construction' } as const
type RoleList = keyof typeof ROLE_LIST_PAGES
const ROLE_LISTS = Object.keys(ROLE_LIST_PAGES) as RoleList[]
export const pageRolesOf = (permissions: RolePermissions) => Object.fromEntries(ROLE_LISTS.map(key => [key, permissions[key]])) as Record<RoleList, string[]>

export type RolePermissions = Record<RoleList, string[]> & { pricingRoles: string[]; unitStatusRoles: string[]; bookingRoles: string[]; releaseRoles: string[]; ownOnlyRoles: string[]; crmReadRoles: string[]; marketingRoles: string[]; financeRoles: string[]; landing: Record<string, PageId> }
export const DEFAULT_PERMISSIONS: RolePermissions = { privacyRoles: [], legalRoles: [], purchaseRoles: [], constructionRoles: [], pricingRoles: [], unitStatusRoles: ['manager', 'executive'], bookingRoles: ['manager'], releaseRoles: [], ownOnlyRoles: ['executive'], crmReadRoles: ['admin', 'manager', 'executive', 'accounts'], marketingRoles: [], financeRoles: ['admin', 'accounts'], landing: Object.fromEntries(ROLES.map(role => [role.id, role.home])) }

const idList = (value: unknown, fallback: string[]): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()))].slice(0, 100) : fallback

export function sanitizePermissions(raw: unknown): RolePermissions {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  return {
    pricingRoles: idList(rec.pricingRoles, DEFAULT_PERMISSIONS.pricingRoles),
    unitStatusRoles: idList(rec.unitStatusRoles, DEFAULT_PERMISSIONS.unitStatusRoles),
    bookingRoles: idList(rec.bookingRoles, DEFAULT_PERMISSIONS.bookingRoles),
    releaseRoles: idList(rec.releaseRoles, DEFAULT_PERMISSIONS.releaseRoles),
    // Admin is never limited to own records, and only built-in roles take this setting; custom roles keep their own flag.
    ownOnlyRoles: idList(rec.ownOnlyRoles, DEFAULT_PERMISSIONS.ownOnlyRoles).filter(id => id !== 'admin'),
    // Admin always reads CRM data, so it stays in the list whatever was stored.
    crmReadRoles: [...new Set(['admin', ...idList(rec.crmReadRoles, DEFAULT_PERMISSIONS.crmReadRoles)])],
    // Admin is always allowed by the rules and checks, so it is not stored; custom role ids are unknown here, so only blank or non-string ids are dropped.
    marketingRoles: idList(rec.marketingRoles, DEFAULT_PERMISSIONS.marketingRoles).filter(id => id !== 'admin'),
    // Written by the server when a page's own settings are saved. Admin has those pages anyway.
    ...Object.fromEntries(ROLE_LISTS.map(key => [key, idList(rec[key], DEFAULT_PERMISSIONS[key]).filter(id => id !== 'admin')])) as Record<RoleList, string[]>,
    // Admin always keeps finance access.
    financeRoles: [...new Set(['admin', ...idList(rec.financeRoles, DEFAULT_PERMISSIONS.financeRoles)])],
    // Only built-in roles and known page ids are kept; whether the role may view the page is checked in withPermissions.
    landing: { ...DEFAULT_PERMISSIONS.landing, ...Object.fromEntries(Object.entries(typeof rec.landing === 'object' && rec.landing !== null && !Array.isArray(rec.landing) ? rec.landing : {}).filter(([id, page]) => ROLES.some(role => role.id === id) && typeof page === 'string' && isPageId(page))) as Record<string, PageId> },
  }
}

const allowed = (role: Role, roles: string[]) => role.id === 'admin' || roles.includes(role.id)

// Releasing a booked or sold unit would orphan its deal, so it is its own permission.
export const permissionChecks = (permissions: RolePermissions) => ({
  canEditPricing: (role: Role) => allowed(role, permissions.pricingRoles),
  canChangeUnitStatus: (role: Role) => allowed(role, permissions.unitStatusRoles),
  canBookUnit: (role: Role) => allowed(role, permissions.bookingRoles),
  canReleaseUnit: (role: Role) => allowed(role, permissions.releaseRoles),
})
export const { canEditPricing, canChangeUnitStatus, canBookUnit, canReleaseUnit } = permissionChecks(DEFAULT_PERMISSIONS)
export const canOpenMarketing = (role: Role, permissions: RolePermissions) => role.id === 'admin' || (Array.isArray(permissions?.marketingRoles) && permissions.marketingRoles.includes(role.id))

// The same rule as the server and the security rules: admin always, otherwise the role must be in financeRoles. The kiosk role never.
export const canOpenFinance = (role: Pick<Role, 'id'>, permissions: Pick<RolePermissions, 'financeRoles'>) =>
  role.id === 'admin' || (role.id !== 'gre-desk' && Array.isArray(permissions?.financeRoles) && permissions.financeRoles.includes(role.id))

// Applies the configurable own-records rule to built-in roles, and gives the finance pages to the roles in financeRoles (custom roles too).
// A landing page never grants access: it is used only when the role can already view it.
export const withPermissions = (role: Role, permissions: RolePermissions): Role => {
  const granted: PageId[] = [...(canOpenFinance(role, permissions) ? FINANCE_PAGES : []), ...ROLE_LISTS.filter(key => role.id !== 'gre-desk' && permissions[key]?.includes(role.id)).map(key => ROLE_LIST_PAGES[key])]
  const base = granted.length ? { ...role, view: [...role.view, ...granted.filter(page => !role.view.includes(page))] } : role
  if (!base.builtIn) return base
  const landing = permissions.landing[base.id]
  return { ...base, home: landing && canView(base, landing) ? landing : base.home, ownOnly: base.id !== 'admin' && permissions.ownOnlyRoles.includes(base.id) }
}
