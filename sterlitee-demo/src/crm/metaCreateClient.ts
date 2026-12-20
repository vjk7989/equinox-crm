import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { istDay } from '../../functions/src/metaAdsLib'
import type { MetaManageSettings } from '../../functions/src/metaManageDefaults'
import { parseRupees } from './metaCampaignsClient'

export type CampaignDefaults = MetaManageSettings['campaign']
export type WizardStep = 'campaign' | 'audience' | 'ad'
export type WizardState = {
  campaignName: string
  budgetKind: 'daily' | 'lifetime'
  budget: string
  startTime: string
  endTime: string
  formId: string
  lat: string
  lng: string
  radiusKm: string
  primaryText: string
  headline: string
  cta: string
  imageHash: string
  imageUrl: string
  imageName: string
}
export type BuildResult = { buildId: string; warnings: string[] } & Record<string, unknown>
export type PublishPreview = { needsConfirm: true; money: import('./metaCampaignsClient').Money; verdict?: string }
export type PublishResult = { result: string; changeId?: string; approvalId?: string }
export type Estimate = { dailyReachLow: number | null; dailyReachHigh: number | null; monthlyAudience: number | null }
export type BuildDoc = { id: string; status: string; step?: string; error?: string; campaignName: string; lockUntil?: number }

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const UNFINISHED = ['building', 'failed', 'built'] as const
export const STEPS: { id: WizardStep | 'review' | 'publish'; label: string }[] = [
  { id: 'campaign', label: 'Campaign' }, { id: 'audience', label: 'Audience and budget' }, { id: 'ad', label: 'Ad' }, { id: 'review', label: 'Review' }, { id: 'publish', label: 'Publish' },
]
export const HOUSING_NOTICE = "Real estate ads use Meta's Housing category: age and gender targeting are fixed and the area must be at least the minimum radius."

const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'metaCreate')(data).then(result => result.data)

export const uploadImage = (base64: string, name: string) => call<{ hash: string; url: string }>({ action: 'uploadImage', base64, name })
export const buildCampaign = (payload: Record<string, unknown>) => call<BuildResult>({ ...payload, action: 'build' })
export const resumeBuild = (buildId: string) => call<BuildResult>({ action: 'resume', buildId })
export const refreshBuild = (buildId: string) => call<{ status: string }>({ action: 'refresh', buildId })
export const discardBuild = (buildId: string) => call<{ discarded: boolean }>({ action: 'discard', buildId })
export const publishBuild = (buildId: string, confirm: boolean) => call<PublishPreview | PublishResult>({ action: 'publish', buildId, ...(confirm ? { confirm: true } : {}) })
// The estimate is a nice-to-have: a missing or failing action just means no estimate.
export async function loadEstimate(lat: number, lng: number, radiusKm: number): Promise<Estimate | null> {
  try {
    return await call<Estimate>({ action: 'estimate', location: { lat, lng }, radiusKm, ageMin: 18, ageMax: 65 })
  } catch {
    return null
  }
}

// Tomorrow 09:00 India time, in the datetime-local format the server reads as India time.
export const defaultStart = (now = new Date()): string => `${istDay(new Date(now.getTime() + 86_400_000))}T09:00`

export function initialWizard(defaults: CampaignDefaults, now = new Date()): WizardState {
  const { lat, lng } = defaults.location
  return {
    campaignName: '',
    budgetKind: 'daily',
    budget: String(defaults.defaultDailyBudget),
    startTime: defaultStart(now),
    endTime: '',
    formId: '',
    lat: lat === null ? '' : String(lat),
    lng: lng === null ? '' : String(lng),
    radiusKm: String(defaults.radiusKm),
    primaryText: '',
    headline: '',
    cta: defaults.defaultCta,
    imageHash: '',
    imageUrl: '',
    imageName: '',
  }
}

const MAX_BUDGET = 10_000_000
const coordinate = (text: string) => (text.trim() === '' ? NaN : Number(text))

