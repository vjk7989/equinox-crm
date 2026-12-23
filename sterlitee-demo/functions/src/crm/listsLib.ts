// Admin-editable option lists (sources, projects, stages, statuses, ...). Pure and import-free so the client, the rules tests and the
// functions can all share it. Ids never change: built-in ("system") items keep their legacy string id and can be renamed or hidden but not
// removed; items the admin adds get a generated `c-xxxx` id. Hidden means `active: false`; nothing is ever deleted.
export type ConfigItem = { id: string; label: string; active: boolean; color?: string; system?: boolean }
// unitStatus: the status the deal's villa takes when the deal reaches this stage; '' leaves the villa as it is. closed: the deal is finished (no more approvals or changes).
export type DealStageItem = ConfigItem & { countsAsBooking: boolean; unitStatus: string; closed?: boolean }
export type UnitStatusItem = ConfigItem & { bookable: boolean; locked: boolean; available: boolean; tile: boolean; blocked?: boolean }
export type KycDocItem = ConfigItem & { mandatory: boolean; buyerTypes: string[] }
export type ChargeTypeItem = ConfigItem & { taxable: boolean }
export type WarrantyItem = ConfigItem & { months: number }
export type ServiceCategoryItem = ConfigItem & { slaHours: number; kind: 'complaint' | 'defect'; escalateTo: string }
export type ServiceStatusItem = ConfigItem & { closed: boolean }
export type VisitState = 'open' | 'done' | 'cancelled'
export type VisitStatusItem = ConfigItem & { state: VisitState; removeEvent: boolean }

// Admin-created lists. Every item is the admin's own (never `system`), so items can be deleted; select fields point at a list by its id.
export const LIST_MODULES = ['leads', 'deals', 'inventory', 'visits', 'collections', 'general'] as const
export type ListModule = (typeof LIST_MODULES)[number]
export type CustomList = { label: string; module: ListModule; items: ConfigItem[] }
export const MAX_CUSTOM_LISTS = 40

export type Lists = {
  custom: Record<string, CustomList>
  sources: ConfigItem[]
  configs: ConfigItem[]
  projects: ConfigItem[]
  temperatures: ConfigItem[]
  dealStages: DealStageItem[]
  bookingStage: string // the stage a deal moves to when a unit is booked
  unitStatuses: UnitStatusItem[]
  visitStatuses: VisitStatusItem[]
  paymentModes: ConfigItem[]
  milestones: ConfigItem[]
  cities: ConfigItem[]
  budgetRanges: ConfigItem[]
  channelPartners: ConfigItem[]
  taskKinds: ConfigItem[]
  taskStatuses: ConfigItem[]
  // The order is the sort order, highest last.
  taskPriorities: ConfigItem[]
  leadTags: ConfigItem[]
  unitTags: ConfigItem[]
  dealTags: ConfigItem[]
  customerTags: ConfigItem[]
  agreementStatuses: ConfigItem[]
  registrationStatuses: ConfigItem[]
  constructionStatuses: ConfigItem[]
  restrictionTypes: ConfigItem[]
  ownerParties: ConfigItem[]
  buyerTypes: ConfigItem[]
  kycDocs: KycDocItem[]
  chargeTypes: ChargeTypeItem[]
  loanSteps: ConfigItem[]
  registrationSteps: ConfigItem[]
  handoverItems: ConfigItem[]
  warranties: WarrantyItem[]
  serviceCategories: ServiceCategoryItem[]
  serviceStatuses: ServiceStatusItem[]
  entityKinds: ConfigItem[]
  projectTypes: ConfigItem[]
  departments: ConfigItem[]
  expenseHeads: ConfigItem[]
  vendorKinds: ConfigItem[]
}

export type ListName = Exclude<keyof Lists, 'bookingStage' | 'custom'>

export const CUSTOM_ID = /^c-[a-z0-9]{4,24}$/
export const COLOR_NAMES = ['blue', 'purple', 'orange', 'turquoise', 'yellow', 'green', 'red', 'pink', 'gray'] as const
export const MAX_ITEMS = 50
// Empanelled channel partners run well past the usual cap.
export const maxItemsOf = (name: string): number => (name === 'channelPartners' ? 500 : MAX_ITEMS)
export const MAX_LABEL = 60
// A unit booked from a deal always moves to this status; it is fixed in code.
export const BOOKED_UNIT_STATUS = 'Booked'

