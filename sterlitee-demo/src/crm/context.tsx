import { createContext, useContext } from 'react'
import type { Role } from '../auth/roles'
import type { DealStageRules, LeadStatus, StatusGroup } from './leadStatuses'
import type { Template, WhatsAppConfig } from './templates'
import type { ScheduleInput } from './schedule'

type Row = Record<string, any>

export type CrmValue = {
  statuses: LeadStatus[]
  groups: StatusGroup[]
  dealStageRules: DealStageRules
  templates: Template[]
  whatsappConfig: WhatsAppConfig
  visits: Row[]
  user: { email: string; name: string }
  role: Role
  canWriteLeads: boolean
  canWriteDeals: boolean
  isAdmin: boolean
  roleOf: (email: string, name: string) => string
  notify: (message: string, action?: { label: string; run: () => void; ms?: number }, kind?: 'error' | 'success') => void
  patchLead: (id: string, changes: Row) => void
  changeLeadStatus: (lead: Row, statusId: string) => Promise<void>
  patchDeal: (id: string, changes: Row) => void
  changeDealStage: (deal: Row, stage: string) => Promise<void>
  schedule: (input: ScheduleInput) => void
  staffNames: string[]
}

export const CrmContext = createContext<CrmValue | null>(null)

export function useCrm(): CrmValue {
  const value = useContext(CrmContext)
  if (!value) throw new Error('CrmContext missing')
  return value
}
