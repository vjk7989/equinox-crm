// Where personal details sit, how a person is matched, what erasing writes, and the admin's settings. Pure.
type Row = Record<string, unknown>

export type Spec = {
  // Field that points at a lead: the record belongs to the person when that lead does.
  link?: string
  // The person's own details: these can identify the record on their own.
  phones?: string[]; emails?: string[]; names?: string[]
  // Someone else's details on the same record (a channel partner): searched, never a reason to erase.
  alsoPhones?: string[]; alsoNames?: string[]
  // Fields that erasing replaces.
  personal: string[]
}

export const ERASABLE: Record<string, Spec> = {
  crm_leads: { phones: ['phone', 'altPhone'], emails: ['email'], names: ['name'], personal: ['name', 'phone', 'phoneKey', 'altPhone', 'altPhoneKey', 'email', 'emailKey', 'city', 'address', 'custom', 'remarks', 'notes', 'requirement', 'message', 'lossReason', 'bookingToken'] },
  crm_customers: { phones: ['applicants.phone', 'phones'], emails: ['applicants.email'], names: ['applicants.name'], personal: ['applicants'] },
  crm_deals: { link: 'leadId', phones: ['phone'], emails: ['email'], names: ['customer', 'name'], personal: ['customer', 'name', 'phone', 'phoneKey', 'email', 'pan', 'notes', 'custom'] },
  crm_visits: { link: 'leadId', phones: ['phone'], names: ['lead'], personal: ['lead', 'phone', 'email', 'feedback', 'notes'] },
  crm_tasks: { link: 'leadId', personal: ['lead', 'title', 'notes'] },
  lead_activities: { link: 'lead_id', personal: ['body', 'meta'] },
  notifications: { link: 'leadId', personal: ['title', 'body'] },
  crm_calls: { link: 'leadId', phones: ['customerNumber'], names: ['lead'], personal: ['lead', 'customerNumber', 'recordingUrl', 'notes'] },
  wa_messages: { link: 'leadId', phones: ['to', 'from', 'phoneKey'], personal: ['to', 'from', 'phoneKey', 'text', 'body', 'media', 'interactive'] },
  wa_outbox: { link: 'leadId', phones: ['to'], personal: ['to', 'text', 'body', 'template', 'media', 'interactive'] },
  mail_outbox: { link: 'leadId', emails: ['to'], personal: ['to', 'subject', 'body', 'context', 'attachment'] },
  gre_checkins: { link: 'leadId', phones: ['mobile', 'altMobile'], emails: ['email'], names: ['name'], alsoPhones: ['cp.mobile'], alsoNames: ['cp.name', 'cpName'], personal: ['name', 'mobile', 'altMobile', 'email', 'address', 'location', 'profession', 'organisation', 'remarks', 'photo', 'photoPath', 'custom'] },
  partner_registrations: { link: 'leadId', phones: ['phone', 'phoneKey'], emails: ['email'], names: ['customerName'], personal: ['customerName', 'phone', 'phoneKey', 'email'] },
  meta_leads: { link: 'leadId', phones: ['phone'], emails: ['email'], names: ['name'], personal: ['name', 'phone', 'email'] },
  questionnaire_responses: { phones: ['respondent.phone'], emails: ['respondent.email'], names: ['respondent.name'], personal: ['respondent', 'answers'] },
}

const business = { phones: ['phone', 'mobile', 'contactPhone', 'contact.phone'], emails: ['email', 'contactEmail', 'contact.email'], names: ['name', 'contactName', 'contact.name'], personal: [] }
// Found, but not erased here: business contacts, staff, and records that are kept for finance or bookings.
export const FIND_ONLY: Record<string, Spec> = {
  crm_partners: business, crm_channel_partners: business, crm_commission_partners: business, crm_vendors: business,
  hr_employees: business, hr_candidates: business, crm_service_requests: { names: ['customerName'], phones: ['customerPhone'], personal: [] },
}

export const phoneKeyOf = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\D/g, '').slice(-10) : '')
export const emailOf = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '')
const nameOf = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '')

