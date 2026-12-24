// Booking settings (crm_settings.doc.bookings): sanitizer + defaults. Pure, no I/O.
// Offsets and buckets are plain integers (days); no dependency on moneyLib.

export interface DocTemplate {
  id: string
  label: string
  title: string
  body: string
  series: string
  portalVisible: boolean
  builtIn: boolean
  hidden: boolean
}
export interface BookingSettings {
  templates: DocTemplate[]
  rowTrack: Record<string, string>
  rowNeedsCertification: Record<string, boolean>
  reminders: { before: number[]; after: number[] }
  ageingBuckets: number[]
  dlpMonths: number
  allocationOrder: AllocationOrder
  overdueRecipients: string[]
  roles: Record<RoleKey, string[]>
  handover: { requireChecklist: boolean } // false: possession may be recorded with items unticked (they are noted on the booking)
}
export type AllocationOrder = 'oldest-due' | 'schedule'
export const ROLE_IDS = ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk']
export type RoleKey = 'confirm' | 'recordReceipt' | 'certify' | 'issueDocument' | 'kycVerify' | 'handover'
export const ROLE_KEYS: RoleKey[] = ['confirm', 'recordReceipt', 'certify', 'issueDocument', 'kycVerify', 'handover']

const SIGN = '\n\nFor {{entity.name}}\nAuthorised signatory'
const mk = (id: string, label: string, title: string, series: string, portalVisible: boolean, body: string): DocTemplate => ({
  id, label, title, body, series, portalVisible, builtIn: true, hidden: false,
})

export const BUILTIN_TEMPLATES: DocTemplate[] = [
  mk('booking-confirmation', 'Booking confirmation', 'Booking Confirmation', 'BKG', true,
    'Dear {{customer.name}},\n\nWe confirm your booking {{booking.number}} for unit {{unit.no}} in {{project.name}} at an agreed value of {{booking.agreedValue}}, booked on {{booking.bookedOn}}.\n\nThank you for choosing {{entity.name}}.' + SIGN),
  mk('allotment', 'Allotment letter', 'Allotment Letter', 'ALT', true,
    'Dear {{customer.name}},\n\nUnit {{unit.no}} in {{project.name}} is allotted to you against booking {{booking.number}}. The allotment is subject to the payment schedule and the terms of the agreement.' + SIGN),
  mk('demand', 'Demand letter', 'Demand Letter', 'DMD', true,
    'Dear {{customer.name}},\n\nAgainst booking {{booking.number}} (unit {{unit.no}}), an amount of {{amount}} is due on {{dueOn}} as per the payment schedule. Kindly arrange payment on or before the due date.' + SIGN),
  mk('receipt', 'Receipt', 'Payment Receipt', 'RCT', true,
    'Received with thanks from {{customer.name}} a sum of {{amount}} on {{receipt.date}} towards booking {{booking.number}}, unit {{unit.no}}, vide receipt {{receipt.number}}.' + SIGN),
  mk('possession', 'Possession letter', 'Possession Letter', 'POS', true,
    'Dear {{customer.name}},\n\nUnit {{unit.no}} in {{project.name}} is ready for possession against booking {{booking.number}}. Please contact us to complete the handover formalities.' + SIGN),
  mk('design-change-quote', 'Design change quote', 'Design Change Quotation', 'DCQ', false,
    'Dear {{customer.name}},\n\nFor the requested design change in unit {{unit.no}} (booking {{booking.number}}), the quoted additional amount is {{amount}}. This is valid until {{dueOn}}.' + SIGN),
]

export const DEFAULT_BOOKINGS: BookingSettings = {
  templates: BUILTIN_TEMPLATES,
  rowTrack: {},
  rowNeedsCertification: {},
  reminders: { before: [1, 3, 7], after: [1, 7, 15] },
  ageingBuckets: [30, 60, 90],
  dlpMonths: 12,
  allocationOrder: 'oldest-due',
  overdueRecipients: [],
  roles: {
    confirm: ['admin', 'manager', 'accounts'],
    recordReceipt: ['admin', 'accounts'],
    certify: ['admin'],
    issueDocument: ['admin', 'manager', 'accounts'],
    kycVerify: ['admin', 'accounts'],
    handover: ['admin', 'manager', 'accounts'],
  },
  handover: { requireChecklist: true },
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max: number, fb: string): string => (typeof v === 'string' ? v.trim().slice(0, max) : fb)
const strList = (v: unknown, fb: string[], maxItems = 50): string[] => {
  if (!Array.isArray(v)) return [...fb]
  const out: string[] = []
  for (const x of v) {
    const s = typeof x === 'string' ? x.trim().slice(0, 80) : ''
    if (s && !out.includes(s)) out.push(s)
    if (out.length >= maxItems) break
  }
  return out
}
const intList = (v: unknown, fb: number[], min: number, max: number, sort: boolean): number[] => {
  if (!Array.isArray(v)) return [...fb]
  const set = new Set<number>()
  for (const x of v) {
    const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN
    if (Number.isFinite(n) && Math.floor(n) >= min && Math.floor(n) <= max) set.add(Math.floor(n))
  }
  const a = [...set]
  return sort ? a.sort((p, q) => p - q) : a
}
const intIn = (v: unknown, fb: number, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb
}

