// GRE welcome-desk settings (crm_settings.doc.gre). Pure and import-free so the desk, the settings page and the functions share one
// definition. Every option list, label and toggle is the admin's; the values below are only what the sanitizer falls back to.
export const GRE_CATEGORY_IDS = ['direct', 'cpCustomer', 'cp'] as const
export type GreCategoryId = (typeof GRE_CATEGORY_IDS)[number]

export const GRE_PERMISSION_KEYS = ['checkIn', 'todayList', 'returningSummary', 'cpMatch', 'photos', 'ownHistory', 'readLeads', 'readVisits'] as const
export type GrePermissionKey = (typeof GRE_PERMISSION_KEYS)[number]

export type GreFieldKind = 'text' | 'phone' | 'email' | 'date' | 'chips' | 'host' | 'textarea' | 'category' | 'consent' | 'readonly'
export type GreFieldKey =
  | 'category' | 'name' | 'mobile' | 'altMobile' | 'company' | 'email' | 'organisation' | 'officeLocation' | 'profession' | 'rera'
  | 'cpName' | 'cpCompany' | 'cpMobile' | 'leadRegDate'
  | 'location' | 'residenceStatus' | 'purpose' | 'budget' | 'possession' | 'loan' | 'villaType' | 'plotSize' | 'configuration' | 'facing' | 'source'
  | 'cpCategory' | 'teamSize' | 'focus' | 'empanelment'
  | 'managedBy' | 'followUp' | 'appointmentBy' | 'visitType' | 'temperature' | 'cpStatus' | 'groupCreatedBy' | 'refreshment' | 'remarks' | 'consent'
export type GreListedField =
  | 'profession' | 'location' | 'residenceStatus' | 'purpose' | 'budget' | 'possession' | 'loan' | 'villaType' | 'plotSize' | 'configuration'
  | 'facing' | 'source' | 'cpCategory' | 'teamSize' | 'focus' | 'empanelment' | 'temperature' | 'cpStatus' | 'refreshment'

export type GreFieldDef = {
  key: GreFieldKey
  step: 1 | 2 | 3 | 4
  categories: GreCategoryId[]
  kind: GreFieldKind
  list?: string // default list ref for chips and the location datalist
  defaultRequired: boolean
  locked: boolean
  label: string
  cpLabel?: string // shown instead of `label` for channel partners while the admin has not renamed the field
  max?: number
}

const ALL: GreCategoryId[] = ['direct', 'cpCustomer', 'cp']
const CUSTOMERS: GreCategoryId[] = ['direct', 'cpCustomer']
const CP: GreCategoryId[] = ['cp']
const CP_CUSTOMER: GreCategoryId[] = ['cpCustomer']
const DIRECT: GreCategoryId[] = ['direct']

const def = (key: GreFieldKey, step: GreFieldDef['step'], categories: GreCategoryId[], kind: GreFieldKind, label: string, defaultRequired = false, extra: Partial<GreFieldDef> = {}): GreFieldDef =>
  ({ key, step, categories, kind, label, defaultRequired, locked: false, ...extra })