// Every value at a dotted path; arrays on the way are walked.
export function valuesAt(row: unknown, path: string): unknown[] {
  let found: unknown[] = [row]
  for (const key of path.split('.')) found = found.flatMap(value => { const next = (value as Row | undefined)?.[key]; return Array.isArray(next) ? next : next === undefined ? [] : [next] })
  return found
}

export type Who = { phone: string; email: string; name: string }
export function matches(spec: Spec, row: Row, who: Who, also = false): boolean {
  const any = (paths: string[] | undefined, test: (value: unknown) => boolean) => (paths ?? []).some(path => valuesAt(row, path).some(test))
  if (who.phone && any([...spec.phones ?? [], ...(also ? spec.alsoPhones ?? [] : [])], value => phoneKeyOf(value) === who.phone)) return true
  if (who.email && any(spec.emails, value => emailOf(value) === who.email)) return true
  return !!who.name && any([...spec.names ?? [], ...(also ? spec.alsoNames ?? [] : [])], value => nameOf(value).includes(who.name))
}

export const DROP = Symbol('drop')
const NAMES = new Set(['name', 'customer', 'customerName', 'lead', 'title'])
const EMPTIED = new Set(['custom', 'meta', 'context', 'respondent', 'answers'])
const DROPPED = new Set(['phoneKey', 'altPhoneKey', 'emailKey', 'bookingToken', 'media', 'interactive', 'attachment'])
const ERASED = 'Erased'

const blank = (value: unknown) => value === undefined || value === null || value === '' || value === ERASED
  || (typeof value === 'object' && !Object.keys(value as object).length)

// The fields that hold this number. Used where the record is someone else's and only the number is the erased person's.
export const fieldsHolding = (row: Row, fields: string[], phone: string): string[] =>
  phone ? fields.filter(field => valuesAt(row, field).some(value => phoneKeyOf(value) === phone)) : []

export const erasePhone = (row: Row, fields: string[], phone: string): Row =>
  Object.fromEntries(fieldsHolding(row, fields, phone).map(field => {
    const value = row[field]
    return [field, Array.isArray(value) ? value.filter(item => phoneKeyOf(item) !== phone) : DROPPED.has(field) ? DROP : '']
  }))

// The name a record is filed under, to tell people who share a number apart.
export const personOn = (spec: Spec, row: unknown): string => {
  const name = (spec.names ?? []).flatMap(path => valuesAt(row, path)).map(value => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '')).find(Boolean) ?? ''
  return name === ERASED ? '' : name
}

// What erasing writes into one field.
const erased = (field: string, value: unknown): unknown => {
  if (DROPPED.has(field)) return DROP
  // The status stays, so the register still says whether a portrait was taken.
  if (field === 'photo') return { status: (value as { status?: unknown }).status ?? '' }
  if (field === 'template') return { ...(value as Row), params: [], header: null, buttons: [] }
  return EMPTIED.has(field) ? {} : NAMES.has(field) ? ERASED : ''
}

// The personal fields of this record that still hold something.
export const personalFields = (spec: Spec, row: Row): string[] =>
  spec.personal.filter(field => !blank(row[field]) && !(field === 'template' && !(row.template as { params?: unknown[] }).params?.length) && !(field === 'photo' && !(row.photo as { path?: unknown }).path))

export const erasePatch = (row: Row, fields: string[]): Row =>
  Object.fromEntries(fields.filter(field => !blank(row[field])).map(field => [field, erased(field, row[field])]))

// One record under a name. ref: which record; links: records it is tied to; the rest is what could tell two people apart.
export type Sighting = { ref: string; name: string; email: string[]; phone: string[]; booking: string[]; links: string[] }
// split: the name stands for more than one person here. label: which of them, or '' when the record cannot say.
export type Told = { split: boolean; label: string }

const TELLING = ['email', 'phone', 'booking'] as const
type Cluster = Record<typeof TELLING[number] | 'links' | 'refs', Set<string>>
const share = (a: Set<string>, b: Set<string>) => [...a].some(value => b.has(value))

