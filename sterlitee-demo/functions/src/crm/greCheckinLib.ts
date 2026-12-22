// GRE welcome-desk check-in planning: validation, ids, the lead / visit / partner writes, the lookup reply and the register CSV.
// Pure: greSubmit runs these inside its transaction. Ported from the original Apps Script (Code_1.gs) and form (Index_2.html).
import { enteredAt } from './leadTriggersLib'
import { FIELD_DEFS, GRE_CATEGORY_IDS, fieldLabel, fieldsFor, type GreCategoryId, type GreFieldKey, type GreHost, type GreListedField, type GrePermissionKey, type GreSettings } from './greLib'

export type Row = Record<string, unknown>
export type GreOptions = Record<GreListedField, string[]>

export const CLIP = 1000
export const NAME_MAX = 120
export const MAX_PHOTO_CHARS = 23 + 2_097_152 // whole data URL: the 23-char 'data:image/jpeg;base64,' header plus base64 of at most 1.5 MB (1,572,864 bytes) decoded

// ---------- time and ids (all India time) ----------

const istIso = (now: Date): string => new Date(now.getTime() + 330 * 60_000).toISOString() // 'YYYY-MM-DDTHH:mm:ss.sssZ' shifted to IST
export const istDate = (now: Date): string => istIso(now).slice(0, 10)
export const istTime = (now: Date): string => istIso(now).slice(11, 16)
const CATEGORY_LETTER: Record<GreCategoryId, string> = { direct: 'D', cpCustomer: 'C', cp: 'P' }
export const entryIdFor = (category: GreCategoryId, now: Date): string => {
  const iso = istIso(now)
  return `SRP-${CATEGORY_LETTER[category]}-${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`
}
// Attempt 1 is the plain id; a collision inside the transaction asks for attempt 2, 3 and so on.
export const withSuffix = (entryId: string, attempt: number): string => (attempt > 1 ? `${entryId}-${attempt}` : entryId)

