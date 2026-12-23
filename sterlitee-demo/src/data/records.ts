import * as D from './index'
import { CUSTOM_ID } from '../../functions/src/crm/listsLib'
import { cleanIds, toNumber } from '../../functions/src/crm/unitPricingInput'
import type { DocumentId } from '../config'
import { validEmail, validPhone } from './util'

type Row = Record<string, string | number>
export type RecordsDoc = { added: Row[]; updated: Record<string, Row>; removed: string[] }
type FieldSpec = { type: 'text'; options?: readonly string[]; optional?: boolean; custom?: boolean; long?: boolean; valid?: (value: string) => boolean } | { type: 'number'; optional?: boolean; strict?: boolean } | { type: 'date'; optional?: boolean; blank?: boolean } | { type: 'custom'; optional: true } | { type: 'registrations'; optional: true } | { type: 'object'; optional: true; keys: Record<string, 'text' | 'number' | 'time'> } | { type: 'ids'; optional: true } | { type: 'rate'; optional: true }
type Schema = Record<string, FieldSpec>

const MAX_TEXT = 120
const MAX_ADDED = 10000
const MAX_TOUCHED = 5000
const MAX_NUMBER = 1e12
// Epoch milliseconds (about 1.8e12 today) need a higher cap than money and areas.
const MAX_TIME = 1e14
const EPOCH = new Date(0).toISOString()

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (options?: readonly string[], optional?: boolean): FieldSpec => ({ type: 'text', options, optional })
const NUMBER: FieldSpec = { type: 'number' }
const OPTIONAL_NUMBER: FieldSpec = { type: 'number', optional: true }
// Real numbers only (no numeric strings): server-written values, and the BUA override the server reads the same way.
const STRICT_NUMBER: FieldSpec = { type: 'number', strict: true }
const STRICT_OPTIONAL_NUMBER: FieldSpec = { type: 'number', optional: true, strict: true }
const DATE: FieldSpec = { type: 'date' }
// A task may have no date: it stays blank rather than becoming 1970.
const BLANK_DATE: FieldSpec = { type: 'date', blank: true }
const OPTIONAL_DATE: FieldSpec = { type: 'date', optional: true }
// An option list an admin can extend: besides the built-in options it accepts generated custom ids. Other option fields stay closed.
const list = (options: readonly string[], optional?: boolean): FieldSpec => ({ type: 'text', options, optional, custom: true })
const optionalText = text(undefined, true)
const LONG_TEXT: FieldSpec = { type: 'text', optional: true, long: true }
// Values of the admin's custom fields (record.custom); see functions/src/crm/customFieldsLib.ts.
const CUSTOM: FieldSpec = { type: 'custom', optional: true }
const CUSTOM_KEY = /^[a-z][A-Za-z0-9]{0,39}$/
const MAX_CUSTOM_KEYS = 100
const isCustomValue = (value: unknown) => value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 500) || (Array.isArray(value) && value.length <= 50 && value.every(item => typeof item === 'string' && item.length <= 500))
// Repeat enquiries written by the server; read-only here and carried along like `custom`.
const clip = (value: unknown) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '')
function readRegistrations(value: unknown): Row | undefined {
  if (!Array.isArray(value)) return undefined
  const kept = value.filter(isRecord).slice(0, 50).map(item => ({ at: clip(item.at), source: clip(item.source), campaign: clip(item.campaign), button: clip(item.button) })).filter(item => item.at)
  return kept as unknown as Row
}
// Small fixed-shape maps (rate override, unit block); unknown keys and wrong types are dropped.
function readObject(value: unknown, keys: Record<string, 'text' | 'number' | 'time'>): Row | undefined {
  if (!isRecord(value)) return undefined
  const kept = Object.entries(keys).flatMap(([key, kind]) => {
    const item = value[key]
    if (kind === 'text') return typeof item === 'string' ? [[key, clip(item)]] : []
    return typeof item === 'number' && Number.isFinite(item) ? [[key, Math.min(Math.max(item, 0), kind === 'time' ? MAX_TIME : MAX_NUMBER)]] : []
  })
  return Object.fromEntries(kept) as unknown as Row
}
function readIds(value: unknown): Row | undefined {
  return cleanIds(value) as unknown as Row | undefined
}
// A rate override is only meaningful as a whole: a known basis and a non-negative number, else it is dropped.
function readRate(value: unknown): Row | undefined {
  if (!isRecord(value) || (value.basis !== 'sqft' && value.basis !== 'fixed')) return undefined
  const amount = value.value
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? ({ basis: value.basis, value: Math.min(amount, MAX_NUMBER) } as unknown as Row) : undefined
}
function readCustom(value: unknown): Row | undefined {
  if (!isRecord(value)) return undefined
  const kept = Object.entries(value).filter(([key, item]) => CUSTOM_KEY.test(key) && isCustomValue(item)).slice(0, MAX_CUSTOM_KEYS)
  // Rows are typed string|number; the map rides along under the same key.
  return Object.fromEntries(kept) as unknown as Row
}
// Written by the server only (firestore.rules locks them); the client just reads them.
const SERVER_SOURCE_FIELDS: Schema = Object.fromEntries(['firstSource', 'firstSourceAt', 'medium', 'campaign', 'adName', 'term', 'landingPage', 'referrer'].map(key => [key, { type: 'text', optional: true } as FieldSpec]))
const RATE_OVERRIDE: FieldSpec = { type: 'rate', optional: true }
const IDS: FieldSpec = { type: 'ids', optional: true }
// Written by the server only (firestore.rules locks them); the client reads them but every write path strips them.
const UNIT_SERVER_FIELDS: Schema = {
  block: { type: 'object', optional: true, keys: { by: 'text', byName: 'text', at: 'time', until: 'time', extensions: 'number', leadId: 'text' } },
  restriction: { type: 'object', optional: true, keys: { typeId: 'text', reason: 'text', by: 'text', at: 'time' } },
  ownerParty: optionalText,
  ownerSharePct: STRICT_OPTIONAL_NUMBER,
}
const DEAL_SERVER_FIELDS: Schema = { approvedDiscount: STRICT_OPTIONAL_NUMBER, discountApprovedBy: optionalText, discountApprovalId: optionalText, archived: OPTIONAL_NUMBER, status: optionalText }
const contact = (valid: (value: string) => boolean): FieldSpec => ({ type: 'text', optional: true, valid })

