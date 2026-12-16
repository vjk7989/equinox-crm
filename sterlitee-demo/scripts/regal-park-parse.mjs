// Pure parsing of the Regal Park workbook into CRM documents. No I/O: the caller supplies sheet matrices.
import { createHash } from 'node:crypto'
import defaults from '../src/crm/leadSettingsDefaults.json' with { type: 'json' }

export const PROJECT = 'Sterlitee Regal Park'
export const STATUS_IDS = new Set(defaults.statuses.map(status => status.id))
const SOURCE_PRECEDENCE = ['Channel Partner', 'Walk-in', 'IVR', 'Meta']
const EMP_RANK = { Applied: 0, 'Under review': 1, Empanelled: 2 }

const sha1 = text => createHash('sha1').update(text).digest('hex')
export const stableId = (prefix, ...parts) => `${prefix}-${sha1(parts.join('|')).slice(0, 10)}`
const text = value => (value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim())
const squash = value => text(value).toLowerCase()

// Statuses rank by group order, then position, so Sales outranks Pre-sales.
const STATUS_RANK = new Map(
  [...defaults.statuses].sort((a, b) => defaults.groups.indexOf(a.group) - defaults.groups.indexOf(b.group)).map((status, index) => [status.id, index]),
)
const rankOf = id => STATUS_RANK.get(id) ?? -1

export function cellToPlain(cell) {
  if (cell === null || cell === undefined) return null
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? null : cell.toISOString().slice(0, 10)
  if (typeof cell === 'object') {
    if ('error' in cell) return null
    if ('result' in cell) return cellToPlain(cell.result)
    if (Array.isArray(cell.richText)) return text(cell.richText.map(part => part.text).join('')) || null
    if ('text' in cell) return cellToPlain(cell.text)
    return null
  }
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  return text(cell) || null
}

// Header keys are lower-cased and whitespace-collapsed; headerRow lets IVR use row 2.
export function rowsFromMatrix(matrix, headerRow = 0) {
  const header = (matrix[headerRow] ?? []).map(cell => squash(cellToPlain(cell)))
  const rows = []
  for (let index = headerRow + 1; index < matrix.length; index++) {
    const cells = matrix[index].map(cellToPlain)
    if (cells.every(cell => cell === null)) continue
    if (header[0] && squash(cells[0]) === header[0]) continue
    const row = { _row: index + 1 }
    header.forEach((key, column) => {
      if (key && !(key in row) && cells[column] !== undefined && cells[column] !== null) row[key] = cells[column]
    })
    rows.push(row)
  }
  return rows
}

const get = (row, ...keys) => {
  for (const key of keys) {
    if (key.endsWith('*')) {
      const found = Object.keys(row).find(name => name.startsWith(key.slice(0, -1)))
      if (found) return row[found]
    } else if (row[key] !== undefined) return row[key]
  }
  return undefined
}

export function normalisePhone(value) {
  const raw = typeof value === 'number' ? String(Math.round(value)) : text(value).replace(/\.0+$/, '')
  let digits = raw.replace(/\D/g, '')
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return { phone: digits, valid: /^[6-9]\d{9}$/.test(digits) }
}

const iso = (y, m, d) => {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCMonth() === m - 1 ? date.toISOString().slice(0, 10) : null
}

// Handles Dates, Excel serials, ISO strings and typo'd d/m/y ('13/11/0226', '13/12//2026').
export function parseSheetDate(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  if (typeof value === 'number') return value > 20000 && value < 80000 ? new Date(Math.round((value - 25569) * 86400000)).toISOString().slice(0, 10) : null
  const raw = text(value)
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (isoMatch) return iso(+isoMatch[1], +isoMatch[2], +isoMatch[3])
  const parts = /^(\d{1,2})[\s/.-]+(\d{1,2})[\s/.-]+(\d{1,4})$/.exec(raw)
  if (!parts) return null
  const yearText = parts[3]
  let year = +yearText
  if (yearText.length === 2) year += 2000
  else if (yearText.length === 4 && yearText.startsWith('02')) {
    // '0226' is a typo for 2026; only accept the near-term fix
    year = 2000 + (year % 100)
    if (year < 2023 || year > 2027) return null
  } else if (yearText.length !== 4) return null
  return iso(year, +parts[2], +parts[1])
}

