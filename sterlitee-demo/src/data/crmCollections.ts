import { collection, deleteField, doc, getDoc, onSnapshot, updateDoc, query, runTransaction, serverTimestamp, where, writeBatch, type DocumentData, type QueryConstraint } from 'firebase/firestore'
import { db } from '../firebase'
import { RECORD_STORES, type RecordId, type RecordsDoc } from './records'

export type Row = Record<string, string | number>

export const COLLECTION_OF: Record<RecordId, string> = { leads: 'crm_leads', deals: 'crm_deals', visits: 'crm_visits', tasks: 'crm_tasks', payments: 'crm_payments', inventory: 'crm_units' }
export const MAX_BATCH = 400
const OWNER_EMAIL = 'info@sterlitee.com'
// Mirrors firestore.rules: crmReadRoles default, and the fixed payments readers.
export const DEFAULT_READ_ROLES = ['admin', 'manager', 'executive', 'accounts']
const PAYMENT_ROLES = ['admin', 'accounts', 'manager']
const OWN_FILTERED: RecordId[] = ['leads', 'deals', 'visits', 'tasks']

// Same normalisation as firestore.rules normUnit: lower-case, spaces removed, '/' and '&' become '-'.
export const normaliseUnitNo = (unitNo: string) => unitNo.toLowerCase().replace(/ /g, '').replace(/[/&]/g, '-')

export type Access = { email: string; role: string; ownOnlyRoles: string[]; crmReadRoles: string[]; teamOnlyRoles?: string[] }
// team: filter by visibleTo (own and team rows) instead of execEmail. ownEmail carries the address, so turning it on or off resubscribes.
export type Subscription = { id: RecordId; ownEmail: string | null; team?: boolean }

const strings = (value: unknown, fallback: string[]) => (Array.isArray(value) && value.every(item => typeof item === 'string') ? (value as string[]) : fallback)

export function accessFrom(email: string, role: string, permissions: unknown, security?: unknown): Access {
  const raw = (typeof permissions === 'object' && permissions !== null ? permissions : {}) as Record<string, unknown>
  const teamOnlyRoles = strings((security as { teamOnlyRoles?: unknown } | null | undefined)?.teamOnlyRoles, [])
  return { email: email.toLowerCase(), role, ownOnlyRoles: strings(raw.ownOnlyRoles, ['executive']), crmReadRoles: strings(raw.crmReadRoles, DEFAULT_READ_ROLES), ...(teamOnlyRoles.length ? { teamOnlyRoles } : {}) }
}

const isOwner = (access: Access) => access.email === OWNER_EMAIL
// A blank role reads no lead collection, so treating it as known would pass unopened lists off as empty.
export const isKnownAccess = (access: Access) => access.role !== '' || isOwner(access)
const isOwnOnly = (access: Access) => !isOwner(access) && access.ownOnlyRoles.includes(access.role)
export const ownEmailOf = (access: Access | null) => (access && isOwnOnly(access) ? access.email : null)
// Mirrors inTeam in firestore.rules: never admin or the owner, and own-only is already narrower.
const isTeamOnly = (access: Access) => !isOwner(access) && access.role !== 'admin' && !isOwnOnly(access) && (access.teamOnlyRoles?.includes(access.role) ?? false)

// Which collections this user may subscribe to; own-only users get an execEmail filter (rules deny unfiltered queries).
export function subscriptionsFor(access: Access): Subscription[] {
  const effectiveRole = isOwner(access) ? 'admin' : access.role
  return (Object.keys(COLLECTION_OF) as RecordId[]).flatMap((id): Subscription[] => {
    if (id === 'inventory') return [{ id, ownEmail: null }]
    if (id === 'payments') return PAYMENT_ROLES.includes(effectiveRole) ? [{ id, ownEmail: null }] : []
    if (!isOwner(access) && !access.crmReadRoles.includes(effectiveRole)) return []
    return [isTeamOnly(access) ? { id, ownEmail: access.email, team: true } : { id, ownEmail: isOwnOnly(access) ? access.email : null }]
  })
}