const DEAL_UNIT_STATUS: Record<string, string> = { 'Token Paid': 'Booked', Agreement: 'Booked', Registration: 'Sold', Possession: 'Sold' }

const system = (id: string): ConfigItem => ({ id, label: id, active: true, system: true })
// Finance lists are client data: seeded once, then the admin owns them (no system marker).
const seed = (...ids: string[]): ConfigItem[] => ids.map(id => ({ id, label: id, active: true }))
const plain = (...ids: string[]): ConfigItem[] => ids.map(system)

const colored = (...entries: [string, string][]): ConfigItem[] => entries.map(([id, color]) => ({ ...system(id), color }))

const own = (...labels: string[]): ConfigItem[] => labels.map(label => ({ id: 'c-' + label.toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(4, 'x').slice(0, 20), label, active: true }))

const defaultLists = (): Lists => ({
  // Seed lists for the lead profile; they apply only while the document has no `custom` key, and admin can edit or delete them.
  custom: {
    'c-lossreasons': { label: 'Loss reasons', module: 'leads', items: own('Budget too high', 'Location', 'Bought elsewhere', 'Not interested', 'Unreachable') },
    'c-competitors': { label: 'Competitors', module: 'leads', items: [] },
    'c-fundingsources': { label: 'Funding sources', module: 'leads', items: own('Self', 'Home loan', 'Mixed') },
    'c-purchasetimelines': { label: 'Purchase timelines', module: 'leads', items: own('0-3 months', '3-6 months', '6-12 months', '12+ months') },
  },
  sources: plain('Walk-in', 'IVR', 'Meta', 'Meta Lead Ad', 'Instagram Lead Ad', 'Google Ads', 'Website', 'Channel Partner'),
  configs: plain('1BHK', '2BHK', '3BHK', '4BHK', 'Villa', 'Plot'),
  projects: plain('Sterlitee Regal Park', 'Sterlitee Heights', 'Sterlitee Greens', 'Sterlitee Business Bay'),
  temperatures: plain('Hot', 'Warm', 'Cold'),
  dealStages: ['Enquiry', 'Site Visit', 'Negotiation', 'Token Paid', 'Agreement', 'Registration', 'Possession'].map(id => ({ ...system(id), countsAsBooking: ['Token Paid', 'Agreement', 'Registration', 'Possession'].includes(id), unitStatus: DEAL_UNIT_STATUS[id] ?? '', closed: id === 'Possession' })),
  bookingStage: 'Token Paid',
  unitStatuses: [
    { ...system('Available'), bookable: true, locked: false, available: true, tile: true, blocked: false },
    { ...system('Hold'), bookable: true, locked: false, available: false, tile: true, blocked: true },
    { ...system('Booked'), bookable: false, locked: true, available: false, tile: true, blocked: false },
    { ...system('Sold'), bookable: false, locked: true, available: false, tile: true, blocked: false },
    { ...system('Not released'), bookable: false, locked: false, available: false, tile: false, blocked: false },
  ],
  visitStatuses: [
    { ...system('Scheduled'), state: 'open', removeEvent: false },
    { ...system('Completed'), state: 'done', removeEvent: false },
    { ...system('No-show'), state: 'cancelled', removeEvent: false },
    { ...system('Rescheduled'), state: 'open', removeEvent: false },
    { ...system('Cancelled'), state: 'cancelled', removeEvent: true },
  ],
  paymentModes: plain('NEFT', 'RTGS', 'Cheque', 'UPI', 'Cash', 'Card', 'TDS (26QB)'),
  milestones: plain('Booking amount', 'On agreement', 'Plinth', 'Slab 1', 'Slab 2', 'Slab 3', 'Slab 4', 'Possession'),
  cities: plain('Electronic City', 'Bengaluru', 'Hosur', 'Sarjapur', 'Attibele', 'Chandapura', 'HSR Layout', 'Bommanahalli', 'Other'),
  budgetRanges: plain('Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+'),
  channelPartners: plain(),
  taskKinds: plain('call', 'meeting', 'task'),
  taskStatuses: plain('Open', 'Done', 'Cancelled'),
  taskPriorities: plain('low', 'normal', 'high', 'urgent'),
  leadTags: plain(),
  unitTags: plain(),
  dealTags: plain(),
  customerTags: plain(),
  agreementStatuses: colored(['Not started', 'gray'], ['Drafted', 'yellow'], ['Signed', 'green']),
  registrationStatuses: colored(['Not started', 'gray'], ['In progress', 'yellow'], ['Registered', 'green']),
  constructionStatuses: colored(['Not started', 'gray'], ['In progress', 'orange'], ['Completed', 'green']),
  restrictionTypes: colored(['Legal hold', 'red'], ['Lien', 'orange'], ['Dispute', 'purple'], ['Not released for sale', 'gray']),
  ownerParties: colored(['Developer', 'blue'], ['Landowner', 'turquoise']),
  buyerTypes: plain('Individual', 'Joint', 'NRI', 'Company', 'HUF'),
  kycDocs: [
    ['PAN', true, []],
    ['Aadhaar', true, ['Individual', 'Joint', 'HUF']],
    ['Passport', true, ['NRI']],
    ['Address proof', true, []],
    ['Photo', false, []],
    ['Company registration', true, ['Company']],
  ].map(([id, mandatory, buyerTypes]) => ({ ...system(id as string), mandatory: mandatory as boolean, buyerTypes: buyerTypes as string[] })),
  chargeTypes: [['Registration', false], ['Maintenance deposit', true], ['Legal', true], ['Other', true]].map(([id, taxable]) => ({ ...system(id as string), taxable: taxable as boolean })),
  loanSteps: plain('Applied', 'Sanctioned', 'Documents submitted', 'Disbursed'),
  registrationSteps: plain('Stamp duty paid', 'Slot booked', 'Registered'),
  handoverItems: plain('Final inspection', 'Snag list cleared', 'Keys handed over', 'Possession letter signed'),
  warranties: [['Structure', 60], ['Waterproofing', 60], ['Fittings', 12]].map(([id, months]) => ({ ...system(id as string), months: months as number })),
  serviceCategories: [['Plumbing', 48, 'complaint'], ['Electrical', 48, 'complaint'], ['Structural defect', 72, 'defect']].map(([id, slaHours, kind]) => ({ ...system(id as string), slaHours: slaHours as number, kind: kind as 'complaint' | 'defect', escalateTo: '' })),
  serviceStatuses: [['Open', false], ['In progress', false], ['Resolved', true], ['Closed', true]].map(([id, closed]) => ({ ...system(id as string), closed: closed as boolean })),
  entityKinds: plain('LLP', 'Private limited', 'Partnership', 'Proprietorship'),
  projectTypes: plain('Villas', 'Plots', 'Apartments'),
  // Departments are the questionnaire's finance.departments options; heads and vendor kinds are starting points the admin edits.
  departments: seed('Sales', 'Marketing', 'Construction', 'Procurement', 'HR', 'Legal', 'Accounts', 'Administration'),
  expenseHeads: seed('Materials', 'Labour', 'Contractor', 'Professional fees', 'Approvals and statutory', 'Marketing', 'Salaries', 'Office and utilities', 'Other'),
  vendorKinds: seed('Contractor', 'Material supplier', 'Consultant', 'Service provider', 'Landowner', 'Other'),
})