export const phoneKeyOf = (raw: string): string => raw.replace(/\D/g, '').slice(-10)
const clean = (value: unknown, max = CLIP): string => (typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' ? String(value) : '')
const digitsOf = (value: unknown, length: number): string => clean(value, 64).replace(/\D/g, '').slice(-length)
const isoDay = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value

// ---------- parse ----------

type OtherKey = 'category' | 'consent' | 'managedBy' | 'appointmentBy' | 'groupCreatedBy' | 'visitType'
export type TextKey = Exclude<GreFieldKey, OtherKey>
export type CheckinValue = Record<TextKey, string> & {
  category: GreCategoryId
  deskVisitType: string // what the desk chip showed; the server computes the real visit type
  host: GreHost
  appointmentBy: GreHost | null
  groupCreatedBy: GreHost | null
  photo: { data: string; declined: boolean }
}
export type CheckinPayload = { category?: unknown; fields?: unknown; photo?: unknown }
export type ParseResult = { ok: true; value: CheckinValue } | { error: string; field?: string }
export type ParseOptions = { cpMobileOptional?: boolean }

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const NOT_TEXT = new Set<GreFieldKey>(['category', 'consent', 'managedBy', 'appointmentBy', 'groupCreatedBy', 'visitType'])

export function parseCheckin(payload: unknown, gre: GreSettings, options: GreOptions, hosts: GreHost[], phoneLength: number, opts: ParseOptions = {}): ParseResult {
  const body = isRecord(payload) ? payload : {}
  const fail = (error: string, field?: string): ParseResult => ({ error, ...(field ? { field } : {}) })
  const length = Number.isInteger(phoneLength) && phoneLength >= 6 && phoneLength <= 15 ? phoneLength : 10
  if (!gre.permissions.checkIn) return fail('Check-in is disabled by admin.')
  const category = GRE_CATEGORY_IDS.find(id => id === body.category)
  if (!category) return fail('Please choose a visitor category.', 'category')
  if (!gre.categories[category].enabled) return fail('That visitor category is disabled.', 'category')
  const sent = isRecord(body.fields) ? body.fields : {}
  // The desk sends a partner's office location as `location` (Index_2.html:713-719).
  const fields = category === 'cp' && !clean(sent.officeLocation) && sent.location ? { ...sent, officeLocation: sent.location } : sent

  const name = clean(fields.name, NAME_MAX)
  if (!name) return fail('Name is required.', 'name')
  const mobile = digitsOf(fields.mobile, length)
  if (mobile.length < length) return fail(`Please enter a ${length}-digit mobile number.`, 'mobile')

  const text = {} as Record<TextKey, string>
  for (const entry of FIELD_DEFS) if (!NOT_TEXT.has(entry.key)) text[entry.key as TextKey] = ''
  text.name = name
  text.mobile = mobile

  const shown = fieldsFor(gre, category)
  const hostFor = (raw: unknown): GreHost | null => {
    const email = clean(raw, 200).toLowerCase()
    return hosts.find(host => host.email === email) ?? null
  }
  let appointmentBy: GreHost | null = null
  let groupCreatedBy: GreHost | null = null
  let host: GreHost | null = null
  for (const entry of shown) {
    const key = entry.key
    if (key === 'name' || key === 'mobile' || (NOT_TEXT.has(key) && entry.kind !== 'host')) continue
    const required = gre.fields[key].required && !(key === 'cpMobile' && opts.cpMobileOptional)
    const label = fieldLabel(gre, key, category)
    if (entry.kind === 'host') {
      const raw = clean(fields[key], 200)
      if (!raw) {
        if (required) return fail('Please complete the highlighted fields.', key)
        continue
      }
      const found = hostFor(raw)
      if (!found) return fail(`${label}: please pick someone from the list.`, key)
      if (key === 'managedBy') host = found
      else if (key === 'appointmentBy') appointmentBy = found
      else groupCreatedBy = found
      continue
    }
    if (entry.kind === 'phone') {
      const digits = digitsOf(fields[key], length)
      if ((required || digits) && digits.length < length) return fail(`Mobile numbers need ${length} digits.`, key)
      text[key as TextKey] = digits
      continue
    }
    const raw = clean(fields[key])
    if (!raw) {
      const open = entry.kind === 'chips' ? (options[key as GreListedField] ?? []).length > 0 : true // a required chip row with no options cannot block the desk
      if (required && open) return fail(entry.kind === 'chips' ? 'Please choose an option in each highlighted row.' : 'Please complete the highlighted fields.', key)
      continue
    }
    if (entry.kind === 'email' && !/^\S+@\S+\.\S+$/.test(raw)) return fail('Please check the email address.', key)
    if (entry.kind === 'date' && !isoDay(raw)) return fail('Please check the date.', key)
    if (entry.kind === 'chips' && !(options[key as GreListedField] ?? []).includes(raw)) return fail(`${label}: that choice is not on the list.`, key)
    text[key as TextKey] = raw
  }
  if (!host) return fail('Please complete the highlighted fields.', 'managedBy')
  if (fields.consent !== true) return fail('Visitor consent is needed to save the entry.', 'consent')

  const photo = isRecord(body.photo) ? body.photo : {}
  const data = typeof photo.data === 'string' ? photo.data : ''
  const declined = photo.declined === true
  if (data && !gre.permissions.photos) return fail('Photos are turned off for this desk.', 'photo')
  if (data && (!/^data:image\/jpeg;base64,/.test(data) || data.length > MAX_PHOTO_CHARS)) return fail('The portrait could not be read. Please retake it.', 'photo')
  if (gre.permissions.photos && !data && !declined) return fail('Please capture a portrait, or mark that the visitor prefers no photo.', 'photo')

  const desk = clean(fields.visitType, 20)
  return {
    ok: true,
    value: { ...text, category, deskVisitType: desk === 'Fresh Visit' || desk === 'Revisit' ? desk : '', host, appointmentBy, groupCreatedBy, photo: { data, declined: !data && declined } },
  }
}

// ---------- lead / visit planning ----------

export type PlanContext = { today: string; nowIso: string; project: string; defaultConfig: string; revisit: boolean }
const filled = (value: unknown): boolean => value !== undefined && value !== null && value !== ''
export const leadSource = (value: CheckinValue): string => (value.category === 'cpCustomer' ? 'Channel Partner' : value.source || 'Walk-in')

// What the check-in can say about a lead, keyed by the lead's own field names; blank values are left out.
function leadFields(value: CheckinValue): Row {
  const out: Row = {
    altPhone: value.altMobile,
    email: value.email,
    emailKey: value.email.toLowerCase(),
    budgetRange: value.budget,
    city: value.location,
    temperature: value.temperature,
    followUpDate: value.followUp,
    cpName: value.cpName,
    cpPhone: value.cpMobile,
    partner: value.cpCompany,
  }
  return Object.fromEntries(Object.entries(out).filter(([, item]) => filled(item)))
}

// The lead document for a mobile the CRM has not seen (or only as an archived lead). The caller adds id, created and the registration.
export function planLeadCreate(value: CheckinValue, ctx: PlanContext): Row {
  return {
    name: value.name,
    phone: value.mobile,
    phoneKey: phoneKeyOf(value.mobile),
    email: value.email,
    ...leadFields(value),
    source: leadSource(value),
    budget: 0,
    config: value.configuration || ctx.defaultConfig,
    project: ctx.project,
    status: 'sm-fresh-visit-done',
    exec: value.host.name,
    execEmail: value.host.email,
    visitHandledBy: value.host.name,
    firstSource: 'GRE desk',
    firstSourceAt: ctx.nowIso,
    ...(ctx.revisit ? { revisitDate: ctx.today } : {}),
  }
}

// A repeat visitor: only blank fields are filled and the owner never changes. A revisit stamps today's date.
export function planLeadUpdate(existing: Row, value: CheckinValue, ctx: PlanContext): Row {
  const patch: Row = {}
  const candidates: Row = { ...leadFields(value), ...(value.configuration ? { config: value.configuration } : {}), ...(value.source || value.category === 'cpCustomer' ? { source: leadSource(value) } : {}) }
  for (const [key, item] of Object.entries(candidates)) if (!filled(existing[key])) patch[key] = item
  // emailKey must always describe the email the lead keeps.
  if (!('email' in patch)) delete patch.emailKey
  if (ctx.revisit) patch.revisitDate = ctx.today
  return patch
}

// The first visit status the admin marked as done; null when the list has none (greSubmit then refuses rather than invent one).
export function firstDoneStatus(visitStatuses: unknown): string | null {
  const found = (Array.isArray(visitStatuses) ? visitStatuses : []).find(item => isRecord(item) && item.state === 'done' && item.active !== false && typeof item.label === 'string' && item.label)
  return found ? String((found as Row).label) : null
}

export type VisitContext = { leadId: string; leadName: string; project: string; nowIso: string; deskEmail: string }
// A done-state visit: visitDoneTrigger then moves the lead to fresh-visit-done or revisit-done by counting done visits.
export function planVisit(doneStatus: string, value: CheckinValue, ctx: VisitContext): Row {
  return {
    leadId: ctx.leadId,
    lead: ctx.leadName,
    project: ctx.project,
    when: ctx.nowIso,
    status: doneStatus,
    feedback: value.remarks,
    exec: value.host.name,
    execEmail: value.host.email,
    checkedInAt: ctx.nowIso,
    checkInBy: ctx.deskEmail,
  }
}

const NOTE_KEYS: TextKey[] = ['organisation', 'profession', 'residenceStatus', 'purpose', 'possession', 'villaType', 'plotSize', 'configuration', 'facing', 'loan', 'leadRegDate', 'refreshment', 'remarks']
export const CATEGORY_NOTE: Record<GreCategoryId, string> = { direct: 'Direct walk-in', cpCustomer: 'CP customer walk-in', cp: 'Channel partner walk-in' }

// The timeline note: the KYC profile the lead record has no field for, plus refreshment and remarks.
export function leadNote(value: CheckinValue, gre: GreSettings, entryId = ''): string {
  const lines = [`GRE desk check-in${entryId ? ` ${entryId}` : ''} · ${gre.categories[value.category].label}. Attended by ${value.host.name}.`]
  for (const key of NOTE_KEYS) if (value[key]) lines.push(`${fieldLabel(gre, key, value.category)}: ${value[key]}`)
  return lines.join('\n')
}

// ---------- channel partner record ----------

export type PartnerContext = { nowIso: string; entryId: string }
const PROFILE: TextKey[] = ['rera', 'cpCategory', 'teamSize', 'focus', 'empanelment', 'cpStatus', 'email', 'officeLocation']
// crm_channel_partners/{phoneKey}. A cp check-in is the partner's own visit; a cpCustomer check-in only counts a client brought by the partner.
// Returns null when there is no partner to record. The whole merged document is returned (the caller `set`s it).
export function planPartner(existing: Row | null, value: CheckinValue, cpList: string[], ctx: PartnerContext): { id: string; data: Row } | null {
  const own = value.category === 'cp'
  if (value.category === 'direct') return null
  const phone = own ? value.mobile : value.cpMobile
  const id = phoneKeyOf(phone)
  if (!id) return null
  const was = existing ?? {}
  const num = (key: string) => (typeof was[key] === 'number' && Number.isFinite(was[key] as number) ? (was[key] as number) : 0)
  const company = (own ? value.company : value.cpCompany) || clean(was.company)
  const data: Row = {
    name: (own ? value.name : value.cpName) || clean(was.name),
    company,
    phone,
    phoneKey: id,
    email: clean(was.email),
    officeLocation: clean(was.officeLocation),
    rera: clean(was.rera),
    cpCategory: clean(was.cpCategory),
    teamSize: clean(was.teamSize),
    focus: clean(was.focus),
    empanelment: clean(was.empanelment),
    cpStatus: clean(was.cpStatus),
    firstVisitAt: own ? clean(was.firstVisitAt) || ctx.nowIso : clean(was.firstVisitAt),
    lastVisitAt: own ? ctx.nowIso : clean(was.lastVisitAt),
    visitCount: num('visitCount') + (own ? 1 : 0),
    clientCheckins: num('clientCheckins') + (own ? 0 : 1),
    lastClientCheckinAt: own ? clean(was.lastClientCheckinAt) : ctx.nowIso,
    lastHost: value.host.name,
    lastCheckinId: ctx.entryId,
    inCpList: cpList.some(label => label.trim().toLowerCase() === company.trim().toLowerCase() && company.trim() !== ''),
  }
  if (own) for (const key of PROFILE) if (value[key]) data[key] = value[key]
  return { id, data }
}

// ---------- lookup reply ----------

export type LookupInput = {
  category?: GreCategoryId
  checkins?: Row[] // gre_checkins for the mobile
  lead?: Row | null // a non-archived lead for the mobile
  doneVisits?: Row[] // that lead's done visits
  partner?: Row | null // crm_channel_partners doc (cp category)
}
export type LookupReply = {
  returning: { count: number; lastDate: string; attendedBy: string; category: string } | null
  registration: { cpName: string; cpCompany: string; date: string } | null
}

const dayOf = (value: unknown): string => {
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''
  if (isRecord(value) && typeof value.toDate === 'function') {
    const date = (value.toDate as () => unknown)()
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : ''
  }
  return ''
}
const hostName = (row: Row): string => (isRecord(row.host) ? clean(row.host.name) : '')
const stamp = (row: Row): string => `${clean(row.date)}T${clean(row.time)}`

// Only a count, a date, a name and a category leave the server: never phones, budgets, notes or lead lists.
export function lookupSummary(input: LookupInput, permissions: Pick<Record<GrePermissionKey, boolean>, 'returningSummary' | 'cpMatch'>): LookupReply {
  const checkins = (input.checkins ?? []).filter(isRecord)
  const visits = (input.doneVisits ?? []).filter(isRecord)
  let returning: LookupReply['returning'] = null
  if (permissions.returningSummary) {
    const partner = input.partner
    if (input.category === 'cp' && isRecord(partner) && Number(partner.visitCount) > 0) {
      returning = { count: Number(partner.visitCount), lastDate: dayOf(partner.lastVisitAt), attendedBy: clean(partner.lastHost), category: 'cp' }
    } else if (checkins.length) {
      const last = [...checkins].sort((a, b) => stamp(b).localeCompare(stamp(a)))[0]
      returning = { count: checkins.length, lastDate: clean(last.date), attendedBy: hostName(last), category: clean(last.category) }
    } else if (input.lead && visits.length) {
      const last = [...visits].sort((a, b) => clean(b.when).localeCompare(clean(a.when)))[0]
      returning = { count: visits.length, lastDate: dayOf(last.when), attendedBy: clean(last.exec), category: '' }
    }
  }
  let registration: LookupReply['registration'] = null
  const lead = input.lead
  if (permissions.cpMatch && isRecord(lead) && (clean(lead.cpName) || clean(lead.partner))) {
    registration = { cpName: clean(lead.cpName), cpCompany: clean(lead.partner), date: dayOf(enteredAt(lead)) }
  }
  return { returning, registration }
}

// ---------- register CSV ----------

const CSV_COLUMNS: [string, (row: Row) => unknown][] = [
  ['Sl No', row => row.slNo], ['Entry ID', row => row.entryId], ['Date', row => row.date], ['Time', row => row.time], ['Category', row => row.category],
  ['Name', row => row.name], ['Mobile', row => row.mobile], ['Alternate Number', row => row.altMobile], ['Email', row => row.email],
  ['Organisation', row => row.organisation], ['Profession', row => row.profession], ['Location', row => row.location],
  ['Residence Status', row => row.residenceStatus], ['Purpose', row => row.purpose], ['Budget', row => row.budget], ['Possession Timeline', row => row.possession],
  ['Villa Type', row => row.villaType], ['Configuration', row => row.configuration], ['Villa / Plot Size', row => row.plotSize], ['Facing', row => row.facing],
  ['Loan Required', row => row.loan], ['Lead Source', row => row.source], ['Lead Status', row => row.visitType], ['Lead Temperature', row => row.temperature],
  ['Follow Up Date', row => row.followUp], ['CP RM Name', row => sub(row.cp, 'name')], ['CP Company', row => sub(row.cp, 'company')], ['CP Mobile', row => sub(row.cp, 'mobile')],
  ['Lead Registration Date', row => sub(row.cp, 'leadRegDate')], ['Company Name', row => sub(row.partner, 'company')], ['Office Location', row => sub(row.partner, 'officeLocation')],
  ['RERA No.', row => sub(row.partner, 'rera')], ['CP Category', row => sub(row.partner, 'cpCategory')], ['Team Size', row => sub(row.partner, 'teamSize')],
  ['Focus Segment', row => sub(row.partner, 'focus')], ['Empanelment', row => sub(row.partner, 'empanelment')], ['Status', row => sub(row.partner, 'cpStatus')],
  ['Managed By', row => sub(row.host, 'name')], ['Appointment Booked By', row => sub(row.appointmentBy, 'name')], ['Group Created By', row => sub(row.groupCreatedBy, 'name')],
  ['Refreshment', row => row.refreshment], ['Remarks', row => row.remarks], ['Consent', row => (isRecord(row.consent) && row.consent.given === true ? `Yes · ${clean(row.consent.at)}` : 'No')],
  ['Photo', row => (isRecord(row.photo) ? clean(row.photo.status) : '')], ['Logged At', row => (typeof row.createdAt === 'string' ? row.createdAt : dayOf(row.createdAt))],
]
function sub(parent: unknown, key: string): unknown {
  return isRecord(parent) ? parent[key] : ''
}

export const CSV_HEADERS: string[] = CSV_COLUMNS.map(([header]) => header)
// A cell that starts (after whitespace) with = + - @, or with a tab or CR, would run as a formula in a spreadsheet (Code_1.gs:280), so it gets a leading apostrophe.
export const safeCell = (value: unknown): string => {
  const text = value === undefined || value === null ? '' : String(value)
  const safe = /^[\t\r]|^\s*[=+\-@]/.test(text) ? `'${text}` : text
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
export function checkinCsv(rows: Row[]): string {
  const lines = [CSV_HEADERS.map(safeCell).join(',')]
  for (const row of rows) lines.push(CSV_COLUMNS.map(([, pick]) => safeCell(pick(isRecord(row) ? row : {}))).join(','))
  return lines.join('\n') + '\n'
}