const toIso = (value: unknown) => (typeof value === 'object' && value !== null && 'toDate' in value ? (value as { toDate: () => Date }).toDate().toISOString() : value)
const STAMPS = ['created', 'checkedInAt']

// Doc ids become row ids; Timestamps become ISO strings; the store schema sanitises everything else.
export function rowsToDoc(id: RecordId, snapshots: Array<{ id: string; data: DocumentData }>): RecordsDoc {
  const added = snapshots.map(item => ({ ...item.data, id: item.id, ...Object.fromEntries(STAMPS.filter(key => item.data[key] !== undefined && item.data[key] !== null).map(key => [key, toIso(item.data[key])])) }))
  return RECORD_STORES[id].fromRemote({ added })
}

const rowsOf = (id: RecordId, recordsDoc: RecordsDoc): Row[] => RECORD_STORES[id].merge(recordsDoc) as unknown as Row[]

// Same as phoneKey in functions/src/leadIntake.ts; server duplicate detection reads it.
export const phoneKey = (raw: unknown) => String(raw ?? '').replace(/\D/g, '').slice(-10)
// Same as emailKey in functions/src/leadIntake.ts.
export const emailKey = (raw: unknown) => String(raw ?? '').trim().toLowerCase()

export type Upsert = { docId: string; fields: Record<string, unknown>; guardStatus?: string }
export type Plan = { creates: Array<{ docId: string; fields: Record<string, unknown> }>; updates: Upsert[]; deletes: string[] }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// Diffs two record docs by id: only added, changed and removed records produce writes; `created` is never sent on update.
export function planChanges(id: RecordId, before: RecordsDoc, after: RecordsDoc, ownEmail: string | null, editorEmail?: string): Plan {
  const previous = new Map(rowsOf(id, before).map(row => [String(row.id), row]))
  const next = rowsOf(id, after)
  const nextIds = new Set(next.map(row => String(row.id)))
  // Leads are never deleted (archived instead); a lead that merely drops out of the doc keeps its Firestore row.
  // Tasks are archived instead, like leads.
  const plan: Plan = { creates: [], updates: [], deletes: id === 'leads' || id === 'tasks' ? [] : [...previous.keys()].filter(key => !nextIds.has(key)) }
  for (const row of next) {
    const { id: rowId, created: _created, ...all } = row
    const rest = RECORD_STORES[id].withoutServer(all)
    const old = previous.get(String(rowId))
    if (!old) {
      const docId = id === 'inventory' ? normaliseUnitNo(String(row.unitNo ?? '')) : String(rowId)
      if (docId) plan.creates.push({ docId, fields: { ...rest, execEmail: typeof row.execEmail === 'string' ? row.execEmail : (ownEmail ?? ''), created: serverTimestamp(), ...(id === 'leads' ? { phoneKey: phoneKey(row.phone), emailKey: emailKey(row.email) } : {}), ...((id === 'leads' || id === 'tasks') && 'archived' in rest ? { archived: rest.archived === 1 } : {}) } })
      continue
    }
    const fields: Record<string, unknown> = Object.fromEntries(Object.entries(rest).filter(([key, value]) => !same(value, old[key])))
    // Custom values go as field paths (custom.<id>) for the changed keys only, so two editors of different fields cannot overwrite each other.
    if (fields.custom && typeof fields.custom === 'object') {
      const before = (typeof old.custom === 'object' && old.custom !== null ? old.custom : {}) as Record<string, unknown>
      for (const [key, value] of Object.entries(fields.custom as Record<string, unknown>)) if (!same(value, before[key])) fields[`custom.${key}`] = value
      delete fields.custom
    }
    // A cleared optional field (present before, gone now) is removed from the document.
    for (const key of RECORD_STORES[id].clearable) if (key in old && !(key in rest) && key !== 'created') fields[key] = deleteField()
    if (id === 'leads' && 'phone' in fields) fields.phoneKey = phoneKey(row.phone)
    if (id === 'leads' && 'email' in fields) fields.emailKey = emailKey(row.email)
    // Rows carry archived as 0/1; Firestore holds a boolean.
    if ((id === 'leads' || id === 'tasks') && 'archived' in fields) fields.archived = fields.archived === 1
    // The lead, price-history and task-history triggers read this to say who made the change.
    if ((id === 'leads' || id === 'inventory' || id === 'tasks') && editorEmail && Object.keys(fields).length) fields.updatedBy = editorEmail
    if (Object.keys(fields).length) plan.updates.push({ docId: String(rowId), fields, ...('status' in fields ? { guardStatus: String(old.status) } : {}) })
  }
  return plan
}

