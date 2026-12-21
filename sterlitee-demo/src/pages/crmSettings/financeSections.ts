import type { CrmSection } from '../CrmSettings'
import { CommissionSection } from './CommissionSection'
import { FinanceListsSection } from './FinanceListsSection'
import { FinanceSettingsSection } from './FinanceSettingsSection'

// The settings page is admin-only, so these sections are only reachable by admins.
export const financeSections: CrmSection[] = [
  { id: 'finance', title: 'Finance', component: FinanceSettingsSection },
  { id: 'finance-lists', title: 'Finance lists', component: FinanceListsSection },
  { id: 'commission', title: 'Commission', component: CommissionSection },
]