const deepFreeze = <TValue>(value: TValue): TValue => {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

// Read-only reference copy; use freshDefaultLists() when you need a list you can change.
export const DEFAULT_LISTS: Lists = deepFreeze(defaultLists())
export const freshDefaultLists = defaultLists

// Lists the admin may leave with every item hidden (or empty); the rest always keep one item active.
const SEEDED_LISTS: ListName[] = ['departments', 'expenseHeads', 'vendorKinds']
const OPTIONAL_LISTS: ListName[] = [...SEEDED_LISTS, 'channelPartners', 'leadTags', 'unitTags', 'dealTags', 'customerTags']

// Items other code depends on stay visible whatever the admin does.
const REQUIRED_ACTIVE: Partial<Record<ListName, string[]>> = {
  sources: ['Google Ads', 'Website'],
  dealStages: ['Enquiry'],
  unitStatuses: ['Available', BOOKED_UNIT_STATUS],
  visitStatuses: ['Scheduled', 'Cancelled'],
  taskStatuses: ['Open', 'Done', 'Cancelled'],
}

const LIST_NAMES: ListName[] = ['sources', 'configs', 'projects', 'temperatures', 'dealStages', 'unitStatuses', 'visitStatuses', 'paymentModes', 'milestones', 'cities', 'budgetRanges', 'channelPartners', 'taskKinds', 'taskStatuses', 'taskPriorities', 'leadTags', 'unitTags', 'dealTags', 'customerTags', 'agreementStatuses', 'registrationStatuses', 'constructionStatuses', 'restrictionTypes', 'ownerParties', 'buyerTypes', 'kycDocs', 'chargeTypes', 'loanSteps', 'registrationSteps', 'handoverItems', 'warranties', 'serviceCategories', 'serviceStatuses', 'entityKinds', 'projectTypes', 'departments', 'expenseHeads', 'vendorKinds']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const colorOr = (value: unknown): string | undefined => (typeof value === 'string' && (COLOR_NAMES as readonly string[]).includes(value) ? value : undefined)

type Flags<TItem extends ConfigItem> = (stored: Record<string, unknown>, base: TItem | undefined) => Omit<TItem, keyof ConfigItem>

const count = (value: unknown, fallback: number, max: number) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, Math.round(value))) : fallback)

