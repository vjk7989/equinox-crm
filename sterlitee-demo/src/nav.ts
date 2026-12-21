import { canView, FINANCE_PAGES, type PageId, type Role } from './auth/roles'

const TAB_PRIORITY: PageId[] = ['leads', 'visits', 'tasks', 'deals', 'payments', 'inventory', 'approvals', 'dashboard', 'my-hr', 'hr-attendance', 'hr-payroll', 'bookings', 'receivables', 'service']

// The role's home plus its first three viewable priority pages; the tab bar adds "More" itself.
export const tabsFor = (role: Role): PageId[] => [role.home, ...TAB_PRIORITY.filter(id => id !== role.home && canView(role, id)).slice(0, 3)]

// The Finance group of the side menu: the finance pages this role may open (withPermissions has added them when the role is in financeRoles).
export const financePagesFor = (role: Role): PageId[] => FINANCE_PAGES.filter(page => canView(role, page))

// One Settings entry; each tab is gated by the page permission it always had.
export const SETTINGS_TABS: { id: string; label: string; page: PageId }[] = [
  { id: 'users', label: 'Users & roles', page: 'admin-console' },
  { id: 'statuses', label: 'Lead statuses', page: 'lead-statuses' },
  { id: 'templates', label: 'Templates', page: 'templates' },
  { id: 'rates', label: 'Rates', page: 'rates' },
  { id: 'crm', label: 'CRM Settings', page: 'crm-settings' },
  { id: 'appearance', label: 'Appearance', page: 'settings' },
  { id: 'activity', label: 'Activity log', page: 'admin-console' },
  { id: 'data', label: 'Data', page: 'crm-settings' },
]
export const settingsTabsFor = (role: Role) => SETTINGS_TABS.filter(tab => canView(role, tab.page))

// Old page ids keep working: the hash opens the matching Settings tab.
export const LEGACY_SETTINGS_TAB: Partial<Record<string, string>> = { 'admin-console': 'users', 'lead-statuses': 'statuses', templates: 'templates', rates: 'rates', 'crm-settings': 'crm' }
export const resolveLegacyPage = (hash: string) => {
  const [base, ...rest] = hash.split('/')
  const tab = LEGACY_SETTINGS_TAB[base]
  return tab ? ['settings', tab, ...rest].join('/') : hash
}
