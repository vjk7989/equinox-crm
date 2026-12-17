import { normalisePhone } from './googleAdsLib'

export type WebsiteSettings = {
  enabled: boolean
  pausedBehaviour: 'refuse' | 'keepUnassigned'
  assignees?: string[] // undefined means the same people as Google Ads
  skipAway: boolean
  defaultProject: string
  defaultStatus: string
}

export const DEFAULT_WEBSITE: WebsiteSettings = { enabled: true, pausedBehaviour: 'refuse', skipAway: true, defaultProject: 'Sterlitee Regal Park', defaultStatus: 'pre-fresh' }

const text = (value: unknown, fallback: string, max = 80): string => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback)

// Anything missing or malformed falls back to the defaults, so a damaged setting never stops enquiries arriving.
export function sanitizeWebsite(raw: unknown): WebsiteSettings {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const assignees = Array.isArray(rec.assignees) ? rec.assignees.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()).slice(0, 100) : undefined
  return {
    enabled: rec.enabled !== false,
    pausedBehaviour: rec.pausedBehaviour === 'keepUnassigned' ? 'keepUnassigned' : 'refuse',
    ...(assignees ? { assignees } : {}),
    skipAway: rec.skipAway !== false,
    defaultProject: text(rec.defaultProject, DEFAULT_WEBSITE.defaultProject),
    defaultStatus: text(rec.defaultStatus, DEFAULT_WEBSITE.defaultStatus, 60),
  }
}

export type WebsiteEnquiry = {
  name: string
  email: string
  phone: string
  rawMobile: string
  countryCode: string
  source: string // the button on the site that was pressed
  pageUrl: string
  message: string
  tracking: { label: string; value: string }[]
}

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' ? String(value) : '')
const TRACKING: [string, string][] = [['utm_source', 'UTM source'], ['utm_medium', 'UTM medium'], ['utm_campaign', 'UTM campaign'], ['utm_term', 'UTM term'], ['utm_content', 'UTM content'], ['gclid', 'GCLID'], ['fbclid', 'FBCLID']]
const MIN_DIGITS = 8
const MAX_DIGITS = 15

export function parseEnquiry(body: unknown): WebsiteEnquiry | { error: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'Send a JSON object' }
  const b = body as Record<string, unknown>
  const name = clip(b.name, 100)
  if (!name) return { error: 'Name is required' }
  const countryCode = clip(b.countryCode, 6).replace(/\D/g, '') || '91'
  const phone = normalisePhone(clip(b.mobile, 30), countryCode)
  if (phone.length < MIN_DIGITS || phone.length > MAX_DIGITS) return { error: 'A valid mobile number is required' }
  const email = clip(b.email, 120).toLowerCase()
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Email is not valid' }
  return {
    name,
    email,
    phone,
    rawMobile: clip(b.mobile, 30),
    countryCode,
    source: clip(b.source, 60),
    pageUrl: clip(b.pageUrl, 300),
    message: clip(b.message, 1000),
    tracking: TRACKING.map(([key, label]) => ({ label, value: clip(b[key], 200) })).filter(item => item.value),
  }
}

export function enquiryNote(heading: string, enquiry: WebsiteEnquiry): string {
  return [
    heading,
    ...(enquiry.source ? [`Button: ${enquiry.source}`] : []),
    ...(enquiry.pageUrl ? [`Page: ${enquiry.pageUrl}`] : []),
    ...(enquiry.message ? [`Message: ${enquiry.message}`] : []),
    ...enquiry.tracking.map(item => `${item.label}: ${item.value}`),
  ].join('\n')
}