const FLAGS: { dealStages: Flags<DealStageItem>; unitStatuses: Flags<UnitStatusItem>; visitStatuses: Flags<VisitStatusItem>; kycDocs: Flags<KycDocItem>; chargeTypes: Flags<ChargeTypeItem>; warranties: Flags<WarrantyItem>; serviceCategories: Flags<ServiceCategoryItem>; serviceStatuses: Flags<ServiceStatusItem> } = {
  kycDocs: (stored, base) => ({ mandatory: flag(stored.mandatory, base?.mandatory ?? false), buyerTypes: Array.isArray(stored.buyerTypes) ? stored.buyerTypes.filter((id): id is string => typeof id === 'string').slice(0, MAX_ITEMS) : base?.buyerTypes ?? [] }),
  chargeTypes: (stored, base) => ({ taxable: flag(stored.taxable, base?.taxable ?? true) }),
  warranties: (stored, base) => ({ months: count(stored.months, base?.months ?? 12, 600) }),
  serviceCategories: (stored, base) => ({ slaHours: count(stored.slaHours, base?.slaHours ?? 48, 8760), kind: stored.kind === 'complaint' || stored.kind === 'defect' ? stored.kind : base?.kind ?? 'complaint', escalateTo: typeof stored.escalateTo === 'string' ? clean(stored.escalateTo, 120) : base?.escalateTo ?? '' }),
  serviceStatuses: (stored, base) => ({ closed: flag(stored.closed, base?.closed ?? false) }),
  dealStages: (stored, base) => ({ countsAsBooking: flag(stored.countsAsBooking, base?.countsAsBooking ?? false), unitStatus: typeof stored.unitStatus === 'string' ? stored.unitStatus : base?.unitStatus ?? '', closed: flag(stored.closed, base?.closed ?? false) }),
  unitStatuses: (stored, base) => ({ bookable: flag(stored.bookable, base?.bookable ?? false), locked: flag(stored.locked, base?.locked ?? false), available: flag(stored.available, base?.available ?? false), tile: flag(stored.tile, base?.tile ?? false), blocked: flag(stored.blocked, base?.blocked ?? false) }),
  visitStatuses: (stored, base) => ({
    state: stored.state === 'open' || stored.state === 'done' || stored.state === 'cancelled' ? stored.state : base?.state ?? 'open',
    removeEvent: flag(stored.removeEvent, base?.removeEvent ?? false),
  }),
}