const LEAD_SCHEMA: Schema = { name: text(), phone: text(), email: text(), source: list(D.SOURCES), budget: NUMBER, config: list(D.CONFIGS, true), project: list(D.PROJECTS), status: text(), exec: text(), city: text(), created: DATE, partner: text(undefined, true), temperature: list(D.TEMPERATURES, true), altPhone: optionalText, followUpDate: OPTIONAL_DATE, revisitDate: OPTIONAL_DATE, calledBy: optionalText, visitHandledBy: optionalText, cpName: optionalText, cpPhone: optionalText, execEmail: optionalText, budgetRange: optionalText, needsVerification: OPTIONAL_NUMBER, archived: OPTIONAL_NUMBER, archivedAt: optionalText, archivedBy: optionalText, lossReason: optionalText, lossCompetitor: optionalText, lostAt: optionalText, lossFrom: optionalText, lastContactAt: optionalText, score: OPTIONAL_NUMBER, scoreBand: optionalText, scoreBandPin: optionalText, reassignReason: optionalText, registrations: { type: 'registrations', optional: true } }
const UNIT_SCHEMA: Schema = { project: list(D.PROJECTS), tower: text(), floor: NUMBER, unitNo: text(), config: text(), carpet: NUMBER, sba: NUMBER, facing: text(), price: NUMBER, rate: NUMBER, status: list(D.UNIT_STATUS), rera: optionalText, soldBy: optionalText, plotArea: NUMBER, buaOverride: STRICT_NUMBER, dimension: optionalText, plc: optionalText, plot1: optionalText, plot2: optionalText, note: optionalText, leadId: optionalText, dealId: optionalText, execEmail: optionalText, placeholder: OPTIONAL_NUMBER, villaTypeId: optionalText, agreementStatus: optionalText, registrationStatus: optionalText, constructionStatus: optionalText, baseRateOverride: RATE_OVERRIDE, constructionRateOverride: RATE_OVERRIDE, premiumIds: IDS, chargeIds: IDS, pricingReason: optionalText, ...UNIT_SERVER_FIELDS }
const VISIT_SCHEMA: Schema = { when: DATE, lead: text(), project: list(D.PROJECTS), exec: text(), status: list(D.VISIT_STATUS), feedback: optionalText, leadId: optionalText, end: OPTIONAL_DATE, calSync: optionalText, execEmail: optionalText, checkedInAt: optionalText, checkInBy: optionalText, checkInLat: OPTIONAL_NUMBER, checkInLng: OPTIONAL_NUMBER }
// Set by the task callables only: a task with approval or dependencies is closed by taskClose.
const TASK_SERVER_FIELDS: Schema = { approvalRequired: OPTIONAL_NUMBER, dependsOn: { type: 'ids', optional: true }, approvalId: optionalText, closedBy: optionalText, recurrenceId: optionalText, workflowRunId: optionalText, workflowStep: OPTIONAL_NUMBER, closePending: OPTIONAL_NUMBER, visibleTo: { type: 'ids', optional: true } }
const TASK_SCHEMA: Schema = { title: text(), kind: list(D.TASK_KINDS), leadId: optionalText, lead: optionalText, exec: text(), start: BLANK_DATE, end: OPTIONAL_DATE, status: list(D.TASK_STATUS), notes: LONG_TEXT, calSync: optionalText, execEmail: optionalText, teamEmails: { type: 'ids', optional: true }, priority: optionalText, departmentId: optionalText, projectId: optionalText, archived: OPTIONAL_NUMBER, ...TASK_SERVER_FIELDS }
// The first option stands in for a missing or unknown status, so it is an open one: nothing unknown reads as Paid.
const OPEN_FIRST = ['Due', ...D.PAYMENT_STATUS]
const PAYMENT_SCHEMA: Schema = { booking: text(), customer: text(), milestone: text(), due: DATE, amount: NUMBER, paid: NUMBER, status: text(OPEN_FIRST), mode: list(D.PAYMENT_MODES), paidOn: optionalText, reference: optionalText, execEmail: optionalText, bookingId: optionalText, kind: optionalText, chargeType: optionalText, track: optionalText, rowKey: optionalText, dealId: optionalText }
const DEAL_SCHEMA: Schema = { unit: text(), unitId: text(), customer: text(), phone: contact(validPhone), email: contact(validEmail), value: NUMBER, exec: text(), stage: list(D.DEAL_STAGES), project: list(D.PROJECTS), created: DATE, execEmail: optionalText, needsVerification: OPTIONAL_NUMBER, legacy: OPTIONAL_NUMBER, placeholder: OPTIONAL_NUMBER, discountRequested: OPTIONAL_NUMBER, ...DEAL_SERVER_FIELDS }