// Steps and categories follow the original tablet form (Index_2.html:255-420).
export const FIELD_DEFS: GreFieldDef[] = [
  def('category', 1, ALL, 'category', 'Visitor category', true, { locked: true }),
  def('name', 2, ALL, 'text', 'Full name', true, { locked: true, cpLabel: 'Partner name', max: 120 }),
  def('mobile', 2, ALL, 'phone', 'Mobile', true, { locked: true }),
  def('altMobile', 2, CUSTOMERS, 'phone', 'Alternate number'),
  def('company', 2, CP, 'text', 'Company / firm', true),
  def('email', 2, ALL, 'email', 'Email'),
  def('organisation', 2, CUSTOMERS, 'text', 'Organisation'),
  def('officeLocation', 2, CP, 'text', 'Office location'),
  def('profession', 2, CUSTOMERS, 'chips', 'Profession', false, { list: 'custom:c-greprofession' }),
  def('rera', 2, CP, 'text', 'RERA registration no.'),
  def('cpName', 2, CP_CUSTOMER, 'text', 'CP name', true),
  def('cpCompany', 2, CP_CUSTOMER, 'text', 'CP company', true),
  def('cpMobile', 2, CP_CUSTOMER, 'phone', 'CP mobile', true),
  def('leadRegDate', 2, CP_CUSTOMER, 'date', 'Lead registration date'),
  def('location', 3, CUSTOMERS, 'text', 'Current residence · area', true, { list: 'sys:cities' }),
  def('residenceStatus', 3, CUSTOMERS, 'chips', 'Current residence status', true, { list: 'custom:c-greresidence' }),
  def('purpose', 3, CUSTOMERS, 'chips', 'Purpose of purchase', true, { list: 'custom:c-grepurpose' }),
  def('budget', 3, CUSTOMERS, 'chips', 'Budget', true, { list: 'sys:budgetRanges' }),
  def('possession', 3, CUSTOMERS, 'chips', 'Possession timeline', true, { list: 'custom:c-grepossession' }),
  def('loan', 3, CUSTOMERS, 'chips', 'Home loan required', true, { list: 'custom:c-greloan' }),
  def('villaType', 3, CUSTOMERS, 'chips', 'Villa type', true, { list: 'villaTypes' }),
  def('plotSize', 3, CUSTOMERS, 'chips', 'Villa / plot size', true, { list: 'custom:c-greplotsize' }),
  def('configuration', 3, CUSTOMERS, 'chips', 'Configuration', false, { list: 'sys:configs' }),
  def('facing', 3, CUSTOMERS, 'chips', 'Facing preference', false, { list: 'custom:c-grefacing' }),
  def('source', 3, DIRECT, 'chips', 'How did you hear about us?', false, { list: 'sys:sources' }),
  def('cpCategory', 3, CP, 'chips', 'CP category', true, { list: 'custom:c-grecpcategory' }),
  def('teamSize', 3, CP, 'chips', 'Team size', false, { list: 'custom:c-greteamsize' }),
  def('focus', 3, CP, 'chips', 'Focus segment', false, { list: 'custom:c-grefocus' }),
  def('empanelment', 3, CP, 'chips', 'Empanelment', true, { list: 'custom:c-greempanel' }),
  def('managedBy', 4, ALL, 'host', 'Attended by', true, { locked: true }),
  def('followUp', 4, CUSTOMERS, 'date', 'Follow-up date'),
  def('appointmentBy', 4, CP, 'host', 'Appointment booked by'),
  def('visitType', 4, CUSTOMERS, 'readonly', 'Visit type'),
  def('temperature', 4, CUSTOMERS, 'chips', 'Lead temperature', false, { list: 'sys:temperatures' }),
  def('cpStatus', 4, CP, 'chips', 'Visit status', false, { list: 'custom:c-grecpstatus' }),
  def('groupCreatedBy', 4, CP, 'host', 'WhatsApp group created by'),
  def('refreshment', 4, ALL, 'chips', 'Refreshment', false, { list: 'custom:c-grerefreshment' }),
  def('remarks', 4, ALL, 'textarea', 'Remarks'),
  def('consent', 4, ALL, 'consent', 'Visitor consent', true, { locked: true }),
]

export const FIELD_KEYS = FIELD_DEFS.map(entry => entry.key)
export const LISTED_FIELDS = FIELD_DEFS.filter(entry => entry.list).map(entry => entry.key) as GreListedField[]
const DEF_BY_KEY: Record<string, GreFieldDef> = Object.fromEntries(FIELD_DEFS.map(entry => [entry.key, entry]))

export type GreFieldSetting = { enabled: boolean; required: boolean; label: string }
export type GreCategorySetting = { enabled: boolean; label: string; hint: string }
export type GreSettings = {
  permissions: Record<GrePermissionKey, boolean>
  categories: Record<GreCategoryId, GreCategorySetting>
  fields: Record<GreFieldKey, GreFieldSetting>
  lists: Record<GreListedField, string>
  hostRoles: string[]
  texts: { consent: string; doneMessage: string }
  waOptIn: { show: boolean; label: string }
  // Seconds without a touch before the desk offers to clear an abandoned form; 0 turns it off.
  idleSeconds: number
}