// Same rules as the server, per step, so the user hears about a problem before the next screen.
const PAST_LEEWAY_MS = 5 * 60_000
// datetime-local text (India time) to epoch ms; anything that is not a real date and time is NaN.
export function istMs(text: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) return NaN
  return Date.parse(`${text.length === 16 ? `${text}:00` : text}+05:30`)
}

// `now` is optional: pass it (the dialog does) to also refuse a start time that has already passed.
export function validateStep(step: WizardStep, state: WizardState, defaults: Pick<CampaignDefaults, 'allowedCtas'>, now?: Date): string[] {
  const errors: string[] = []
  if (step === 'campaign') {
    if (!state.campaignName.trim()) errors.push('Campaign name is required.')
    else if (state.campaignName.trim().length > 200) errors.push('Campaign name must be 200 characters or fewer.')
  }
  if (step === 'audience') {
    const budget = parseRupees(state.budget)
    if (budget === null) errors.push('Budget must be a whole rupee amount above 0.')
    else if (budget > MAX_BUDGET) errors.push('Budget is too large.')
    const start = istMs(state.startTime)
    const end = istMs(state.endTime)
    if (!state.startTime) errors.push('Start time is required.')
    else if (Number.isNaN(start)) errors.push('Start time is not a valid date.')
    else if (now && start < now.getTime() - PAST_LEEWAY_MS) errors.push('Start time is in the past.')
    if (state.budgetKind === 'lifetime' && !state.endTime) errors.push('A lifetime budget needs an end date.')
    if (state.endTime && Number.isNaN(end)) errors.push('End time is not a valid date.')
    else if (!Number.isNaN(start) && !Number.isNaN(end) && start >= end) errors.push('Start must be before the end.')
    if (!/^\d{1,40}$/.test(state.formId)) errors.push('Pick a lead form.')
    const lat = coordinate(state.lat)
    const lng = coordinate(state.lng)
    if (!(lat >= -90 && lat <= 90)) errors.push('Latitude must be between -90 and 90.')
    if (!(lng >= -180 && lng <= 180)) errors.push('Longitude must be between -180 and 180.')
    const radius = coordinate(state.radiusKm)
    if (!(radius >= 1 && radius <= 80)) errors.push('Radius must be between 1 and 80 km.')
  }
  if (step === 'ad') {
    if (!state.imageHash) errors.push('Upload an image.')
    if (!state.primaryText.trim()) errors.push('Primary text is required.')
    else if (state.primaryText.length > 2000) errors.push('Primary text must be 2,000 characters or fewer.')
    if (!state.headline.trim()) errors.push('Headline is required.')
    else if (state.headline.length > 255) errors.push('Headline must be 255 characters or fewer.')
    if (!defaults.allowedCtas.includes(state.cta)) errors.push('Pick an allowed button.')
  }
  return errors
}

export const allStepErrors = (state: WizardState, defaults: Pick<CampaignDefaults, 'allowedCtas'>, now?: Date): string[] =>
  (['campaign', 'audience', 'ad'] as const).flatMap(step => validateStep(step, state, defaults, now))

// The body of the build call; only valid state should get here.
export function buildPayload(state: WizardState): Record<string, unknown> {
  const budget = parseRupees(state.budget)
  return {
    campaignName: state.campaignName.trim(),
    ...(state.budgetKind === 'daily' ? { dailyBudget: budget } : { lifetimeBudget: budget }),
    startTime: state.startTime,
    ...(state.endTime ? { endTime: state.endTime } : {}),
    formId: state.formId,
    lat: Number(state.lat),
    lng: Number(state.lng),
    radiusKm: Number(state.radiusKm),
    primaryText: state.primaryText.trim(),
    headline: state.headline.trim(),
    cta: state.cta,
    imageHash: state.imageHash,
  }
}

// Client-side image check; the server checks the real bytes again.
export function imageProblem(file: { type: string; size: number }): string | null {
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') return 'Use a JPG or PNG image.'
  if (file.size > MAX_IMAGE_BYTES) return 'The image must be 5 MB or smaller.'
  if (file.size === 0) return 'The image file is empty.'
  return null
}