// Records of one name are two people when they differ in email, other number or booking and nothing ties them together.
export function tellApart(name: string, seen: Sighting[], mask: (phone: string) => string): Map<string, Told> {
  let clusters: Cluster[] = [...seen].sort((a, b) => a.ref.localeCompare(b.ref))
    .map(one => ({ email: new Set(one.email), phone: new Set(one.phone), booking: new Set(one.booking), links: new Set(one.links), refs: new Set([one.ref]) }))
  const join = (same: (a: Cluster, b: Cluster) => boolean) => {
    for (let a = 0; a < clusters.length; a += 1) {
      for (let b = a + 1; b < clusters.length; b += 1) {
        if (!same(clusters[a], clusters[b])) continue
        for (const field of [...TELLING, 'links', 'refs'] as const) clusters[b][field].forEach(value => clusters[a][field].add(value))
        clusters.splice(b, 1)
        b = a
      }
    }
  }
  const bare = (one: Cluster) => TELLING.every(field => !one[field].size)
  join((a, b) => share(a.links, b.links) || TELLING.some(field => share(a[field], b[field])))
  join((a, b) => !bare(a) && !bare(b) && !TELLING.some(field => a[field].size && b[field].size && !share(a[field], b[field])))
  const told = clusters.filter(one => !bare(one))
  const split = told.length > 1
  const labels: string[] = []
  const out = new Map<string, Told>()
  for (const one of clusters) {
    const detail = [...[...one.email].sort().map(email => `email ${email}`), ...[...one.phone].sort().map(phone => `other number ${mask(phone)}`), ...[...one.booking].sort().map(id => `booking ${id}`)].join(', ')
    let label = detail ? `${name} (${detail})`.slice(0, 190) : ''
    if (label && labels.includes(label)) label = `${label} ${labels.length + 1}`
    labels.push(label)
    one.refs.forEach(ref => out.set(ref, { split, label }))
  }
  return out
}

const APPLICANT_FIELDS = ['name', 'phone', 'email', 'pan', 'address'] as const
// Only the applicants picked for erasing change; the lookup lists are rebuilt from what is left.
export function eraseApplicants(row: Row, picked: number[]): Row {
  const applicants = ((row.applicants ?? []) as Row[]).map((applicant, index) =>
    (picked.includes(index) ? { ...applicant, ...Object.fromEntries(APPLICANT_FIELDS.map(field => [field, field === 'name' ? ERASED : ''])) } : applicant))
  const left = (field: string) => [...new Set(applicants.map(applicant => String(applicant[field] ?? '')).filter(Boolean))]
  return { applicants, phones: left('phone'), pans: left('pan') }
}

export type Rule = { id: string; label: string; months: number; statuses: string[]; enabled: boolean }
export type PrivacySettings = { roles: string[]; purposes: string[]; channels: string[]; retention: Rule[]; selfApprove: boolean }

const text = (value: unknown, max = 80) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const strings = (value: unknown, fallback: string[]) => (Array.isArray(value) ? [...new Set(value.map(item => text(item)).filter(Boolean))].slice(0, 50) : fallback)

export function sanitizePrivacy(raw: unknown): PrivacySettings {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Row
  const rules = Array.isArray(stored.retention) ? stored.retention as Row[] : [{ id: 'inactive-leads', label: 'Leads with no recent contact', months: 36 }]
  return {
    roles: strings(stored.roles, []),
    purposes: strings(stored.purposes, ['Sales follow-up', 'Offers and marketing', 'Booking and documents']),
    channels: strings(stored.channels, ['Phone', 'WhatsApp', 'Email', 'SMS']),
    retention: rules.slice(0, 20).map((rule, index) => ({
      id: text(rule?.id) || `rule-${index + 1}`, label: text(rule?.label) || 'Rule', months: Math.min(Math.max(Math.trunc(Number(rule?.months)) || 36, 1), 600),
      statuses: strings(rule?.statuses, []), enabled: rule?.enabled === true,
    })),
    selfApprove: stored.selfApprove === true,
  }
}