export type GreSeedList = { label: string; items: string[] }
// Seeded from the original tablet script (Code_1.gs:36-56). They apply until the admin saves the CRM lists (custom lists with these fixed ids).
export const GRE_LIST_SEEDS: Record<string, GreSeedList> = {
  'c-greprofession': { label: 'GRE profession', items: ['IT / Tech Leader', 'Business Owner', 'Doctor', 'CA / Lawyer / Consultant', 'Corporate Executive', 'NRI', 'Government / PSU', 'Other'] },
  'c-greresidence': { label: 'GRE residence status', items: ['Own Apartment', 'Own Independent House', 'Own Villa', 'Rented', 'Company Accommodation', 'With Family'] },
  'c-grepurpose': { label: 'GRE purpose of purchase', items: ['Self-use · Upgrade', 'Self-use · First Home', 'Investment', 'Second / Weekend Home', 'For Parents / Family'] },
  'c-grepossession': { label: 'GRE possession timeline', items: ['Ready to Move', 'Within 6 Months', '6 – 12 Months', '12 – 24 Months', 'Flexible'] },
  'c-greplotsize': { label: 'GRE villa / plot size', items: ['30 × 50', '35 × 55', '40 × 60', 'Larger / Clubbed', 'Undecided'] },
  'c-grefacing': { label: 'GRE facing', items: ['East', 'West', 'North', 'South', 'No Preference'] },
  'c-greloan': { label: 'GRE home loan', items: ['Yes', 'No', 'Partial', 'Undecided'] },
  'c-grecpcategory': { label: 'GRE CP category', items: ['Firm', 'Individual'] },
  'c-greteamsize': { label: 'GRE CP team size', items: ['Solo', '2 – 5', '6 – 15', '15 +'] },
  'c-grefocus': { label: 'GRE CP focus segment', items: ['Luxury Villas', 'Plots', 'Apartments', 'NRI Clients', 'Commercial'] },
  'c-greempanel': { label: 'GRE CP empanelment', items: ['Already Empanelled', 'Wants to Empanel', 'Exploring'] },
  'c-grecpstatus': { label: 'GRE CP visit status', items: ['Site Familiarisation', 'Empanelment Requested', 'Visit with Client', 'Follow-up Required'] },
  'c-grerefreshment': { label: 'GRE refreshment', items: ['Masala Chai', 'Chamomile', 'Coffee', 'Water', 'None'] },
}

// Same id rule as listsLib's `own` so the seeds are valid items once the admin saves them.
export const greItemId = (label: string): string => 'c-' + label.toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(4, 'x').slice(0, 20)

export const DEFAULT_GRE: GreSettings = {
  permissions: { checkIn: true, todayList: true, returningSummary: true, cpMatch: true, photos: true, ownHistory: false, readLeads: false, readVisits: false },
  categories: {
    direct: { enabled: true, label: 'Direct Walk-in', hint: 'A visitor who has come in on their own.' },
    cpCustomer: { enabled: true, label: 'CP Customer', hint: 'A customer accompanied or registered by a channel partner.' },
    cp: { enabled: true, label: 'Channel Partner', hint: 'A partner visiting for familiarisation or empanelment.' },
  },
  fields: Object.fromEntries(FIELD_DEFS.map(entry => [entry.key, { enabled: true, required: entry.defaultRequired, label: entry.label }])) as Record<GreFieldKey, GreFieldSetting>,
  lists: Object.fromEntries(FIELD_DEFS.filter(entry => entry.list).map(entry => [entry.key, entry.list])) as Record<GreListedField, string>,
  hostRoles: ['manager', 'executive'],
  waOptIn: { show: true, label: 'I agree to receive updates about Regal Park on WhatsApp' },
  idleSeconds: 120,
  texts: {
    consent: 'I agree that the sales team may record my details and photograph for this visit, and contact me about the project by call, SMS, WhatsApp or email. My information will be used only for this purpose, and I may ask for it to be deleted at any time.',
    doneMessage: '{host} will be with you shortly.',
  },
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export const MAX_IDLE_SECONDS = 3600
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const oneLine = (value: unknown, max: number, fallback: string) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
  return text || fallback
}
const block = (value: unknown, max: number, fallback: string) => {
  const text = typeof value === 'string' ? value.trim().slice(0, max) : ''
  return text || fallback
}

