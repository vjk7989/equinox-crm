import { normalisePhone } from './googleAdsLib'

export type WebsiteSettings = {
  enabled: boolean
  pausedBehaviour: 'refuse' | 'keepUnassigned'
  assignees?: string[] // undefined means the same people as Google Ads
  skipAway: boolean
  matchEmail: boolean // a repeat enquiry with a known email counts as a duplicate even when the phone differs
  defaultProject: string
  defaultStatus: string
  visitSlots: VisitSlotSettings
}

export type VisitSlotSettings = { enabled: boolean; days: number[]; times: string[]; daysAhead: number; minLeadHours: number }

export const DEFAULT_VISIT_SLOTS: VisitSlotSettings = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], times: Array.from({ length: 17 }, (_, i) => `${String(10 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`), daysAhead: 30, minLeadHours: 2 }

export const DEFAULT_WEBSITE: WebsiteSettings = { enabled: true, pausedBehaviour: 'refuse', skipAway: true, matchEmail: true, defaultProject: 'Sterlitee Regal Park', defaultStatus: 'pre-fresh', visitSlots: DEFAULT_VISIT_SLOTS }

const text = (value: unknown, fallback: string, max = 80): string => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback)

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const whole = (value: unknown, fallback: number, min: number, max: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback)

export function sanitizeVisitSlots(raw: unknown): VisitSlotSettings {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const days = Array.isArray(rec.days) ? [...new Set(rec.days.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b) : DEFAULT_VISIT_SLOTS.days
  const times = Array.isArray(rec.times) ? [...new Set(rec.times.filter((time): time is string => typeof time === 'string' && TIME_RE.test(time.trim())).map(time => time.trim()))].sort() : DEFAULT_VISIT_SLOTS.times
  return {
    enabled: rec.enabled !== false,
    days,
    times,
    daysAhead: whole(rec.daysAhead, DEFAULT_VISIT_SLOTS.daysAhead, 1, 60),
    minLeadHours: whole(rec.minLeadHours, DEFAULT_VISIT_SLOTS.minLeadHours, 0, 72),
  }
}

const IST_OFFSET_MS = 5.5 * 3600_000
const DAY_MS = 86_400_000

// The instant a slot starts; slots are written in IST, which has no daylight saving.
export function slotInstant(date: string, time: string): Date | null {
  if (!DATE_RE.test(date) || !TIME_RE.test(time)) return null
  const instant = new Date(`${date}T${time}:00.000+05:30`)
  return Number.isNaN(instant.getTime()) || new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) !== date ? null : instant
}

// Capacity is deliberately not checked: the team handles overlapping visits, and a customer must never see a slot as taken.
export function isSlotOpen(settings: VisitSlotSettings, date: string, time: string, now: Date): boolean {
  const instant = slotInstant(date, time)
  if (!settings.enabled || !instant || !settings.times.includes(time)) return false
  if (!settings.days.includes(new Date(date + 'T00:00:00Z').getUTCDay())) return false
  if (instant.getTime() < now.getTime() + settings.minLeadHours * 3600_000) return false
  const lastDay = new Date(new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) + 'T00:00:00Z').getTime() + settings.daysAhead * DAY_MS
  if (new Date(date + 'T00:00:00Z').getTime() > lastDay) return false
  return true
}

export function computeSlots(settings: VisitSlotSettings, now: Date): { date: string; times: string[] }[] {
  if (!settings.enabled) return []
  const first = new Date(new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) + 'T00:00:00Z').getTime()
  const out: { date: string; times: string[] }[] = []
  for (let offset = 0; offset <= settings.daysAhead; offset++) {
    const date = new Date(first + offset * DAY_MS).toISOString().slice(0, 10)
    const times = settings.times.filter(time => isSlotOpen(settings, date, time, now))
    if (times.length) out.push({ date, times })
  }
  return out
}

// Anything missing or malformed falls back to the defaults, so a damaged setting never stops enquiries arriving.
export function sanitizeWebsite(raw: unknown): WebsiteSettings {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const assignees = Array.isArray(rec.assignees) ? rec.assignees.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()).slice(0, 100) : undefined
  return {
    enabled: rec.enabled !== false,
    pausedBehaviour: rec.pausedBehaviour === 'keepUnassigned' ? 'keepUnassigned' : 'refuse',
    ...(assignees ? { assignees } : {}),
    skipAway: rec.skipAway !== false,
    matchEmail: rec.matchEmail !== false,
    defaultProject: text(rec.defaultProject, DEFAULT_WEBSITE.defaultProject),
    defaultStatus: text(rec.defaultStatus, DEFAULT_WEBSITE.defaultStatus, 60),
    visitSlots: sanitizeVisitSlots(rec.visitSlots),
  }
}