function readField(spec: FieldSpec, value: unknown): string | number | undefined {
  if (spec.type === 'custom') return readCustom(value) as unknown as string | undefined
  if (spec.type === 'object') return readObject(value, spec.keys) as unknown as string | undefined
  if (spec.type === 'rate') return readRate(value) as unknown as string | undefined
  if (spec.type === 'ids') return readIds(value) as unknown as string | undefined
  if (spec.type === 'registrations') return readRegistrations(value) as unknown as string | undefined
  // Collections may store booleans (needsVerification); rows carry 0/1.
  if (spec.type === 'number' && typeof value === 'boolean') return value ? 1 : 0
  if (spec.type === 'number') {
    const number = spec.strict ? (typeof value === 'number' ? value : Number.NaN) : toNumber(value)
    return Number.isFinite(number) ? Math.min(Math.max(number, 0), MAX_NUMBER) : undefined
  }
  if (typeof value !== 'string') return undefined
  // Long text is kept whole: cutting it here would write the cut text back on the next edit.
  const trimmed = spec.type === 'text' && spec.long ? value.trim() : value.trim().slice(0, MAX_TEXT).trim()
  // 1970 is what an earlier build wrote for a missing date.
  if (spec.type === 'date') return Number.isNaN(Date.parse(trimmed)) || (spec.blank && !(Date.parse(trimmed) > 0)) ? undefined : trimmed
  if (spec.valid && trimmed !== '' && !spec.valid(trimmed)) return undefined
  // Admin-added list items carry a generated custom id; anything else outside the built-in options is still rejected.
  return spec.options && !spec.options.includes(trimmed) && !(spec.custom && CUSTOM_ID.test(trimmed)) ? undefined : trimmed
}

