import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

export type TreeRange = 'today' | '7d' | '30d'
export type Level = 'campaign' | 'adset' | 'ad'
export type MetaNode = {
  id: string
  name: string
  status: string
  effectiveStatus: string
  dailyBudget: number | null
  lifetimeBudget: number | null
  spend: number
  leads: number
  cpl: number | null
  adsets?: MetaNode[]
  ads?: MetaNode[]
}
export type MetaTree = { range: TreeRange; from: string; to: string; campaigns: MetaNode[] }
export type AccountHealth = {
  accountStatus: number
  active: boolean
  currency: string
  timezone: string
  hasFunding: boolean
  spendCap: number | null
  amountSpent: number
  tosAccepted: boolean | null
  disableReason: number
}
// Spend cap previews send plain text; status and budget previews send an object.
export type Money = { dailyDelta: number; currency: string; text: string } | string
export type Preview = { needsConfirm: true; money: Money; verdict?: string }
export type ChangeResult = { result: string; changeId?: string; approvalId?: string; message?: string }
export type BudgetField = 'daily_budget' | 'lifetime_budget'

export const RANGES: { id: TreeRange; label: string }[] = [{ id: 'today', label: 'Today' }, { id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }]
export const ADS_MANAGER_URL = 'https://adsmanager.facebook.com/'
export const LEAD_TERMS_URL = 'https://www.facebook.com/ads/leadgen/tos'
export const APPROVALS_HASH = '#/approvals'

const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'metaCampaigns')(data).then(result => result.data)

export const loadHealth = () => call<AccountHealth>({ action: 'health' })
export const loadTree = (range: TreeRange) => call<MetaTree>({ action: 'tree', range })

export type StatusChange = { level: Level; id: string; status: 'ACTIVE' | 'PAUSED'; expectedBefore: string }
export type BudgetChange = { level: Exclude<Level, 'ad'>; id: string; field: BudgetField; amount: number; expectedBefore: number }
// A stray confirm key in the change object must never turn a preview into a real call.
const withConfirm = (data: Record<string, unknown>, confirm: boolean) => {
  const { confirm: _ignored, ...rest } = data
  return confirm ? { ...rest, confirm: true } : rest
}
export const changeStatus = <TResult = Preview | ChangeResult>(change: StatusChange, confirm: boolean) => call<TResult>(withConfirm({ action: 'setStatus', ...change }, confirm))
export const changeBudget = <TResult = Preview | ChangeResult>(change: BudgetChange, confirm: boolean) => call<TResult>(withConfirm({ action: 'setBudget', ...change }, confirm))
export const changeSpendCap = <TResult = Preview | { applied: boolean; spendCap: number | null; verified: string }>(amount: number, confirm: boolean) =>
  call<TResult>(withConfirm({ action: 'setSpendCap', amount }, confirm))

export const isPreview = (data: unknown): data is Preview => typeof data === 'object' && data !== null && (data as { needsConfirm?: unknown }).needsConfirm === true

export const rupees = (value: number | null | undefined): string => (typeof value === 'number' && Number.isFinite(value) ? `₹${Math.round(value).toLocaleString('en-IN')}` : '–')

export const moneyText = (money: Money | undefined): string => (typeof money === 'string' ? money : money?.text ?? '')

// Daily budget as "₹1,000/day", lifetime marked as such, nothing set as a dash.
export function budgetText(node: Pick<MetaNode, 'dailyBudget' | 'lifetimeBudget'>): string {
  if (typeof node.dailyBudget === 'number') return `${rupees(node.dailyBudget)}/day`
  if (typeof node.lifetimeBudget === 'number') return `${rupees(node.lifetimeBudget)} lifetime`
  return '–'
}

// Which budget field a row can edit: only a row that has one.
export function budgetField(node: Pick<MetaNode, 'dailyBudget' | 'lifetimeBudget'>): { field: BudgetField; current: number } | null {
  if (typeof node.dailyBudget === 'number') return { field: 'daily_budget', current: node.dailyBudget }
  if (typeof node.lifetimeBudget === 'number') return { field: 'lifetime_budget', current: node.lifetimeBudget }
  return null
}

export type FlatRow = { node: MetaNode; level: Level; depth: number; expandable: boolean; open: boolean }

