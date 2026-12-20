import './options'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { sanitizeLists, type ConfigItem, type UnitStatusItem } from './crm/listsLib'
import { expiredBlocks, planBlock, planExtend, planRelease, sanitizeInventoryControls, trackEvents, type Actor, type InventoryControls, type Plan, type StatusRules, type UnitEvent, type UnitLike } from './crm/unitControlsLib'
import { requireActor } from './hr/auth'
import { normaliseEmail } from './lib'

// Server writes carry this stamp so unitHistory does not log them a second time.
const SYSTEM_USER = 'system:unit-controls'
const SETTINGS_PATH = 'shared_documents/crm_settings'

type Row = Record<string, unknown>
type Settings = { controls: InventoryControls; rules: StatusRules; restrictionTypes: ConfigItem[]; ownerParties: ConfigItem[] }
type Entry = UnitEvent & { reason?: string }

async function loadSettings(db: Firestore): Promise<Settings> {
  const doc = ((await db.doc(SETTINGS_PATH).get()).data() as { doc?: { lists?: unknown; inventoryControls?: unknown } } | undefined)?.doc
  const lists = sanitizeLists(doc?.lists)
  const statuses = lists.unitStatuses as UnitStatusItem[]
  const rules: StatusRules = {
    holdStatus: statuses.find(s => s.blocked)?.id ?? '',
    availableStatus: statuses.find(s => s.available)?.id ?? '',
    bookableStatuses: statuses.filter(s => s.bookable).map(s => s.id),
  }
  const extra = lists as unknown as { restrictionTypes?: ConfigItem[]; ownerParties?: ConfigItem[] }
  return { controls: sanitizeInventoryControls(doc?.inventoryControls), rules, restrictionTypes: extra.restrictionTypes ?? [], ownerParties: extra.ownerParties ?? [] }
}

const clean = (entry: Entry): Row => Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined))
const toWrite = (patch: Row): Row => Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === null ? FieldValue.delete() : v]))

// Unit patch and its history entries go in one transaction. Reads must already be done.
function commit(db: Firestore, tx: Transaction, unitId: string, patch: Row, entries: Entry[]) {
  tx.update(db.doc(`crm_units/${unitId}`), { ...toWrite(patch), updatedBy: SYSTEM_USER, updated: FieldValue.serverTimestamp() })
  for (const entry of entries) tx.set(db.collection('unit_events').doc(), clean(entry))
}

const unitOf = (id: string, data: Row | undefined): UnitLike => ({ id, ...(data as Omit<UnitLike, 'id'>) })
const ofPlan = (plan: Plan): { patch: Row; entry: Entry } => {
  if (!plan.ok) throw new HttpsError('failed-precondition', plan.reason)
  return { patch: plan.patch, entry: plan.event }
}
const text = (value: unknown, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const hasItem = (items: ConfigItem[], id: string) => items.some(item => item.id === id && item.active)

export const unitControl = onCall(async request => {
  const db = getFirestore()
  const who = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const action = text(data.action, 20)
  const unitId = text(data.unitId, 1000)
  if (!unitId || unitId.includes('/') || typeof data.unitId === 'string' && data.unitId.trim().length > 200) throw new HttpsError('invalid-argument', 'Villa is required')
  const settings = await loadSettings(db)
  const actor: Actor = { email: who.email, name: text(request.auth?.token?.name, 100) || who.email, role: who.role }
  const now = Date.now()

  return db.runTransaction(async tx => {
    const snap = await tx.get(db.doc(`crm_units/${unitId}`))
    if (!snap.exists) throw new HttpsError('not-found', 'Villa not found')
    const unit = unitOf(unitId, snap.data() as Row)
    const { controls, rules } = settings
    const result: Row = { ok: true }
    let patch: Row
    let entry: Entry
    if (action === 'block') {
      if (!rules.holdStatus) throw new HttpsError('failed-precondition', 'No Hold status is set up — ask admin')
      if (!rules.availableStatus) throw new HttpsError('failed-precondition', 'Set an available status in the unit status list')
      ;({ patch, entry } = ofPlan(planBlock(unit, actor, now, controls, rules, text(data.leadId, 200) || undefined)))
      result.until = (patch.block as { until: number }).until
    } else if (action === 'extend') {
      ;({ patch, entry } = ofPlan(planExtend(unit, actor, now, controls)))
      result.until = (patch.block as { until: number }).until
    } else if (action === 'release') {
      if (!rules.availableStatus) throw new HttpsError('failed-precondition', 'Set an available status in the unit status list')
      ;({ patch, entry } = ofPlan(planRelease(unit, actor, now, rules)))
    } else if (action === 'restrict') {
      if (who.role !== 'admin') throw new HttpsError('permission-denied', 'Admins only')
      const typeId = text(data.typeId, 100)
      const reason = text(data.reason)
      if (!hasItem(settings.restrictionTypes, typeId)) throw new HttpsError('invalid-argument', 'Pick a restriction type')
      if (!reason) throw new HttpsError('invalid-argument', 'A reason is required')
      if (unit.restriction) throw new HttpsError('failed-precondition', 'This villa is already restricted')
      patch = { restriction: { typeId, reason, by: actor.email, at: now } }
      entry = { unitId, kind: 'restrict', from: '', to: typeId, by: actor.email, at: now, reason }
    } else if (action === 'allocate') {
      if (who.role !== 'admin') throw new HttpsError('permission-denied', 'Admins only')
      if (unit.ownerParty) throw new HttpsError('failed-precondition', 'Owner is already set. Use an owner transfer approval')
      const party = text(data.ownerParty, 100)
      if (!hasItem(settings.ownerParties, party)) throw new HttpsError('invalid-argument', 'Pick an owner party')
      const share = ownerShare(data.ownerSharePct)
      patch = { ownerParty: party, ...(share === undefined ? {} : { ownerSharePct: share }) }
      entry = { unitId, kind: 'owner', from: '', to: ownerText(party, share), by: actor.email, at: now }
    } else throw new HttpsError('invalid-argument', 'Unknown action')
    commit(db, tx, unitId, patch, [entry])
    return result
  })
})

function ownerShare(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) throw new HttpsError('invalid-argument', 'Share must be 0 to 100')
  return value
}
const ownerText = (party: string, share?: number) => `${party}${share === undefined ? '' : ` ${share}%`}`