export function estimateText(estimate: Estimate | null): string {
  if (!estimate) return ''
  const number = (value: number) => value.toLocaleString('en-IN')
  const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const { dailyReachLow, dailyReachHigh, monthlyAudience } = estimate
  const parts: string[] = []
  if (isNumber(dailyReachLow) && isNumber(dailyReachHigh)) {
    const [low, high] = dailyReachLow <= dailyReachHigh ? [dailyReachLow, dailyReachHigh] : [dailyReachHigh, dailyReachLow]
    parts.push(low === high ? `About ${number(low)} people reached per day` : `About ${number(low)} to ${number(high)} people reached per day`)
  }
  if (isNumber(monthlyAudience)) parts.push(`audience of up to ${number(monthlyAudience)} people a month`)
  return parts.join(', ')
}

export const isUnfinished = (status: unknown): boolean => typeof status === 'string' && (UNFINISHED as readonly string[]).includes(status)

export const isProcessing = (status: unknown): boolean => status === 'publishing' || status === 'resuming'

// A publish or resume holds a lock; once it has passed the server lets another call take the build over.
export const isStuck = (doc: Pick<BuildDoc, 'status' | 'lockUntil'>, now: Date): boolean =>
  isProcessing(doc.status) && !(typeof doc.lockUntil === 'number' && doc.lockUntil > now.getTime())

export function toBuildDoc(id: string, data: Record<string, unknown>): BuildDoc {
  const input = typeof data.input === 'object' && data.input !== null ? (data.input as Record<string, unknown>) : {}
  return { id, status: String(data.status ?? ''), step: typeof data.step === 'string' ? data.step : undefined, error: typeof data.error === 'string' ? data.error : undefined, campaignName: typeof input.campaignName === 'string' && input.campaignName ? input.campaignName : 'Untitled campaign', ...(typeof data.lockUntil === 'number' ? { lockUntil: data.lockUntil } : {}) }
}

export const isPublishPreview = (data: unknown): data is PublishPreview => typeof data === 'object' && data !== null && (data as { needsConfirm?: unknown }).needsConfirm === true

export function publishOutcome(result: PublishResult): { kind: 'published' | 'pending' | 'failed'; text: string } {
  if ((result as { needsConfirm?: unknown }).needsConfirm) return { kind: 'failed', text: 'The campaign was not published: it still needs confirmation.' }
  if (result.result === 'published') return { kind: 'published', text: 'Campaign published. It is live on Meta.' }
  if (result.result === 'pending-approval') return { kind: 'pending', text: 'Sent to admin for approval. The campaign stays paused until then.' }
  return { kind: 'failed', text: 'The campaign was not published.' }
}

export const isAwaitingApproval = (status: unknown): boolean => status === 'pending-approval'

export function refreshText(status: string): string {
  if (status === 'published') return 'Approved. The campaign is live.'
  if (status === 'built') return 'The approval did not go through. The campaign is paused; you can publish it again.'
  if (status === 'pending-approval') return 'Still waiting for admin approval.'
  return 'Nothing to check for this build.'
}

// Review-step wording: "₹5,000 per day" or "₹1,50,000 in total", plus the most a dated daily campaign can spend.
export function budgetSummary(state: Pick<WizardState, 'budgetKind' | 'budget' | 'startTime' | 'endTime'>): { amount: string; maxSpend: string } {
  const amount = Number(state.budget)
  if (!state.budget.trim() || !Number.isFinite(amount) || amount < 0) return { amount: '—', maxSpend: '' }
  const money = (value: number) => '₹' + (Math.round(value) || 0).toLocaleString('en-IN')
  if (state.budgetKind === 'lifetime') return { amount: `${money(amount)} in total`, maxSpend: `Most it can spend: ${money(amount)}` }
  const days = state.endTime && state.startTime ? Math.ceil((Date.parse(state.endTime) - Date.parse(state.startTime)) / 86_400_000) : 0
  return { amount: `${money(amount)} per day`, maxSpend: days > 0 ? `Most it can spend: ${money(amount * days)} over ${days} ${days === 1 ? 'day' : 'days'}` : '' }
}