// Walks campaign -> ad set -> ad; children show only under an expanded parent.
export function flattenTree(campaigns: MetaNode[], expanded: ReadonlySet<string>): FlatRow[] {
  const rows: FlatRow[] = []
  for (const campaign of campaigns) {
    const adsets = campaign.adsets ?? []
    rows.push({ node: campaign, level: 'campaign', depth: 0, expandable: adsets.length > 0, open: expanded.has(campaign.id) })
    if (!expanded.has(campaign.id)) continue
    for (const adset of adsets) {
      const ads = adset.ads ?? []
      rows.push({ node: adset, level: 'adset', depth: 1, expandable: ads.length > 0, open: expanded.has(adset.id) })
      if (!expanded.has(adset.id)) continue
      for (const ad of ads) rows.push({ node: ad, level: 'ad', depth: 2, expandable: false, open: false })
    }
  }
  return rows
}

export type VerdictKind = 'now' | 'approval' | 'admin-only'

export function verdictKind(verdict: unknown): VerdictKind {
  // Fail closed: only an explicit ok (or no verdict, as a spend cap preview has none) applies now.
  if (verdict === 'ok' || verdict === undefined) return 'now'
  return verdict === 'approval' ? 'approval' : 'admin-only'
}

export function verdictText(kind: VerdictKind): string {
  if (kind === 'approval') return 'Goes to admin for approval'
  if (kind === 'admin-only') return 'Only an admin can do this'
  return 'Applies now'
}

export type HealthIssue = { text: string; linkText: string; href: string }

export function healthIssues(health: AccountHealth | null): HealthIssue[] {
  if (!health) return []
  const issues: HealthIssue[] = []
  if (!health.active) issues.push({ text: 'The ad account is not active. Meta is not running your ads.', linkText: 'Open Ads Manager', href: ADS_MANAGER_URL })
  if (!health.hasFunding) issues.push({ text: 'No payment method on the ad account. Add a payment method in Ads Manager → Billing.', linkText: 'Open Ads Manager', href: ADS_MANAGER_URL })
  if (health.tosAccepted === false) issues.push({ text: 'Accept the Lead Ads terms for your Page.', linkText: 'Accept the terms', href: LEAD_TERMS_URL })
  return issues
}

export type OutcomeKind = 'applied' | 'stale' | 'pending' | 'failed' | 'unchanged'

// The server reports a stale change as 'aborted' (with a message) and a skipped one as 'skipped'.
export function outcomeOf(result: ChangeResult): { kind: OutcomeKind; text: string } {
  switch (result.result) {
    case 'applied': return { kind: 'applied', text: 'Change applied on Meta' }
    case 'stale':
    case 'aborted': return { kind: 'stale', text: 'Changed on Meta since you loaded it. Refreshed.' }
    case 'pending-approval': return { kind: 'pending', text: 'Sent to admin for approval' }
    case 'unchanged': return { kind: 'unchanged', text: 'Already set. Nothing to change.' }
    default: return { kind: 'failed', text: result.message || 'The change did not go through.' }
  }
}

// Parses a typed rupee amount; blank, negative, zero and fractions are not amounts.
export function parseRupees(text: string): number | null {
  const cleaned = text.replace(/[,\s₹]/g, '')
  const value = Number(cleaned)
  return /^\d+$/.test(cleaned) && Number.isSafeInteger(value) && value > 0 ? value : null
}

export const PREVIEW_FORMATS = [
  { id: 'MOBILE_FEED_STANDARD', label: 'Mobile feed' },
  { id: 'DESKTOP_FEED_STANDARD', label: 'Desktop feed' },
  { id: 'INSTAGRAM_STANDARD', label: 'Instagram' },
] as const
export type PreviewFormat = (typeof PREVIEW_FORMATS)[number]['id']

export const loadPreview = (adId: string, format: PreviewFormat) => call<{ src: string | null }>({ action: 'preview', adId, format })
export const duplicateCampaign = (campaignId: string, confirm: boolean) => call<Preview | { campaignId: string; warning?: string }>(withConfirm({ action: 'duplicate', campaignId }, confirm))

const PREVIEW_HOSTS = ['facebook.com', 'fb.com']

// The preview comes from Meta, but it is rendered in a frame, so only Meta's own https hosts are allowed.
export function isSafePreviewSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  return PREVIEW_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
}

// A warning means the copy may be live: say that instead of the success text.
export function duplicateOutcome(result: { campaignId?: string; warning?: string }): string {
  const warning = typeof result.warning === 'string' ? result.warning.trim() : ''
  if (warning) return `Warning: ${warning}`
  return result.campaignId ? 'Campaign duplicated. The copy is paused until you publish it.' : 'The campaign was copied, but Meta did not return its id. Refresh to see it.'
}
