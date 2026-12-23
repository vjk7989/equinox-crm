import { RECORD_IDS, type RecordId } from './records'

// Lead pages load these together: status changes, booking and the archived-task filter read across them.
const LEAD_PAGES: RecordId[] = ['leads', 'deals', 'visits', 'tasks', 'inventory']

// Keyed by page, and by tab for Settings. A page that is not listed loads everything.
const NEEDS: Record<string, RecordId[]> = {
  'my-day': LEAD_PAGES, leads: LEAD_PAGES, deals: LEAD_PAGES, visits: LEAD_PAGES, tasks: LEAD_PAGES, command: LEAD_PAGES,
  inventory: LEAD_PAGES, team: LEAD_PAGES, whatsapp: LEAD_PAGES,
  payments: [...LEAD_PAGES, 'payments'], partners: ['leads'], marketing: [],
  'collections-overview': ['payments'],
  'hr-performance': ['visits', 'deals', 'payments'],
  'settings/users': LEAD_PAGES, 'settings/statuses': LEAD_PAGES,
  'settings/templates': [], 'settings/rates': [], 'settings/crm': [], 'settings/appearance': [], 'settings/activity': [],
  approvals: [], privacy: [], legal: [], purchase: [], construction: [], 'call-logs': [], meta: [], 'gre-desk': [],
  'my-hr': [], 'hr-employees': [], 'hr-recruitment': [], 'hr-attendance': [], 'hr-payroll': [], 'hr-exits': [], 'hr-settings': [],
  bookings: [], receivables: [], service: [], payables: [], commissions: [], 'bank-cash': [], profitability: [], 'tax-registers': [],
}

export const pageNeeds = (page: string): readonly RecordId[] => (Object.prototype.hasOwnProperty.call(NEEDS, page) ? NEEDS[page] : RECORD_IDS)