export const MAX_GRE_LABEL = 60
const SYS_LISTS = ['budgetRanges', 'sources', 'configs', 'temperatures', 'cities']
const CUSTOM_REF = /^custom:c-[a-z0-9]{4,24}$/
const isListRef = (value: unknown): value is string =>
  typeof value === 'string' && (value === 'villaTypes' || CUSTOM_REF.test(value) || (value.startsWith('sys:') && SYS_LISTS.includes(value.slice(4))))
export const MAX_WA_OPT_IN_LABEL = 200
export const DESK_ROLE_ID = 'gre-desk'

export function sanitizeGre(raw: unknown): GreSettings {
  const stored = isRecord(raw) ? raw : {}
  const perms = isRecord(stored.permissions) ? stored.permissions : {}
  const cats = isRecord(stored.categories) ? stored.categories : {}
  const fields = isRecord(stored.fields) ? stored.fields : {}
  const lists = isRecord(stored.lists) ? stored.lists : {}
  const texts = isRecord(stored.texts) ? stored.texts : {}
  const waOptIn = isRecord(stored.waOptIn) ? stored.waOptIn : {}
  const roles = Array.isArray(stored.hostRoles)
    ? [...new Set(stored.hostRoles.filter((id): id is string => typeof id === 'string').map(id => id.trim().slice(0, 60)).filter(id => id && id !== DESK_ROLE_ID))].slice(0, 30)
    : []
  return {
    permissions: Object.fromEntries(GRE_PERMISSION_KEYS.map(key => [key, flag(perms[key], DEFAULT_GRE.permissions[key])])) as Record<GrePermissionKey, boolean>,
    categories: Object.fromEntries(GRE_CATEGORY_IDS.map(id => {
      const base = DEFAULT_GRE.categories[id]
      const entry = isRecord(cats[id]) ? cats[id] : {}
      return [id, { enabled: flag(entry.enabled, base.enabled), label: oneLine(entry.label, MAX_GRE_LABEL, base.label), hint: oneLine(entry.hint, 200, base.hint) }]
    })) as Record<GreCategoryId, GreCategorySetting>,
    fields: Object.fromEntries(FIELD_DEFS.map(entry => {
      const base = DEFAULT_GRE.fields[entry.key]
      const item = isRecord(fields[entry.key]) ? (fields[entry.key] as Record<string, unknown>) : {}
      const enabled = entry.locked ? true : flag(item.enabled, base.enabled)
      const required = entry.locked ? entry.defaultRequired : enabled && flag(item.required, base.required)
      return [entry.key, { enabled, required, label: oneLine(item.label, MAX_GRE_LABEL, base.label) }]
    })) as Record<GreFieldKey, GreFieldSetting>,
    lists: Object.fromEntries(LISTED_FIELDS.map(key => [key, isListRef(lists[key]) ? lists[key] : DEFAULT_GRE.lists[key]])) as Record<GreListedField, string>,
    hostRoles: roles.length ? roles : [...DEFAULT_GRE.hostRoles],
    waOptIn: { show: flag(waOptIn.show, DEFAULT_GRE.waOptIn.show), label: oneLine(waOptIn.label, MAX_WA_OPT_IN_LABEL, DEFAULT_GRE.waOptIn.label) },
    idleSeconds: Number.isInteger(stored.idleSeconds) ? Math.min(MAX_IDLE_SECONDS, Math.max(0, stored.idleSeconds as number)) : DEFAULT_GRE.idleSeconds,
    texts: { consent: block(texts.consent, 2000, DEFAULT_GRE.texts.consent), doneMessage: block(texts.doneMessage, 300, DEFAULT_GRE.texts.doneMessage) },
  }
}