// Lower bound of the budget in rupees. Unitless: <=20 crore, 21-999 lakh, else rupees.
export function parseBudget(value) {
  const raw = text(value)
  if (!raw) return { rupees: undefined, raw }
  const source = raw.replace(/[,₹]/g, '').replace(/_/g, ' ')
  const matches = [...source.matchAll(/(\d+(?:\.\d+)?)\s*(cr(?:ore)?s?|l(?:ac|akh)?s?)?\b/gi)]
  if (!matches.length) return { rupees: undefined, raw }
  const unit = matches.map(match => match[2]?.toLowerCase()).find(Boolean)
  const number = parseFloat(matches[0][1])
  let rupees
  if (unit?.startsWith('c')) rupees = number * 1e7
  else if (unit) rupees = number * 1e5
  else rupees = number <= 20 ? number * 1e7 : number < 1000 ? number * 1e5 : number
  return { rupees: Math.round(rupees), raw }
}

// Order matters: negatives are tested before "interested".
const OUTCOMES = [
  ['pre-not-interested', /not\s*int[a-z]*|no more int|dropped|window shopping|already purchased|not looking|budget issue/],
  ['pre-false-enquiry', /false|wrong|invalid|fake|unqualified|not proper/],
  ['pre-rnr', /\brnr\b|ringing|no answer|not (attending|responding|responsing|picking)|not responsing/],
  ['pre-not-reachable', /sw(?:itch|ich|ith|ift)(?:ed)? ?off|dis?c?on+ec|busy|not reachable|out of (service|coverage)|not connecting/],
  ['pre-callback', /call\s*(me |us )?back|call (us |me )?later|will call|call in|later/],
  ['pre-interested', /\bint[a-z]*sted|wants to share|ready for discussion/],
]
export function mapCallOutcome(value) {
  const raw = squash(value)
  return raw ? OUTCOMES.find(([, pattern]) => pattern.test(raw))?.[0] : undefined
}

export function mapTemperature(value) {
  const raw = squash(value)
  return /\bhot\b/.test(raw) ? 'Hot' : /\bwarm\b/.test(raw) ? 'Warm' : /\bcold\b/.test(raw) ? 'Cold' : undefined
}

export function mapSource(value) {
  const raw = squash(value)
  if (/walk/.test(raw)) return 'Walk-in'
  if (/ivr/.test(raw)) return 'IVR'
  if (/meta|facebook|instagram|\bfb\b|\big\b/.test(raw)) return 'Meta'
  if (/\bcp\b|channel|partner/.test(raw)) return 'Channel Partner'
  return undefined
}

// Unmatched or ambiguous text gives undefined; the caller keeps the raw text as a remark.
export function mapConfig(value) {
  const raw = squash(value)
  if (!raw) return undefined
  const bhk = new Set([...raw.matchAll(/(\d)\s*bhk/g)].map(match => match[1]))
  if (bhk.size === 1) return ['1', '2', '3', '4'].includes([...bhk][0]) ? `${[...bhk][0]}BHK` : undefined
  if (bhk.size > 1) return undefined
  if (/villa/.test(raw)) return 'Villa'
  if (/\bplot\b/.test(raw)) return 'Plot'
  return undefined
}

const NAME_ALIASES = { Nishant: 'Nishanth' }