const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/

function sanitizeTemplates(v: unknown): DocTemplate[] {
  const raw = Array.isArray(v) ? v.filter(isObj) : []
  const byId = new Map<string, Record<string, unknown>>()
  for (const t of raw) {
    const id = typeof t.id === 'string' ? t.id.trim() : ''
    if (id && !byId.has(id)) byId.set(id, t)
  }
  const out: DocTemplate[] = BUILTIN_TEMPLATES.map(d => {
    const t = byId.get(d.id)
    if (!t) return { ...d }
    return {
      id: d.id,
      label: str(t.label, 80, d.label) || d.label,
      title: str(t.title, 120, d.title) || d.title,
      body: typeof t.body === 'string' ? t.body.slice(0, 20000) : d.body,
      series: str(t.series, 12, d.series) || d.series,
      portalVisible: typeof t.portalVisible === 'boolean' ? t.portalVisible : d.portalVisible,
      builtIn: true,
      hidden: t.hidden === true,
    }
  })
  for (const [id, t] of byId) {
    if (BUILTIN_TEMPLATES.some(d => d.id === id) || !ID_RE.test(id) || out.length >= 60) continue
    const label = str(t.label, 80, '')
    if (!label) continue
    out.push({
      id,
      label,
      title: str(t.title, 120, label) || label,
      body: typeof t.body === 'string' ? t.body.slice(0, 20000) : '',
      series: str(t.series, 12, 'DOC') || 'DOC',
      portalVisible: t.portalVisible === true,
      builtIn: false,
      hidden: t.hidden === true,
    })
  }
  return out
}

// The one limit for a row key or id, as stored and as looked up. Never ends on half of an emoji.
export const cutKey = (value: string) => value.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '')

function sanitizeMap<T>(v: unknown, pick: (x: unknown) => T | undefined): Record<string, T> {
  const out: Record<string, T> = {}
  if (!isObj(v)) return out
  for (const [k, x] of Object.entries(v)) {
    const key = cutKey(k)
    const val = pick(x)
    if (!key || val === undefined || key === 'constructor' || key === 'prototype') continue
    Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true })
  }
  return out
}

export function sanitizeBookings(raw: unknown): BookingSettings {
  const r = isObj(raw) ? raw : {}
  const rem = isObj(r.reminders) ? r.reminders : {}
  const roles = isObj(r.roles) ? r.roles : {}
  const d = DEFAULT_BOOKINGS
  const outRoles = {} as Record<RoleKey, string[]>
  for (const k of ROLE_KEYS) outRoles[k] = Array.isArray(roles[k]) ? strList(roles[k], [], 50).filter(x => ROLE_IDS.includes(x)).slice(0, 20) : [...(k === 'handover' ? outRoles.issueDocument : d.roles[k])]
  return {
    templates: sanitizeTemplates(r.templates),
    rowTrack: sanitizeMap(r.rowTrack, x => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 80) : undefined)),
    rowNeedsCertification: sanitizeMap(r.rowNeedsCertification, x => (typeof x === 'boolean' ? x : undefined)),
    reminders: {
      before: intList(rem.before, d.reminders.before, 0, 365, true),
      after: intList(rem.after, d.reminders.after, 0, 365, true),
    },
    ageingBuckets: intList(r.ageingBuckets, d.ageingBuckets, 1, 3650, true),
    dlpMonths: intIn(r.dlpMonths, d.dlpMonths, 0, 120),
    allocationOrder: r.allocationOrder === 'schedule' || r.allocationOrder === 'oldest-due' ? r.allocationOrder : d.allocationOrder,
    overdueRecipients: strList(r.overdueRecipients, d.overdueRecipients, 50),
    roles: outRoles,
    handover: { requireChecklist: !(isObj(r.handover) && r.handover.requireChecklist === false) },
  }
}

/** Remove a template by id. Built-ins cannot be removed (hide them instead). */
export function removeTemplate(s: BookingSettings, id: string): { ok: true; settings: BookingSettings } | { ok: false; error: string } {
  const t = s.templates.find(x => x.id === id)
  if (!t) return { ok: false, error: 'Template not found' }
  if (t.builtIn || BUILTIN_TEMPLATES.some(d => d.id === id)) return { ok: false, error: 'Built-in templates cannot be removed; hide them instead' }
  return { ok: true, settings: { ...s, templates: s.templates.filter(x => x.id !== id) } }
}