function fallback(spec: FieldSpec): string | number {
  if (spec.type === 'number') return 0
  if (spec.type === 'date') return spec.blank ? '' : EPOCH
  return spec.type === 'text' && spec.options ? spec.options[0] : ''
}

function createRecordsStore<TRecord extends { id: string }>(config: { storageKey: string; schema: Schema; required: string[]; seed: TRecord[]; serverOnly?: Schema }) {
  const { storageKey, required, seed } = config
  // Optional fields the editor may clear (custom values are cleared per key through their own map).
  const clearable = new Set(Object.entries(config.schema).filter(([key, spec]) => 'optional' in spec && spec.optional && spec.type !== 'custom' && !(config.serverOnly && key in config.serverOnly)).map(([key]) => key))
  const serverOnly = new Set(Object.keys(config.serverOnly ?? {}))
  const withoutServer = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([key]) => !serverOnly.has(key) && key !== 'visibleTo'))
  const schema: Schema = { ...config.schema, custom: CUSTOM }
  const seedIds = new Set(seed.map(record => record.id))
  const empty: RecordsDoc = { added: [], updated: {}, removed: [] }

  function sanitizeRecord(raw: unknown): Row | null {
    if (!isRecord(raw)) return null
    const id = readField(text(), raw.id)
    if (!id) return null
    const row: Row = { id }
    for (const [key, spec] of Object.entries(schema)) {
      const value = readField(spec, raw[key])
      if (value !== undefined) row[key] = value
      else if (!('optional' in spec && spec.optional)) row[key] = fallback(spec)
    }
    return required.every(key => row[key] !== '') ? row : null
  }

  function sanitizePatch(raw: unknown): Row | null {
    if (!isRecord(raw)) return null
    const patch: Row = {}
    for (const [key, spec] of Object.entries(schema)) {
      const value = readField(spec, raw[key])
      // An optional field sent as null/undefined is a clear: a null marker travels in the patch and removes the key.
      if (value === undefined && clearable.has(key) && key in raw && (raw[key] === null || raw[key] === undefined)) patch[key] = null as unknown as string
      if (value === undefined || (required.includes(key) && value === '')) continue
      patch[key] = value
    }
    return Object.keys(patch).length ? patch : null
  }

  function fromRemote(raw: unknown): RecordsDoc {
    if (!isRecord(raw)) return empty
    const seen = new Set<string>()
    const added: Row[] = []
    if (Array.isArray(raw.added)) {
      for (const item of raw.added) {
        if (added.length >= MAX_ADDED) break
        const row = sanitizeRecord(item)
        if (!row || seen.has(String(row.id)) || seedIds.has(String(row.id))) continue
        seen.add(String(row.id))
        added.push(row)
      }
    }
    const updated: Record<string, Row> = {}
    if (isRecord(raw.updated)) {
      for (const [id, value] of Object.entries(raw.updated)) {
        if (Object.keys(updated).length >= MAX_TOUCHED) break
        const patch = id.length <= MAX_TEXT ? sanitizePatch(value) : null
        if (patch) updated[id] = patch
      }
    }
    const removed = Array.isArray(raw.removed) ? [...new Set(raw.removed.filter((id): id is string => typeof id === 'string' && id !== '' && id.length <= MAX_TEXT))].slice(0, MAX_TOUCHED) : []
    return { added, updated, removed }
  }

  const toRemote = (doc: RecordsDoc) => ({ version: 1, updatedAt: Date.now(), added: doc.added, updated: doc.updated, removed: doc.removed })

  const merge = (doc: RecordsDoc): TRecord[] => {
    const removed = new Set(doc.removed)
    const base = seed.filter(record => !removed.has(record.id)).map(record => (doc.updated[record.id] ? withPatch(record as unknown as Row, doc.updated[record.id]) as unknown as TRecord : record))
    const added = doc.added.filter(row => !removed.has(String(row.id))) as unknown as TRecord[]
    return [...added, ...base]
  }

  // A patch may carry only some custom keys: they are merged into the row's custom map, other keys are never touched.
  // keepClears: a patch stored in `updated` keeps its null markers so merge() can clear the seed row's key later.
  const withPatch = (row: Row, changes: Row, keepClears = false): Row => {
    const merged: Row = { ...row, ...changes }
    for (const key of Object.keys(changes)) if (changes[key] === null && !keepClears) delete merged[key]
    if (isRecord(changes.custom)) merged.custom = { ...((isRecord(row.custom) ? row.custom : {}) as Record<string, unknown>), ...(changes.custom as Record<string, unknown>) } as unknown as string
    return merged
  }

  const add = (doc: RecordsDoc, row: Record<string, unknown>): RecordsDoc => {
    const read = sanitizeRecord(row)
    const clean = read && withoutServer(read)
    if (!clean || doc.added.length >= MAX_ADDED || doc.added.some(item => item.id === clean.id)) return doc
    return { ...doc, added: [clean, ...doc.added] }
  }

  const patch = (doc: RecordsDoc, id: string, changes: Record<string, unknown>): RecordsDoc => {
    const read = sanitizePatch(changes)
    const clean = read && withoutServer(read)
    if (!clean || Object.keys(clean).length === 0) return doc
    if (doc.added.some(item => item.id === id)) return { ...doc, added: doc.added.map(item => (item.id === id ? withPatch(item, clean) : item)) }
    return { ...doc, updated: { ...doc.updated, [id]: withPatch(doc.updated[id] ?? {}, clean, true) } }
  }

  const remove = (doc: RecordsDoc, id: string): RecordsDoc => {
    if (doc.added.some(item => item.id === id)) return { ...doc, added: doc.added.filter(item => item.id !== id) }
    const { [id]: _dropped, ...updated } = doc.updated
    return { ...doc, updated, removed: doc.removed.includes(id) ? doc.removed : [...doc.removed, id] }
  }

  function readLocal(): RecordsDoc {
    try {
      const value = localStorage.getItem(storageKey)
      return value ? fromRemote(JSON.parse(value)) : empty
    } catch {
      return empty
    }
  }

  function writeLocal(doc: RecordsDoc) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(doc))
    } catch {
      return
    }
  }

  function clearLocal() {
    try {
      localStorage.removeItem(storageKey)
    } catch {
      return
    }
  }

  const isLocalKey = (key: string | null) => key === null || key === storageKey

  return { empty, fromRemote, toRemote, merge, add, patch, remove, readLocal, writeLocal, clearLocal, isLocalKey, serverOnly, withoutServer, clearable }
}