// The label the desk shows: the admin's rename wins; otherwise channel partners get the partner wording the original form used.
export function fieldLabel(gre: GreSettings, key: GreFieldKey, category: GreCategoryId): string {
  const entry = DEF_BY_KEY[key]
  const label = gre.fields[key]?.label ?? entry?.label ?? key
  return category === 'cp' && entry?.cpLabel && label === entry.label ? entry.cpLabel : label
}

// Fields the desk shows for a category, in step order (admin-disabled ones left out).
export function fieldsFor(gre: GreSettings, category: GreCategoryId, step?: number): GreFieldDef[] {
  return FIELD_DEFS.filter(entry => entry.categories.includes(category) && (step === undefined || entry.step === step) && gre.fields[entry.key].enabled)
}

type ListItem = { id?: unknown; label?: unknown; active?: unknown }
export type GreListsInput = {
  custom?: Record<string, { items?: ListItem[] } | undefined>
  budgetRanges?: ListItem[]
  sources?: ListItem[]
  configs?: ListItem[]
  temperatures?: ListItem[]
  cities?: ListItem[]
}

const activeLabels = (items: unknown): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of Array.isArray(items) ? (items as ListItem[]) : []) {
    if (!isRecord(item) || item.active === false || typeof item.label !== 'string') continue
    const label = item.label.trim()
    if (label && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase())
      out.push(label)
    }
  }
  return out
}

function resolveRef(ref: string, lists: GreListsInput, villaTypes: unknown): string[] | null {
  if (ref === 'villaTypes') {
    const labels = activeLabels((Array.isArray(villaTypes) ? villaTypes : []).map(item => ({ label: isRecord(item) ? item.label : '', active: true })))
    return labels.some(label => label.toLowerCase() === 'undecided') ? labels : [...labels, 'Undecided']
  }
  if (ref.startsWith('sys:')) return activeLabels((lists as Record<string, unknown>)[ref.slice(4)])
  const id = ref.slice(7)
  const stored = lists.custom?.[id]
  if (stored) return activeLabels(stored.items)
  const seed = GRE_LIST_SEEDS[id]
  return seed ? seed.items.slice() : null
}

// Active labels per listed field. A custom list the admin has not saved falls back to its seed; one with no seed falls back to the field's default list.
export function resolveGreOptions(gre: GreSettings, lists: GreListsInput | null | undefined, villaTypes: unknown): Record<GreListedField, string[]> {
  const source = isRecord(lists) ? (lists as GreListsInput) : {}
  return Object.fromEntries(LISTED_FIELDS.map(key => {
    const options = resolveRef(gre.lists[key], source, villaTypes) ?? resolveRef(DEFAULT_GRE.lists[key], source, villaTypes) ?? []
    return [key, options]
  })) as Record<GreListedField, string[]>
}

export type GreHost = { email: string; name: string }

// Active or Invited people (access document, same shape staffEmails reads) whose role is one of hostRoles; the desk role is never a host.
export function hostsFrom(accessDoc: unknown, hostRoles: string[]): GreHost[] {
  const data = isRecord(accessDoc) && isRecord(accessDoc.doc) ? accessDoc.doc : null
  if (!data) return []
  const wanted = new Set(hostRoles.filter(id => id !== DESK_ROLE_ID))
  const lower = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
  const removed = new Set(Array.isArray(data.removed) ? data.removed.map(lower) : [])
  const overrides = isRecord(data.overrides) ? data.overrides : {}
  const seen = new Set<string>()
  const hosts: GreHost[] = []
  for (const user of Array.isArray(data.users) ? data.users : []) {
    if (!isRecord(user)) continue
    const email = lower(user.email)
    const name = typeof user.name === 'string' ? user.name.trim() : ''
    if (!email || !name || removed.has(email) || seen.has(email)) continue
    const override = isRecord(overrides[email]) ? (overrides[email] as Record<string, unknown>) : {}
    const status = (typeof override.status === 'string' && override.status) || user.status
    const role = (typeof override.roleId === 'string' && override.roleId) || user.roleId
    if ((status !== 'Active' && status !== 'Invited') || typeof role !== 'string' || !wanted.has(role)) continue
    seen.add(email)
    hosts.push({ email, name })
  }
  return hosts.sort((a, b) => a.name.localeCompare(b.name))
}