export type Origin = { firstSource: string; medium: string; campaign: string; adName: string; term: string; landingPage: string; referrer: string }

export type WebsiteEnquiry = {
  name: string
  email: string
  phone: string
  rawMobile: string
  countryCode: string
  waOptIn?: true // the visitor ticked the WhatsApp consent box
  source: string // the button on the site that was pressed
  pageUrl: string
  message: string
  tracking: { label: string; value: string }[]
  origin: Origin // original-source fields stamped on a new lead
  visit?: { date: string; time: string } // as sent; may be malformed, the slot check decides
  leadToken?: string // `lt` from a WhatsApp booking link; matched against crm_leads.bookingToken
}

// 22 base64url characters (128 bits), the shape the bot mints.
export const BOOKING_TOKEN = /^[A-Za-z0-9_-]{22}$/
export const bookingTokenOf = (value: unknown): string => (typeof value === 'string' && BOOKING_TOKEN.test(value) ? value : '')

// Capped by code points so an emoji is never cut in half.
const capPoints = (text: string, max: number): string => Array.from(text).slice(0, max).join('')
const clip = (value: unknown, max: number): string => (typeof value === 'string' ? capPoints(value.trim(), max) : typeof value === 'number' ? String(value) : '')

// Same rules as functions/src/enquiry.ts in the website repo (kept in sync by the vectors in both tests).
export const cleanText = (value: unknown, max: number): string =>
  capPoints(clip(value, 2000).replace(/<[^>]*>/g, '').replace(/[<>]/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(), max)
export function cleanUrl(value: unknown, max: number): string {
  const text = clip(value, max)
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol) ? text : ''
  } catch {
    return ''
  }
}
const TRACKING: [string, string][] = [['utm_source', 'UTM source'], ['utm_medium', 'UTM medium'], ['utm_campaign', 'UTM campaign'], ['utm_term', 'UTM term'], ['utm_content', 'UTM content'], ['gclid', 'GCLID'], ['fbclid', 'FBCLID']]
const MIN_DIGITS = 8
const MAX_DIGITS = 15

function parseVisit(raw: unknown): { date: string; time: string } {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  // Clipped far above the valid length so an over-long value fails validation instead of being cut into a valid one.
  return { date: clip(rec.date, 40), time: clip(rec.time, 40) }
}

// Empty values are dropped so the lead only carries what was really captured.
export function parseOrigin(b: Record<string, unknown>, pageUrl: string): Origin {
  return {
    firstSource: cleanText(b.utm_source, 100) || 'Website',
    medium: cleanText(b.utm_medium, 100),
    campaign: cleanText(b.utm_campaign, 200),
    adName: cleanText(b.utm_content, 200),
    term: cleanText(b.utm_term, 200),
    landingPage: cleanUrl(b.landingPage, 300) || cleanUrl(pageUrl, 300),
    referrer: cleanUrl(b.referrer, 300),
  }
}

export const originFields = (origin: Origin): Record<string, string> => Object.fromEntries(Object.entries(origin).filter(([, value]) => value))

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
  const pageUrl = clip(b.pageUrl, 300)
  return {
    name,
    email,
    phone,
    rawMobile: clip(b.mobile, 30),
    countryCode,
    source: clip(b.source, 60),
    pageUrl,
    message: clip(b.message, 1000),
    origin: parseOrigin(b, pageUrl),
    tracking: TRACKING.map(([key, label]) => ({ label, value: clip(b[key], 200) })).filter(item => item.value),
    ...(b.visit !== undefined && b.visit !== null ? { visit: parseVisit(b.visit) } : {}),
    ...(b.waOptIn === true ? { waOptIn: true } : {}),
    ...(bookingTokenOf(b.lt) ? { leadToken: bookingTokenOf(b.lt) } : {}),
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

export const VISIT_SCHEDULED_STATUS = 'sm-sv-scheduled'

// The crm_visits document, shared by the website form and the WhatsApp bot.
export const visitDoc = (visit: { id: string; leadId: string; lead: string; project: string; when: Date; exec: string; execEmail: string }) => (
  { id: visit.id, leadId: visit.leadId, lead: visit.lead, project: visit.project, when: visit.when.toISOString(), status: 'Scheduled', feedback: '', exec: visit.exec, execEmail: visit.execEmail }
)

export const visitNote = (date: string, time: string): string => `Site visit booked from the website: ${date} ${time} IST`
