import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import type { GreCategoryId, GreCategorySetting, GreHost, GreListedField, GreSettings } from '../../functions/src/crm/greLib'

// What greConfig returns: the admin's GRE settings with the option lists already resolved (functions/src/greDesk.ts).
export type GreConfig = {
  categories: Partial<Record<GreCategoryId, GreCategorySetting>> // enabled categories only
  fields: GreSettings['fields']
  options: Record<GreListedField, string[]>
  hosts: GreHost[]
  permissions: GreSettings['permissions']
  texts: GreSettings['texts']
  waOptIn: GreSettings['waOptIn']
  idleSeconds?: number
  security?: { idleMinutes: number; maxHours: number; deskTimeout: boolean }
  maskPhones?: boolean
  phoneLength: number
}

export type GreLookupReply = {
  returning: { count: number; lastDate: string; attendedBy: string; category: string } | null
  registration: { cpName: string; cpCompany: string; date: string } | null
}

export type GrePhotoPayload = { data?: string; declined: boolean }
export type GreSubmitPayload = {
  clientRef: string
  category: GreCategoryId
  fields: Record<string, string | boolean>
  photo: GrePhotoPayload
}
export type GreSubmitResult = { entryId: string; slNo: number | string; categoryLabel: string; hostName: string; refreshment: string; leadOutcome: string }

export type GreTodayRow = { entryId: string; slNo: number | string; time: string; date: string; category: string; name: string; hostName: string }
export type GreLeadRow = { name: string; phone: string; status: string; exec: string; created: string }
export type GreVisitRow = { when: string; lead: string; exec: string; status: string }

const call = <TIn, TOut>(name: string) => async (data: TIn): Promise<TOut> => (await httpsCallable<TIn, TOut>(functions, name)(data)).data

export const greConfig = (): Promise<GreConfig> => call<Record<string, never>, GreConfig>('greConfig')({})
export const greLookup = call<{ mobile: string; category: GreCategoryId }, GreLookupReply>('greLookup')
export const greToday = call<{ scope: 'today' | 'mine' }, GreTodayRow[]>('greToday')
export const greRecordsLeads = (): Promise<GreLeadRow[]> => call<{ kind: 'leads' }, GreLeadRow[]>('greRecords')({ kind: 'leads' })
export const greRecordsVisits = (): Promise<GreVisitRow[]> => call<{ kind: 'visits' }, GreVisitRow[]>('greRecords')({ kind: 'visits' })
export const greSubmit = call<GreSubmitPayload, GreSubmitResult>('greSubmit')
