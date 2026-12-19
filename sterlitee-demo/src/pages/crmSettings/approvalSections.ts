import type { CrmSection } from '../CrmSettings'
import { ApprovalsSection } from './ApprovalsSection'

// The settings page is admin-only, so this section is only reachable by admins.
export const approvalSections: CrmSection[] = [{ id: 'approvals', title: 'Approvals', component: ApprovalsSection }]
