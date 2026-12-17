export interface GoogleAdsLead {
  leadId: string
  formId: string
  campaignId: string
  isTest: boolean
  submitTime: string
  googleKey: string
  columns: { id: string; name: string; value: string }[]
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

export function parsePayload(body: unknown): GoogleAdsLead | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  const leadId = str(b.lead_id)
  if (!leadId) return null
  const data = Array.isArray(b.user_column_data) ? b.user_column_data : []
  const columns = data
    .map(c => c as Record<string, unknown>)
    .filter(c => c && typeof c === 'object')
    .map(c => ({ id: str(c.column_id).toUpperCase(), name: str(c.column_name), value: str(c.string_value) }))
    .filter(c => c.value && (c.id || c.name))
  return { leadId, formId: str(b.form_id), campaignId: str(b.campaign_id), isTest: b.is_test === true || b.is_test === 'true', submitTime: str(b.lead_submit_time), googleKey: str(b.google_key), columns }
}

export type ColumnMap = { name: string[]; firstName: string[]; lastName: string[]; phone: string[]; email: string[]; city: string[] }
export const DEFAULT_COLUMN_MAP: ColumnMap = { name: ['FULL_NAME'], firstName: ['FIRST_NAME'], lastName: ['LAST_NAME'], phone: ['PHONE_NUMBER'], email: ['EMAIL'], city: ['CITY'] }

export type GoogleAdsSettings = {
  enabled: boolean
  assignees?: string[] // undefined keeps the list stored beside the webhook key
  skipAway: boolean
  defaultProject: string
  defaultStatus: string
  countryCode: string
  phoneLength: number
  columns: ColumnMap
  pausedBehaviour: 'refuse' | 'keepUnassigned'
}

export const DEFAULT_GOOGLE_ADS: GoogleAdsSettings = { enabled: true, skipAway: true, defaultProject: 'Sterlitee Regal Park', defaultStatus: 'pre-fresh', countryCode: '91', phoneLength: 10, columns: DEFAULT_COLUMN_MAP, pausedBehaviour: 'refuse' }

const text = (value: unknown, fallback: string, max = 80): string => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback)
const ids = (value: unknown, fallback: string[]): string[] => {
  const list = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map(item => item.trim().toUpperCase()).filter(Boolean).slice(0, 10) : []
  return list.length ? [...new Set(list)] : fallback
}

// Anything missing or malformed falls back to today's behaviour, so an empty or damaged setting never changes how leads arrive.
export function sanitizeGoogleAds(raw: unknown): GoogleAdsSettings {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const cols = (typeof rec.columns === 'object' && rec.columns !== null ? rec.columns : {}) as Record<string, unknown>
  const length = typeof rec.phoneLength === 'number' && Number.isInteger(rec.phoneLength) && rec.phoneLength >= 6 && rec.phoneLength <= 15 ? rec.phoneLength : DEFAULT_GOOGLE_ADS.phoneLength
  const assignees = Array.isArray(rec.assignees) ? rec.assignees.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()).slice(0, 100) : undefined
  const code = typeof rec.countryCode === 'string' && /^\d{1,4}$/.test(rec.countryCode.trim()) ? rec.countryCode.trim() : DEFAULT_GOOGLE_ADS.countryCode
  return {
    enabled: rec.enabled !== false,
    ...(assignees ? { assignees } : {}),
    skipAway: rec.skipAway !== false,
    defaultProject: text(rec.defaultProject, DEFAULT_GOOGLE_ADS.defaultProject),
    defaultStatus: text(rec.defaultStatus, DEFAULT_GOOGLE_ADS.defaultStatus, 60),
    countryCode: code,
    phoneLength: length,
    columns: { name: ids(cols.name, DEFAULT_COLUMN_MAP.name), firstName: ids(cols.firstName, DEFAULT_COLUMN_MAP.firstName), lastName: ids(cols.lastName, DEFAULT_COLUMN_MAP.lastName), phone: ids(cols.phone, DEFAULT_COLUMN_MAP.phone), email: ids(cols.email, DEFAULT_COLUMN_MAP.email), city: ids(cols.city, DEFAULT_COLUMN_MAP.city) },
    pausedBehaviour: rec.pausedBehaviour === 'keepUnassigned' ? 'keepUnassigned' : 'refuse',
  }
}