export const LEADS_STORE = createRecordsStore<D.Lead>({ storageKey: 'sterlitee.leads', schema: { ...LEAD_SCHEMA, ...SERVER_SOURCE_FIELDS }, required: ['name'], seed: [], serverOnly: { ...SERVER_SOURCE_FIELDS, registrations: LEAD_SCHEMA.registrations } })
export const DEALS_STORE = createRecordsStore<D.Deal>({ storageKey: 'sterlitee.deals', schema: DEAL_SCHEMA, required: ['customer'], seed: [], serverOnly: DEAL_SERVER_FIELDS })
export const VISITS_STORE = createRecordsStore<D.Visit>({ storageKey: 'sterlitee.visits', schema: VISIT_SCHEMA, required: ['lead'], seed: [] })
export const PAYMENTS_STORE = createRecordsStore<D.Payment>({ storageKey: 'sterlitee.payments', schema: PAYMENT_SCHEMA, required: ['customer'], seed: [] })
export const UNITS_STORE = createRecordsStore<D.Unit>({ storageKey: 'sterlitee.inventory', schema: UNIT_SCHEMA, required: ['unitNo'], seed: [], serverOnly: UNIT_SERVER_FIELDS })

export const TASKS_STORE = createRecordsStore<D.Task>({ storageKey: 'sterlitee.tasks', schema: TASK_SCHEMA, required: ['title'], seed: [], serverOnly: TASK_SERVER_FIELDS })

export type RecordId = Extract<DocumentId, 'leads' | 'deals' | 'visits' | 'payments' | 'inventory' | 'tasks'>
type RecordsStore = ReturnType<typeof createRecordsStore<{ id: string }>>
export const RECORD_STORES: Record<RecordId, RecordsStore> = { leads: LEADS_STORE, deals: DEALS_STORE, visits: VISITS_STORE, payments: PAYMENTS_STORE, inventory: UNITS_STORE, tasks: TASKS_STORE }
export const RECORD_IDS = Object.keys(RECORD_STORES) as RecordId[]
export const isRecordId = (value: string): value is RecordId => value in RECORD_STORES
