import { DEMO_EXEC, DEMO_PARTNER } from '../data'

export type PageId = 'dashboard' | 'leads' | 'deals' | 'inventory' | 'visits' | 'partners' | 'payments' | 'tasks' | 'team' | 'settings' | 'admin-console' | 'my-day' | 'collections-overview' | 'partner-portal' | 'templates' | 'lead-statuses' | 'cp-empanelment' | 'lead-registrations'
export type Role = { id: string; label: string; person: string; email: string; description: string; home: PageId; view: PageId[]; create: PageId[]; ownOnly?: boolean; builtIn?: boolean }
type Rows = Record<string, any>[]

export const PASSWORD = 'Sterlitee@123'

export const PAGE_LABELS: Record<PageId, string> = {
  dashboard: 'Dashboard', leads: 'Leads', deals: 'Deals', inventory: 'Inventory', visits: 'Site Visits', partners: 'Channel Partners', payments: 'Collections', tasks: 'Tasks', team: 'Sales Team', settings: 'Settings',
  'admin-console': 'Admin Console', 'my-day': 'My Day', 'collections-overview': 'Collections Overview', 'partner-portal': 'Partner Portal', templates: 'Templates', 'lead-statuses': 'Statuses & Stages', 'cp-empanelment': 'CP Empanelment', 'lead-registrations': 'Lead Registrations',
}

export const MODULES: PageId[] = ['dashboard', 'leads', 'deals', 'inventory', 'visits', 'partners', 'payments', 'tasks', 'team', 'settings', 'templates', 'lead-statuses', 'cp-empanelment', 'lead-registrations']

const CHANNEL_PAGES: PageId[] = ['cp-empanelment', 'lead-registrations']
const ALL_DATA_PAGES: PageId[] = ['leads', 'deals', 'inventory', 'visits', 'partners', 'payments', 'tasks']

export const ROLES: Role[] = ([
  { id: 'admin', label: 'Admin', person: 'Sales Admin', email: 'admin@sterlitee.in', home: 'admin-console', description: 'Full access to every module including Settings and Sales Team. Can create records.', view: ['admin-console', 'dashboard', ...ALL_DATA_PAGES, 'team', 'settings', 'templates', 'lead-statuses', ...CHANNEL_PAGES], create: [...ALL_DATA_PAGES, 'templates', 'lead-statuses', ...CHANNEL_PAGES] },
  { id: 'manager', label: 'Sales Manager', person: 'Aditya Rane', email: 'aditya.rane@sterlitee.in', home: 'dashboard', description: 'Team dashboard, pipeline, inventory, partners and Sales Team. No Settings or Collections.', view: ['dashboard', 'leads', 'deals', 'inventory', 'visits', 'partners', 'tasks', 'team', 'templates', 'lead-statuses', ...CHANNEL_PAGES], create: ['leads', 'deals', 'inventory', 'visits', 'partners', 'tasks', 'templates', ...CHANNEL_PAGES] },
  { id: 'executive', label: 'Sales Executive', person: DEMO_EXEC, email: 'shruti.phadke@sterlitee.in', home: 'my-day', description: 'Own leads, deals, site visits and tasks only. Inventory is read-only. Can create leads and visits.', view: ['my-day', 'leads', 'deals', 'visits', 'tasks', 'inventory', 'templates'], create: ['leads', 'visits'] },
  { id: 'accounts', label: 'Accounts', person: 'Meghna Salvi', email: 'meghna.salvi@sterlitee.in', home: 'collections-overview', description: 'CRM Finance. Records and manages Collections; dashboard, with read-only access to Deals and Inventory.', view: ['collections-overview', 'dashboard', 'payments', 'deals', 'inventory'], create: ['payments'] },
  { id: 'partner', label: 'Channel Partner', person: DEMO_PARTNER.contact, email: 'rakesh.joshi@sterlitee.in', home: 'partner-portal', description: `${DEMO_PARTNER.firm}. Submit and track partner leads; view available inventory only.`, view: ['partner-portal', 'leads', 'inventory', 'templates', ...CHANNEL_PAGES], create: ['leads', 'lead-registrations'] },
] as Role[]).map(role => ({ ...role, builtIn: true, ownOnly: role.id === 'executive' }))

export const canView = (role: Role, page: PageId) => role.view.includes(page)
export const canCreate = (role: Role, page: PageId) => role.create.includes(page)
export const isPageId = (value: string): value is PageId => value in PAGE_LABELS

export function scopeRows(role: Role, page: PageId, rows: Rows): Rows {
  if (role.ownOnly && ['leads', 'deals', 'visits', 'tasks'].includes(page)) return rows.filter(row => row.exec === role.person)
  if (role.id === 'partner' && page === 'leads') return rows.filter(row => row.source === 'Channel Partner' && row.partner === DEMO_PARTNER.firm)
  if (role.id === 'partner' && CHANNEL_PAGES.includes(page)) return rows.filter(row => row.partnerId === DEMO_PARTNER.id || row.firm === DEMO_PARTNER.firm)
  if (role.id === 'partner' && page === 'inventory') return rows.filter(row => row.status === 'Available')
  return rows
}

export const seesAllRecords = (role: Role, page: PageId) => !(role.ownOnly && ['leads', 'deals', 'visits', 'tasks'].includes(page)) && !(role.id === 'partner' && page === 'leads')