export type PhoneRules = { countryCode?: string; phoneLength?: number }

export function mapColumns(columns: GoogleAdsLead['columns'], map: ColumnMap = DEFAULT_COLUMN_MAP, phoneRules: PhoneRules = {}): { name: string; phone: string; email: string; city: string; custom: { q: string; a: string }[] } {
  // A mapped entry names a column by its id or, for custom questions with no id, by its question text.
  const matches = (column: GoogleAdsLead['columns'][number], wanted: string) => column.id === wanted || column.name.trim().toUpperCase() === wanted
  const get = (wanted: string[]) => {
    for (const id of wanted) {
      const found = columns.find(c => matches(c, id))?.value
      if (found) return found
    }
    return ''
  }
  const standard = Object.values(map).flat()
  const phone = normalisePhone(get(map.phone), phoneRules.countryCode, phoneRules.phoneLength)
  const name = get(map.name) || [get(map.firstName), get(map.lastName)].filter(Boolean).join(' ') || (phone ? `Google Ads lead ${phone.slice(-4)}` : 'Google Ads lead')
  return {
    name,
    phone,
    email: get(map.email).toLowerCase(),
    city: get(map.city),
    custom: columns.filter(c => !standard.some(id => matches(c, id))).map(c => ({ q: c.name || c.id, a: c.value })),
  }
}

// Strips dialling prefixes down to the national number: 00 or 0 trunk prefixes and the country code, only when the number is too long without them.
export function normalisePhone(raw: string, countryCode = '91', phoneLength = 10): string {
  let d = raw.replace(/\D/g, '')
  if (d.length > phoneLength && d.startsWith('00')) d = d.slice(2)
  if (d.length > phoneLength && d.startsWith('0')) d = d.slice(1)
  if (d.length > phoneLength && countryCode && d.startsWith(countryCode)) d = d.slice(countryCode.length)
  return d
}

export function istDate(d: Date = new Date()): string {
  return new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)
}

// Round robin that skips people who are away today. The pointer still moves past whoever is chosen, and if everyone is away the normal order applies.
export function pickAssignee(assignees: unknown, nextIndex: unknown, away: ReadonlySet<string> = new Set()): { exec: string; nextIndex: number } {
  const list = Array.isArray(assignees) ? assignees.filter((a): a is string => typeof a === 'string' && !!a) : []
  const i = typeof nextIndex === 'number' && nextIndex >= 0 ? Math.floor(nextIndex) : 0
  if (!list.length) return { exec: '', nextIndex: i }
  for (let step = 0; step < list.length; step++) {
    const name = list[(i + step) % list.length]
    if (!away.has(name)) return { exec: name, nextIndex: i + step + 1 }
  }
  return { exec: list[i % list.length], nextIndex: i + 1 }
}

type LeaveRow = { employeeEmail?: unknown; status?: unknown; type?: unknown; payload?: { from?: unknown; to?: unknown; halfDay?: unknown } }
type AttendanceRow = { empId?: unknown; status?: unknown; source?: unknown }
type StaffRow = { id: string; email?: unknown; crmName?: unknown; name?: unknown }

// CRM names of staff who are on approved leave today, or whom HR marked absent today. Half-day leave does not take someone off the rota.
export function awayToday(today: string, leave: LeaveRow[], attendance: AttendanceRow[], staff: StaffRow[]): Set<string> {
  const crmNameOf = (person: StaffRow | undefined) => (typeof person?.crmName === 'string' && person.crmName.trim() ? person.crmName.trim() : typeof person?.name === 'string' ? person.name.trim() : '')
  const away = new Set<string>()
  const onLeave = new Set(
    leave
      .filter(item => item.type === 'leave' && item.status === 'approved' && item.payload?.halfDay !== true && typeof item.payload?.from === 'string' && typeof item.payload?.to === 'string' && item.payload.from <= today && item.payload.to >= today)
      .map(item => String(item.employeeEmail ?? '').toLowerCase()),
  )
  const absent = new Set(attendance.filter(item => item.source === 'hr' && (item.status === 'absent' || item.status === 'leave')).map(item => String(item.empId ?? '')))
  for (const person of staff) {
    if (onLeave.has(String(person.email ?? '').toLowerCase()) || absent.has(person.id)) {
      const name = crmNameOf(person)
      if (name) away.add(name)
    }
  }
  return away
}