function sanitizeList<TItem extends ConfigItem>(name: ListName, raw: unknown, defaults: TItem[], keepAllHidden = false): TItem[] {
  const stored = Array.isArray(raw) ? raw.filter(isRecord) : []
  const flags = (FLAGS as unknown as Record<string, Flags<TItem> | undefined>)[name]
  const byDefault = new Map(defaults.map(item => [item.id, item]))
  const seeded = SEEDED_LISTS.includes(name)
  const seen = new Set<string>()
  const result: TItem[] = []
  const key = (label: string) => label.toLowerCase()
  // Compared before the length cut, so long names that differ only past the limit are not treated as repeats.
  const full = (entry: Record<string, unknown>) => clean(entry.label, Infinity)
  // An added item whose name repeats another is dropped; a built-in item's name always wins.
  const taken = new Set<string>()
  for (const base of seeded ? [] : defaults) {
    const entry = stored.find(item => item.id === base.id)
    taken.add(key((entry && full(entry)) || base.label))
  }
  for (const entry of stored) {
    const id = typeof entry.id === 'string' ? entry.id : ''
    const base = byDefault.get(id)
    if (seen.has(id) || (!base && !CUSTOM_ID.test(id)) || result.length >= maxItemsOf(name)) continue
    const label = clean(entry.label, MAX_LABEL) || base?.label || ''
    if (!label) continue
    if (!base) {
      const name = key(full(entry))
      if (taken.has(name)) continue
      taken.add(name)
    }
    seen.add(id)
    const color = colorOr(entry.color)
    result.push({ id, label, active: flag(entry.active, true), ...(color ? { color } : {}), ...(base && !seeded ? { system: true } : {}), ...(flags ? flags(entry, base) : {}) } as TItem)
  }
  // Built-in items are never removed: any the stored list lacks come back at the end with their defaults.
  // A seeded list comes back whole only while the stored value is not a list; after that the admin's removals stand.
  for (const base of defaults) if (!seen.has(base.id) && (!seeded || !Array.isArray(raw))) result.push({ ...base })
  // However many custom items were stored, the final list never exceeds the cap: extra custom items go, built-ins never do.
  for (let index = result.length - 1; index >= 0 && result.length > maxItemsOf(name); index--) if (!byDefault.has(result[index].id)) result.splice(index, 1)
  for (const id of REQUIRED_ACTIVE[name] ?? []) {
    const item = result.find(entry => entry.id === id)
    if (item) item.active = true
  }
  if (!keepAllHidden && !OPTIONAL_LISTS.includes(name) && !result.some(item => item.active) && result[0]) result[0].active = true
  return result
}

export function sanitizeCustomLists(raw: unknown, fallback: Record<string, CustomList>): Record<string, CustomList> {
  // Seeds only while the key is absent; a damaged value means the admin's set is empty, so deleted lists never come back.
  if (raw === undefined) return fallback
  if (!isRecord(raw)) return {}
  const result: Record<string, CustomList> = {}
  for (const [id, entry] of Object.entries(raw)) {
    if (!CUSTOM_ID.test(id) || !isRecord(entry) || Object.keys(result).length >= MAX_CUSTOM_LISTS) continue
    const label = clean(entry.label, MAX_LABEL)
    if (!label) continue
    const module = LIST_MODULES.find(name => name === entry.module) ?? 'general'
    // No defaults here: these items are all the admin's, so sanitizeList only keeps well-formed ones.
    result[id] = { label, module, items: sanitizeList<ConfigItem>('sources', entry.items, [], true).filter(item => CUSTOM_ID.test(item.id)) }
  }
  return result
}

// Anything missing or invalid falls back to today's lists, so a damaged document can never break the CRM.
export function sanitizeLists(raw: unknown): Lists {
  const stored = isRecord(raw) ? raw : {}
  const defaults = defaultLists()
  const lists = Object.fromEntries(LIST_NAMES.map(name => [name, sanitizeList(name, stored[name], defaults[name] as ConfigItem[])])) as unknown as Lists
  // A stage can only set a status that exists in the unit statuses list.
  const unitStatusIds = new Set(lists.unitStatuses.map(status => status.id))
  for (const stage of lists.dealStages) if (!unitStatusIds.has(stage.unitStatus)) stage.unitStatus = ''
  // Exactly one booking stage, and it has to be a real stage that counts as a booking.
  const requested = typeof stored.bookingStage === 'string' ? stored.bookingStage : defaults.bookingStage
  lists.custom = sanitizeCustomLists(stored.custom, defaults.custom)
  lists.bookingStage = lists.dealStages.some(stage => stage.id === requested) ? requested : defaults.bookingStage
  const booking = lists.dealStages.find(stage => stage.id === lists.bookingStage)
  if (booking) {
    booking.countsAsBooking = true
    booking.active = true
  }
  return lists
}