export const expireUnitBlocks = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 }, async () => {
  const db = getFirestore()
  const now = Date.now()
  const { rules } = await loadSettings(db)
  const due = await db.collection('crm_units').where('block.until', '<=', now).get()
  for (const doc of due.docs) {
    // Re-read inside the transaction: the holder may have extended or released since the query.
    await db.runTransaction(async tx => {
      const fresh = await tx.get(doc.ref)
      if (!fresh.exists) return
      const [hit] = expiredBlocks([unitOf(doc.id, fresh.data() as Row)], now, rules)
      if (hit) commit(db, tx, doc.id, hit.patch, [hit.event])
    })
  }
})

const sameTime = (a: unknown, b: unknown) => {
  const ms = (v: unknown) => (v && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? (v as { toMillis: () => number }).toMillis() : v)
  return ms(a) === ms(b)
}

// Logs status, track, restriction and owner changes made by people or other triggers.
export const unitHistory = onDocumentUpdated('crm_units/{id}', async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  if (!before || !after) return
  // The stamp is the server's own only if `updated` moved with it. A stamp left from an earlier server write means someone else edited.
  const stale = after.updatedBy === SYSTEM_USER && before.updatedBy === SYSTEM_USER && sameTime(before.updated, after.updated)
  if (after.updatedBy === SYSTEM_USER && !stale) return
  const id = event.params.id
  const by = stale ? '' : typeof after.updatedBy === 'string' ? after.updatedBy : ''
  const entries = trackEvents(unitOf(id, before), unitOf(id, after), by, Date.now())
  if (!entries.length) return
  const db = getFirestore()
  const batch = db.batch()
  for (const entry of entries) batch.set(db.collection('unit_events').doc(), clean(entry))
  await batch.commit()
})

export type UnitApprovalType = 'restriction-lift' | 'owner-transfer'
// by: the approver (or requester) recorded on the entry. reason is kept on the unit_events entry.
export type UnitApprovalPayload = { by: string; reason?: string; ownerParty?: string; ownerSharePct?: number }

export async function applyApprovedUnit(db: Firestore, type: UnitApprovalType, unitId: string, payload: UnitApprovalPayload): Promise<void> {
  const by = normaliseEmail(payload.by) || SYSTEM_USER
  const reason = text(payload.reason) || undefined
  const now = Date.now()
  const settings = type === 'owner-transfer' ? await loadSettings(db) : null
  await db.runTransaction(async tx => {
    const snap = await tx.get(db.doc(`crm_units/${unitId}`))
    if (!snap.exists) throw new HttpsError('not-found', 'Villa not found')
    const unit = unitOf(unitId, snap.data() as Row)
    if (type === 'restriction-lift') {
      if (!unit.restriction) return
      commit(db, tx, unitId, { restriction: null }, [{ unitId, kind: 'lift', from: unit.restriction.typeId, to: '', by, at: now, reason }])
    } else if (type === 'owner-transfer') {
      const party = text(payload.ownerParty, 100)
      if (!hasItem(settings!.ownerParties, party)) throw new HttpsError('invalid-argument', 'Pick an owner party')
      const share = ownerShare(payload.ownerSharePct)
      const from = unit.ownerParty ? ownerText(unit.ownerParty, unit.ownerSharePct == null ? undefined : unit.ownerSharePct) : ''
      commit(db, tx, unitId, { ownerParty: party, ownerSharePct: share ?? null }, [{ unitId, kind: 'owner', from, to: ownerText(party, share), by, at: now, reason }])
    } else throw new HttpsError('invalid-argument', 'Unknown approval type')
  })
}
