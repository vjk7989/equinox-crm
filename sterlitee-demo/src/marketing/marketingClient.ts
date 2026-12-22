import { callFn } from '../crm/receivablesClient'
import type { buildReport, Channel, SourceGroup } from '../../functions/src/marketing/mktLib'
import { inrExact } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'

type Base = ReturnType<typeof buildReport>
export type Campaign = { id: string; name: string; channelId: string; projectId: string; agencyId: string; startDate: string; endDate: string; note: string; version: number }
export type SpendRow = { id: string; month: string; channelId: string; projectId: string; agencyId: string; campaignId: string; billId?: string; paise: number; note: string; version: number; billCancelled: boolean }
export type Budget = { id: string; month: string; channelId: string; paise: number; version: number; spentPaise: number }
export type Bill = { id: string; number?: string; vendorBillNo?: string; billDate?: string; taxablePaise: number; projectId?: string }
export type Report = Omit<Base, 'agencies'> & {
  agencies: { agencyId: string; name: string; spendPaise: number }[]
  agencyOptions: { id: string; name: string }[]
  channelOptions: Channel[]
  sourceGroups: SourceGroup[]
  campaigns: Campaign[]
  spendRows: SpendRow[]
  budgets: Budget[]
  bills: Bill[]
  may: { setBudget: boolean; linkBill: boolean }
}

export const loadReport = (from: string, to: string, projectId: string) => callFn<Report>('mktReport', { from, to, projectId })
export const saveCampaign = (data: Record<string, unknown>) => callFn('mktCampaignSave', data)
export const archiveCampaign = ({ id, version }: Campaign) => callFn('mktCampaignArchive', { id, version })
export const saveSpend = (data: Record<string, unknown>) => callFn('mktSpendSave', data)
export const archiveSpend = ({ id, version }: SpendRow) => callFn('mktSpendArchive', { id, version })
export const setBudget = (data: Record<string, unknown>) => callFn('mktBudgetSet', data)
export const requestReallocation = (data: Record<string, unknown>) => callFn('mktReallocationRequest', data)

export const thisMonth = (): string => istDate().slice(0, 7)
// A null figure is a zero divisor: shown as a dash.
export const money = (paise: number | null): string => (paise === null || !Number.isFinite(paise) ? '–' : inrExact(paise / 100))
export const percentChange = (value: number | null): string => (value === null ? '–' : `${value > 0 ? '+' : ''}${Math.round(value * 100)}%`)

// The utm names the website lead intake reads (parseOrigin in functions/src/websiteLib.ts).
export const UTM_FIELDS = [
  { key: 'utm_source', label: 'Source (utm_source)', hint: 'Becomes the lead’s original source' },
  { key: 'utm_medium', label: 'Medium (utm_medium)', hint: 'For example cpc, email, print' },
  { key: 'utm_campaign', label: 'Campaign (utm_campaign)', hint: '' },
  { key: 'utm_content', label: 'Ad name (utm_content)', hint: '' },
  { key: 'utm_term', label: 'Search term (utm_term)', hint: '' },
] as const
export type UtmValues = Partial<Record<(typeof UTM_FIELDS)[number]['key'], string>>
export const DEFAULT_LANDING_PAGE = 'https://sterliteeregalpark.in/'

// Null until there is a web address and a source. Other parameters already on the address are kept.
export function buildUtmUrl(page: string, values: UtmValues): string | null {
  let url: URL
  try { url = new URL(page.trim()) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || !values.utm_source?.trim()) return null
  for (const { key } of UTM_FIELDS) {
    const value = values[key]?.trim()
    if (value) url.searchParams.set(key, value)
    else url.searchParams.delete(key)
  }
  return url.toString()
}