const LIST_TITLES: Record<ListName, string> = { sources: 'Lead sources', configs: 'Configurations', projects: 'Projects', temperatures: 'Temperatures', dealStages: 'Deal stages', unitStatuses: 'Unit statuses', visitStatuses: 'Visit statuses', paymentModes: 'Payment modes', milestones: 'Milestones', cities: 'Cities and areas', budgetRanges: 'Budget ranges', channelPartners: 'Channel partners', taskKinds: 'Task types', taskStatuses: 'Task statuses', taskPriorities: 'Task priorities', leadTags: 'Lead tags', unitTags: 'Villa tags', dealTags: 'Deal tags', customerTags: 'Customer tags', agreementStatuses: 'Agreement statuses', registrationStatuses: 'Registration statuses', constructionStatuses: 'Construction statuses', restrictionTypes: 'Restriction types', ownerParties: 'Owner parties', buyerTypes: 'Buyer types', kycDocs: 'KYC documents', chargeTypes: 'Charge types', loanSteps: 'Loan steps', registrationSteps: 'Registration steps', handoverItems: 'Handover items', warranties: 'Warranties', serviceCategories: 'Service categories', serviceStatuses: 'Service statuses', entityKinds: 'Entity kinds', projectTypes: 'Project types', departments: 'Departments', expenseHeads: 'Expense heads', vendorKinds: 'Vendor kinds' }

// Every list a dropdown field can point at: the built-in ones by name, the admin's by id.
export const selectableLists = (lists: Lists): { id: string; label: string }[] => [
  ...(Object.keys(LIST_TITLES) as ListName[]).map(id => ({ id, label: LIST_TITLES[id] })),
  ...Object.entries(lists.custom).map(([id, list]) => ({ id, label: list.label })),
]

export const itemOf = <TItem extends ConfigItem>(items: readonly TItem[], id: string): TItem | undefined => items.find(item => item.id === id)

// Labels and colours come from the list; an id the list does not know (an old record) shows as itself.
export const labelOf = (items: readonly ConfigItem[], id: string): string => itemOf(items, id)?.label ?? id
export const colorOf = (items: readonly ConfigItem[], id: string): string | undefined => itemOf(items, id)?.color
export const activeItems = <TItem extends ConfigItem>(items: readonly TItem[]): TItem[] => items.filter(item => item.active)
export const idsWhere = <TItem extends ConfigItem>(items: readonly TItem[], test: (item: TItem) => boolean): string[] => items.filter(test).map(item => item.id)

// Record sanitizers cannot see the settings document, so they accept every built-in id plus any well-formed custom id.
export const acceptsId = (defaultIds: readonly string[], id: string): boolean => defaultIds.includes(id) || CUSTOM_ID.test(id)

export function newCustomId(taken: Iterable<string> = [], random: () => number = Math.random): string {
  const used = new Set(taken)
  const make = () => 'c-' + Array.from({ length: 6 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(random() * 36)]).join('')
  for (let attempt = 0; attempt < 50; attempt++) {
    const id = make()
    if (!used.has(id)) return id
  }
  // A stuck random source still has to produce an unused id.
  for (let counter = 0; ; counter++) {
    const id = `c-${Date.now().toString(36).slice(-6)}${counter.toString(36)}`.slice(0, 26)
    if (!used.has(id)) return id
  }
}

// The name shown for a payment row. A charge is named as the admin labels its type now; the id only once the type is removed.
export function paymentName(row: object, chargeTypes: readonly { id: string; label: string }[]): string {
  const { kind, chargeType, milestone } = row as { kind?: unknown; chargeType?: unknown; milestone?: unknown }
  if (kind !== 'charge') return String(milestone ?? '')
  const id = String(chargeType ?? milestone ?? '')
  return chargeTypes.find(item => item.id === id)?.label ?? id
}