// Staff names are typed inconsistently; one canonical form keeps filters and assignment usable.
export function normaliseExecName(value) {
  if (/\(\s*cp\s*\)/i.test(text(value))) return ''
  const first = text(value).split(/[/&,]/)[0].trim()
  const name = text(first.replace(/\s+(sir|madam|mam)$/i, ''))
    .split(' ')
    .filter(Boolean)
    .map(word => word[0].toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
  return name === 'Cp' ? '' : (NAME_ALIASES[name] ?? name)
}

const phoneOf = value => normalisePhone(value)
const stampOf = (date, fallback) => `${date ?? fallback}T00:00:00.000Z`

// Sales-stage leads that turn out dead become Lost; otherwise the first mapped outcome wins.
function statusFor(base, ...texts) {
  const outcome = texts.map(mapCallOutcome).find(Boolean)
  if (base.startsWith('sm-')) return outcome === 'pre-not-interested' || outcome === 'pre-false-enquiry' ? 'sm-lost' : base
  return outcome ?? base
}

function candidate(sheet, row, fields, remarks, now) {
  const { phone, valid } = phoneOf(fields.phone)
  const alt = fields.altPhone === undefined ? undefined : phoneOf(fields.altPhone)
  const date = parseSheetDate(fields.date)
  const config = mapConfig(fields.config) ?? mapConfig(fields.propertyType)
  const budget = parseBudget(fields.budget)
  const notes = [...remarks]
  if (fields.config && !mapConfig(fields.config)) notes.push({ label: 'Configuration', text: text(fields.config) })
  if (fields.budget && budget.rupees === undefined) notes.push({ label: 'Budget', text: budget.raw })
  const lead = {
    name: text(fields.name),
    phone,
    email: text(fields.email).toLowerCase(),
    source: fields.source,
    budget: budget.rupees ?? 0,
    config: config ?? '',
    project: PROJECT,
    status: fields.status,
    exec: normaliseExecName(fields.exec),
    city: text(fields.city),
    created: stampOf(date, now),
    temperature: mapTemperature(fields.temperature),
    altPhone: alt?.valid ? alt.phone : undefined,
    followUpDate: parseSheetDate(fields.followUp) ?? undefined,
    revisitDate: parseSheetDate(fields.revisit) ?? undefined,
    calledBy: normaliseExecName(fields.calledBy) || undefined,
    visitHandledBy: normaliseExecName(fields.visitHandledBy) || undefined,
    partner: text(fields.partner) || undefined,
    cpName: text(fields.cpName) || undefined,
    cpPhone: fields.cpPhone === undefined || !phoneOf(fields.cpPhone).valid ? undefined : phoneOf(fields.cpPhone).phone,
  }
  return {
    key: valid ? `phone:${phone}` : `row:${sheet}:${row._row}`,
    valid,
    sheet,
    date: date ?? '',
    lead,
    remarks: notes.filter(note => note.text).map(note => ({ sheet, date: date ?? '', text: note.label ? `${note.label}: ${note.text}` : note.text })),
  }
}

const keep = candidates => candidates.filter(item => item.lead.name || item.lead.phone)
const remark = (label, value) => ({ label, text: text(value) })

export function buildDirectWalkins(rows, now) {
  return keep(rows.map(row => {
    const revisit = /revisit/i.test(text(get(row, 'lead_status')))
    return candidate('Direct Walk IN', row, {
      date: get(row, 'date'), name: get(row, 'name'), phone: get(row, 'mobile'), altPhone: get(row, 'alt number'), email: get(row, 'mail'),
      budget: get(row, 'budget'), city: get(row, 'location'), source: 'Walk-in', followUp: get(row, 'follow-up date'), revisit: get(row, 'revisit date'),
      calledBy: get(row, 'called by'), visitHandledBy: get(row, 'visit handled'), exec: get(row, 'visit handled'),
      status: statusFor(revisit ? 'sm-revisit-done' : 'sm-fresh-visit-done', get(row, 'remarks 1'), get(row, 'remarks')),
    }, [remark('', get(row, 'remarks 1')), remark('Call', get(row, 'remarks'))], now)
  }))
}

export function buildIvrCalls(rows, now) {
  return keep(rows.map(row => candidate('IVR Calls', row, {
    date: get(row, 'date'), name: get(row, 'name'), phone: get(row, 'mobile'), altPhone: get(row, 'alternate number'), email: get(row, 'e mail'),
    budget: get(row, 'budget'), city: get(row, 'location'), source: 'IVR', followUp: get(row, 'follow-up date'),
    calledBy: get(row, 'call handled by'), exec: get(row, 'assign to') ?? get(row, 'call handled by'),
    visitHandledBy: get(row, 'attended by'),
    status: statusFor(text(get(row, 'site visit')) ? 'sm-fresh-visit-done' : 'pre-fresh', get(row, 'remarks'), get(row, 'remarks 2')),
  }, [remark('', get(row, 'remarks')), remark('Site visit', get(row, 'site visit')), remark('Follow-up', get(row, 'remarks 2'))].filter(Boolean), now)))
}

export function buildCpCustomerWalkins(rows, now) {
  return keep(rows.map(row => {
    const revisit = /revisit/i.test(text(get(row, 'lead_status')))
    return candidate('CP Customer Walk IN', row, {
      date: get(row, 'date'), name: get(row, 'name'), phone: get(row, 'mobile'), email: get(row, 'e mail'), budget: get(row, 'budget'),
      city: get(row, 'location'), source: 'Channel Partner', followUp: get(row, 'follow-up date'), revisit: get(row, 'revisit date'),
      cpName: get(row, 'cp-rm name'), partner: get(row, 'cp company'), cpPhone: get(row, 'cp mobile'), exec: get(row, 'managed by'),
      status: statusFor(revisit ? 'sm-revisit-done' : 'sm-fresh-visit-done', get(row, 'remarks'), get(row, 'remarks 2')),
    }, [remark('', get(row, 'remarks')), remark('', get(row, 'remarks 2')), remark('CP registered', get(row, 'lead registration date'))], now)
  }))
}

export function buildCpLeadRegistrations(rows, now) {
  return keep(rows.map(row => candidate('CP Lead Registration', row, {
    date: get(row, 'date'), name: get(row, 'client name'), phone: get(row, 'client contact'), source: 'Channel Partner',
    cpName: get(row, 'cp name'), partner: get(row, 'cp company'), cpPhone: get(row, 'cp contact no'), exec: get(row, 'assigned to'),
    revisit: undefined, followUp: get(row, 'visit scheduled'),
    status: statusFor(parseSheetDate(get(row, 'visit scheduled')) ? 'sm-sv-scheduled' : 'pre-fresh', get(row, 'remarks by rm')),
  }, [remark('RM', get(row, 'remarks by rm'))], now)))
}

// Both lead sheets share a layout; 'project of interest' actually holds Hot/Warm/Cold.
function buildLeadSheet(sheet, rows, now, statusKeys) {
  return keep(rows.map(row => {
    const source = mapSource(get(row, 'reference source')) ?? 'Meta'
    return candidate(sheet, row, {
      date: get(row, 'date received'), name: get(row, 'client name'), phone: get(row, 'phone number'), email: get(row, 'email'),
      source, exec: get(row, 'lead owner'), city: get(row, 'preferred location'), propertyType: get(row, 'property type'),
      config: get(row, 'configuration'), budget: get(row, 'budget'), temperature: get(row, 'project of interest'),
      followUp: get(row, 'next follow-up date'), calledBy: get(row, 'lead owner'),
      status: statusFor(source === 'Walk-in' ? 'sm-fresh-visit-done' : 'pre-fresh', ...statusKeys.map(key => get(row, key)), get(row, 'remarks')),
    }, [...statusKeys.map(key => remark('', get(row, key))), remark('', get(row, 'remarks'))], now)
  }))
}
export const buildSushmaLeads = (rows, now) => buildLeadSheet('Sushma Leads', rows, now, ['lead status'])
export const buildUpdatedMeta = (rows, now) => buildLeadSheet('Updated Meta leads', rows, now, ['lead status 1', 'lead status 2'])

export function buildMata(rows, now) {
  return keep(rows.map(row => candidate('Mata 1 12', row, {
    name: get(row, 'full_name'), phone: get(row, 'phone_number'), email: get(row, 'email'), source: 'Meta', calledBy: get(row, 'called by'), exec: get(row, 'called by'),
    status: statusFor('pre-fresh', get(row, 'remarks')),
  }, [remark('', get(row, 'remarks'))], now)))
}

export function buildMetaFresh(rows, now) {
  return keep(rows.map(row => {
    const budgetText = text(get(row, 'what_is_your_comfortable_budget_range*')).replace(/_/g, ' ')
    const upperOnly = /below|under|up ?to|less/i.test(budgetText)
    return candidate('Meta Fresh Nov24', row, {
      date: get(row, 'created_time'), name: get(row, 'full_name'), phone: get(row, 'phone_number'), email: get(row, 'email'), source: 'Meta',
      budget: upperOnly ? undefined : budgetText, calledBy: get(row, 'called by'), exec: get(row, 'called by'), followUp: get(row, 'followe up'),
      status: statusFor('pre-fresh', get(row, 'lead_status'), get(row, 'remarks')),
    }, [remark('', get(row, 'remarks')), remark('Budget', upperOnly ? budgetText : ''), remark('Purchase timeline', text(get(row, 'when_are_you_planning*')).replace(/_/g, ' '))], now)
  }))
}

export function mergeLeads(candidates) {
  const groups = new Map()
  for (const item of candidates) groups.set(item.key, [...(groups.get(item.key) ?? []), item])
  const sourceIndex = item => {
    const index = SOURCE_PRECEDENCE.indexOf(item.lead.source)
    return index < 0 ? SOURCE_PRECEDENCE.length : index
  }
  return [...groups.entries()].map(([key, group]) => {
    const ordered = [...group].sort((a, b) => sourceIndex(a) - sourceIndex(b) || a.lead.created.localeCompare(b.lead.created))
    const lead = {}
    for (const item of [...ordered].reverse()) {
      for (const [field, value] of Object.entries(item.lead)) if (value !== undefined && value !== '' && value !== 0) lead[field] = value
    }
    lead.source = ordered[0].lead.source
    lead.status = group.map(item => item.lead.status).reduce((best, id) => (rankOf(id) > rankOf(best) ? id : best))
    lead.created = group.map(item => item.lead.created).sort()[0]
    for (const field of ['name', 'phone', 'email', 'config', 'city', 'exec']) lead[field] ??= ''
    lead.budget ??= 0
    lead.project = PROJECT
    lead.id = stableId('L-RP', key)
    const remarks = group.flatMap(item => item.remarks).sort((a, b) => (a.date || '9').localeCompare(b.date || '9'))
    return { lead, remarks }
  })
}

const empanelment = (fields, now) => {
  const { phone, valid } = phoneOf(fields.phone)
  const firm = text(fields.firm) || text(fields.contact)
  const at = Date.parse(stampOf(parseSheetDate(fields.date), now))
  const status = fields.status ?? 'Applied'
  return {
    key: valid ? `phone:${phone}` : `firm:${squash(firm)}`,
    record: {
      id: '', firm, contact: text(fields.contact), phone: valid ? phone : '', email: text(fields.email).toLowerCase(), city: text(fields.city), rera: '', pan: '', gst: '', address: '',
      bankHolder: '', ifsc: '', commission: 0, projects: [], status, partnerId: '', note: text(fields.note), appliedBy: 'Import', appliedAt: at,
      reviewedBy: status === 'Applied' ? '' : 'Import', reviewedAt: status === 'Applied' ? 0 : at,
    },
  }
}

// Empanelment sheets; 'New CP Walk IN' rows are applicants (status Applied), never leads.
export function buildEmpanelments(sheets, now) {
  const items = []
  for (const row of sheets.newCpWalkin ?? []) {
    items.push(empanelment({ date: get(row, 'date'), contact: get(row, 'name'), firm: get(row, 'company name'), phone: get(row, 'mobile'), email: get(row, 'e mail'), city: get(row, 'location'), note: get(row, 'remarks') }, now))
  }
  for (const row of sheets.kalpajit ?? []) {
    const spoc = text(get(row, 'spoc'))
    const [name, tail] = spoc.includes(' - ') ? spoc.split(' - ') : [typeof get(row, 'spoc') === 'number' ? '' : spoc, get(row, 'spoc')]
    items.push(empanelment({
      date: get(row, 'emp date'), firm: get(row, 'cp firm'), contact: name, phone: tail, city: get(row, 'location'),
      status: /active/i.test(text(get(row, 'status'))) ? 'Empanelled' : 'Applied',
    }, now))
  }
  for (const row of [...(sheets.surumi ?? []), ...(sheets.subhangini ?? [])]) {
    items.push(empanelment({ date: get(row, 'date'), contact: get(row, 'cp name'), firm: get(row, 'cp company'), phone: get(row, 'contact no.'), note: get(row, 'remarks') }, now))
  }
  for (const row of sheets.empanelment ?? []) {
    items.push(empanelment({ date: get(row, 'date'), contact: get(row, 'cp name'), firm: get(row, 'cp company'), phone: get(row, 'contact'), status: /done/i.test(text(get(row, 'empanelment'))) ? 'Empanelled' : 'Applied' }, now))
  }
  const merged = new Map()
  for (const { key, record } of items.filter(item => item.record.firm)) {
    const current = merged.get(key)
    if (!current) { merged.set(key, record); continue }
    const best = (EMP_RANK[record.status] ?? 0) > (EMP_RANK[current.status] ?? 0) ? record : current
    const other = best === record ? current : record
    merged.set(key, { ...other, ...Object.fromEntries(Object.entries(best).filter(([, value]) => value !== '' && value !== 0)) })
  }
  return [...merged.entries()].map(([key, record]) => ({ ...record, id: stableId('EMP-RP', key) }))
}

// SOLD sheet has no header: [blank, serial, plot, 'SOLD', soldBy].
export function buildSoldUnits(matrix) {
  const units = new Map()
  for (const cells of matrix) {
    const [, , plot, flag, soldBy] = cells.map(cellToPlain)
    if (plot === null || plot === undefined || !/sold/i.test(text(flag))) continue
    const unitNo = text(plot)
    units.set(unitNo, {
      id: `U-RP-${unitNo}`, project: PROJECT, tower: '', floor: 0, unitNo, config: 'Plot', carpet: 0, sba: 0, facing: '', price: 0, rate: 0, status: 'Sold', rera: '',
      ...(normaliseExecName(soldBy) ? { soldBy: normaliseExecName(soldBy) } : {}),
    })
  }
  return [...units.values()]
}

const toRow = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

function sheetByName(workbook, name) {
  const wanted = squash(name)
  const key = Object.keys(workbook).find(candidateName => squash(candidateName) === wanted)
  return key ? workbook[key] : []
}

// workbook: { [sheet name]: unknown[][] } as read from the xlsx. Returns documents ready to wrap as {doc, updatedAt}.
export function buildDocuments(workbook, { now = new Date() } = {}) {
  const day = now.toISOString().slice(0, 10)
  const rows = (name, headerRow = 0) => rowsFromMatrix(sheetByName(workbook, name), headerRow)
  const perSheet = {
    'Direct Walk IN': buildDirectWalkins(rows('Direct Walk IN'), day),
    'IVR Calls': buildIvrCalls(rows('IVR Calls', 1), day),
    'CP Customer Walk IN': buildCpCustomerWalkins(rows('CP Customer Walk IN'), day),
    'CP Lead Registration': buildCpLeadRegistrations(rows('CP LEAD REGISTRATION'), day),
    'Sushma Leads': buildSushmaLeads(rows('Sushma Leads'), day),
    'Updated Meta leads': buildUpdatedMeta(rows('Updated Meta leads'), day),
    'Mata 1 12': buildMata(rows('Mata 1 12'), day),
    'Meta Fresh Nov24': buildMetaFresh(rows('Meta Fresh Nov24'), day),
  }
  const merged = mergeLeads(Object.values(perSheet).flat())
  const unknown = merged.map(item => item.lead.status).filter(id => !STATUS_IDS.has(id))
  if (unknown.length) throw new Error(`Unknown status ids: ${[...new Set(unknown)].join(', ')}`)

  const activities = merged.flatMap(({ lead, remarks }) =>
    remarks.map(item => ({
      lead_id: lead.id,
      at: stampOf(item.date || null, day),
      kind: 'note',
      author_email: 'import@sterlitee.com',
      author_name: 'Import',
      body: `[${item.sheet}${item.date ? ` · ${item.date}` : ''}] ${item.text}`.slice(0, 2000),
      meta: { import: true, sheet: item.sheet },
      edited_at: null,
    })),
  )
  const empanelments = buildEmpanelments({
    newCpWalkin: rows('New CP Walk IN'), kalpajit: rows('Kalpajit. CP'), surumi: rows('Surumi CP'), subhangini: rows('Subhangini CP'), empanelment: rows('CP EMPANELMENT'),
  }, day)
  const units = buildSoldUnits(sheetByName(workbook, 'SOLD'))
  const stamp = now.getTime()
  const documents = {
    leads: { version: 1, updatedAt: stamp, added: merged.map(item => toRow(item.lead)), updated: {}, removed: [] },
    inventory: { version: 1, updatedAt: stamp, added: units, updated: {}, removed: [] },
    cp_empanelments: { version: 1, updatedAt: stamp, records: empanelments },
    access: { version: 1, updatedAt: stamp, roles: [], users: [], overrides: {}, removed: [] },
    lead_settings: { version: 1, updatedAt: stamp, statuses: defaults.statuses, groups: defaults.groups, dealStageRules: defaults.dealStageRules },
  }
  const stats = {
    leads: merged.length,
    activities: activities.length,
    empanelments: empanelments.length,
    units: units.length,
    candidates: Object.fromEntries(Object.entries(perSheet).map(([name, items]) => [name, items.length])),
    withoutValidPhone: Object.values(perSheet).flat().filter(item => !item.valid).length,
    byStatus: merged.reduce((counts, item) => ({ ...counts, [item.lead.status]: (counts[item.lead.status] ?? 0) + 1 }), {}),
  }
  return { documents, activities, allowlist: [{ email: 'info@sterlitee.com', role: 'admin' }], stats }
}