export const chunks = <TItem,>(items: TItem[], size = MAX_BATCH): TItem[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

export class StaleRecordError extends Error {}

// Units: a status change is compare-and-set inside a transaction, so two people cannot both book one villa.
async function writeUnits(plan: Plan) {
  const name = COLLECTION_OF.inventory
  const guarded = plan.updates.filter(item => item.guardStatus !== undefined)
  if (guarded.length && plan.creates.length + plan.updates.length + plan.deletes.length <= MAX_BATCH) {
    await runTransaction(db, async transaction => {
      for (const item of guarded) {
        const current = await transaction.get(doc(db, name, item.docId))
        if (!current.exists() || current.data().status !== item.guardStatus) throw new StaleRecordError(item.docId)
      }
      for (const item of plan.creates) transaction.set(doc(db, name, item.docId), item.fields)
      for (const item of plan.updates) transaction.update(doc(db, name, item.docId), item.fields)
      for (const docId of plan.deletes) transaction.delete(doc(db, name, docId))
    })
    return
  }
  // Too big for one transaction: guarded status changes still go through transactions (chunked), the rest in batches.
  for (const group of chunks(guarded, MAX_BATCH / 2)) {
    await runTransaction(db, async transaction => {
      for (const item of group) {
        const current = await transaction.get(doc(db, name, item.docId))
        if (!current.exists() || current.data().status !== item.guardStatus) throw new StaleRecordError(item.docId)
      }
      for (const item of group) transaction.update(doc(db, name, item.docId), item.fields)
    })
  }
  await writeBatched(name, { ...plan, updates: plan.updates.filter(item => item.guardStatus === undefined) })
}

async function writeBatched(name: string, plan: Plan) {
  const operations = [
    ...plan.creates.map(item => (batch: ReturnType<typeof writeBatch>) => batch.set(doc(db, name, item.docId), item.fields)),
    ...plan.updates.map(item => (batch: ReturnType<typeof writeBatch>) => batch.update(doc(db, name, item.docId), item.fields)),
    // Leads are never deleted, even by a hand-built plan.
    ...(name === COLLECTION_OF.leads || name === COLLECTION_OF.tasks ? [] : plan.deletes).map(docId => (batch: ReturnType<typeof writeBatch>) => batch.delete(doc(db, name, docId))),
  ]
  for (const group of chunks(operations)) {
    const batch = writeBatch(db)
    group.forEach(apply => apply(batch))
    await batch.commit()
  }
}

export async function writePlan(id: RecordId, rawPlan: Plan) {
  // Last line of defence: server-only fields never reach Firestore from the client, whatever built the plan.
  const strip = RECORD_STORES[id].withoutServer
  const plan: Plan = { ...rawPlan, creates: rawPlan.creates.map(item => ({ ...item, fields: strip(item.fields as never) })), updates: rawPlan.updates.map(item => ({ ...item, fields: strip(item.fields as never) })) }
  if (id === 'inventory') return writeUnits(plan)
  return writeBatched(COLLECTION_OF[id], plan)
}

export const hasChanges = (plan: Plan) => plan.creates.length + plan.updates.length + plan.deletes.length > 0

export function subscribeRecords(subscription: Subscription, onDoc: (recordsDoc: RecordsDoc) => void, onError: (error: unknown) => void) {
  const filter = () => (subscription.team ? where('visibleTo', 'array-contains', subscription.ownEmail) : where('execEmail', '==', subscription.ownEmail))
  const constraints: QueryConstraint[] = subscription.ownEmail && OWN_FILTERED.includes(subscription.id) ? [filter()] : []
  const source = collection(db, COLLECTION_OF[subscription.id])
  const listen = (conditions: QueryConstraint[], onRows: (rows: Array<{ id: string; data: DocumentData }>) => void, failed: (error: unknown) => void) =>
    onSnapshot(query(source, ...conditions), { includeMetadataChanges: false }, snapshot => onRows(snapshot.docs.map(item => ({ id: item.id, data: item.data({ serverTimestamps: 'estimate' }) }))), failed)
  if (subscription.id !== 'tasks' || !subscription.ownEmail) return listen(constraints, rows => onDoc(rowsToDoc(subscription.id, rows)), onError)
  // Tasks where I am only a team member come from a second listener; if it is refused, my own tasks still load.
  let own: Array<{ id: string; data: DocumentData }> | null = null
  let team: Array<{ id: string; data: DocumentData }> = []
  const emit = () => { if (own) onDoc(rowsToDoc('tasks', [...new Map([...team, ...own].map(row => [row.id, row])).values()])) }
  const offOwn = listen(constraints, rows => { own = rows; emit() }, onError)
  const offTeam = listen([where('teamEmails', 'array-contains', subscription.ownEmail)], rows => { team = rows; emit() }, () => { team = []; emit() })
  return () => { offOwn(); offTeam() }
}

export async function fetchRole(email: string): Promise<string> {
  const snapshot = await getDoc(doc(db, 'allowlist', email.toLowerCase()))
  return snapshot.exists() ? String(snapshot.data().role ?? '') : ''
}


// Live role (allowlist) + raw crm_settings permissions; crmReadRoles is not part of the sanitised settings type.
export function watchAccess(email: string, onAccess: (access: Access) => void, onError?: () => void): () => void {
  let role: string | undefined
  let permissions: unknown
  let security: unknown
  let live = true
  let retry: ReturnType<typeof setTimeout> | undefined
  let delay = 1000
  const emit = () => { if (live && role !== undefined) onAccess(accessFrom(email, role, permissions, security)) }
  // A failed role read reports nothing: waiting writes stay waiting while it is tried again.
  const load = () => {
    fetchRole(email).then(value => { role = value; emit() }, () => {
      if (!live) return
      onError?.()
      retry = setTimeout(load, delay)
      delay = Math.min(delay * 2, 60000)
    })
  }
  load()
  const off = onSnapshot(doc(db, 'shared_documents', 'crm_settings'), snapshot => { permissions = snapshot.data()?.doc?.permissions; security = snapshot.data()?.doc?.security; emit() }, emit)
  return () => { live = false; clearTimeout(retry); off() }
}

export type BookingInput = { unitId: string; bookable: string[]; unitPatch: Record<string, unknown>; dealId: string; deal: Record<string, unknown>; leadId: string; leadPatch: Record<string, unknown> }

// Unit + deal + lead in one transaction; 'lost' when the unit is no longer bookable.
export async function bookUnitTransaction(input: BookingInput): Promise<'booked' | 'lost'> {
  const unitRef = doc(db, COLLECTION_OF.inventory, input.unitId)
  const leadRef = doc(db, COLLECTION_OF.leads, input.leadId)
  return runTransaction(db, async transaction => {
    const unit = await transaction.get(unitRef)
    const lead = await transaction.get(leadRef)
    if (!unit.exists() || !lead.exists() || !input.bookable.includes(String(unit.data().status))) return 'lost' as const
    transaction.update(unitRef, input.unitPatch)
    transaction.set(doc(db, COLLECTION_OF.deals, input.dealId), { ...input.deal, execEmail: String(lead.data().execEmail ?? ''), created: serverTimestamp() })
    transaction.update(leadRef, input.leadPatch)
    return 'booked' as const
  })
}

export type CheckInPlace = { lat: number; lng: number }

// The time comes from the server (rules enforce it); a visit is stamped once and the stamp is final.
export const checkInVisit = (visitId: string, email: string, place?: CheckInPlace | null) =>
  updateDoc(doc(db, COLLECTION_OF.visits, visitId), { checkedInAt: serverTimestamp(), checkInBy: email.trim().toLowerCase(),...(place ? { checkInLat: place.lat, checkInLng: place.lng } : {}) })
