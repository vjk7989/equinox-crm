// Items and requisitions (R9.3). Nothing is deleted; every save checks the version.
import type { Firestore } from 'firebase-admin/firestore'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { resolveTags } from '../crm/entityLib'
import { istToday } from '../crm/receiptLib'
import { submitServerApproval } from '../crmApprovals'
import { loadFinanceContext } from '../finance/financeAccess'
import { nextNumber } from '../numbering'
import { requireActor } from '../hr/auth'
import { keepItems, lineAmount, MAX_LINES, MAX_PAISE, REQUISITION_APPROVAL, REQUISITION_CHAIN, sanitizeProcSettings, validQty, validRate, type Line } from './procLib'
import { bad, caller, closeStale, standing, dataOf, dateOf, denied, idOf, may, refused, sameRev, settingsRef, text, type History, type Row, type Need } from './store'
import { dayText } from '../lib'
import { publishPageRoles } from '../pageRoles'

export type RequisitionLine = Line & { categoryId: string; estRatePaise: number; amountPaise: number }
export type Requisition = {
  number: string; projectId: string; entityId: string; neededBy: string; note: string; lines: RequisitionLine[]; totalPaise: number; categoryIds: string[]
  status: 'draft' | 'pending-approval' | 'approved' | 'rejected' | 'cancelled'; approvalId?: string; version: number; history: History[]; createdBy: string; createdAt: string
}

export const stamp = (by: string, action: string, note = ''): History => ({ at: new Date().toISOString(), by, action, ...(note ? { note } : {}) })

const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

export const procSettingsSave = onCall(async request => {
  const { db, actor } = await signedIn(request, 'admin')
  const data = dataOf(request)
  for (const [key, label] of [['qtyTolerancePct', 'Quantity tolerance'], ['amountTolerancePct', 'Amount tolerance'], ['priceAlertPct', 'Price alert']] as const) {
    const value = data[key]
    if (value !== undefined && !(typeof value === 'number' && value >= 0 && value <= 100)) throw bad(`${label} must be a number from 0 to 100`)
  }
  return db.runTransaction(async tx => {
    const stored = (await tx.get(settingsRef(db))).data() ?? {}
    const version = Number(stored.version ?? 0)
    if (data.version !== version) throw new HttpsError('aborted', 'Someone else changed these settings. Reload and try again.')
    const previous = sanitizeProcSettings(stored)
    const next = sanitizeProcSettings({ ...previous, ...data })
    // The menu shows the Purchase page to every role named here. Admin has it anyway.
    publishPageRoles(tx, db, 'purchaseRoles', [...new Set([...next.requestRoles, ...next.buyRoles, ...next.viewRoles, ...next.storeRoles])].filter(role => role !== 'admin'))
    tx.set(settingsRef(db), { ...next, units: keepItems(next.units, previous.units), categories: keepItems(next.categories, previous.categories), stores: keepItems(next.stores, previous.stores), kycDocs: keepItems(next.kycDocs, previous.kycDocs), version: version + 1, updatedBy: actor.email, updatedAt: new Date().toISOString() })
    return { version: version + 1 }
  })
})

// Request: { id?, version?, name, categoryId, unitId, gstRateBp, hsn?, active? }.
export const procItemSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const ref = data.id ? db.doc(`proc_items/${idOf(data.id, 'Item')}`) : db.collection('proc_items').doc()
  return db.runTransaction(async tx => {
    const old = data.id ? (await tx.get(ref)).data() : undefined
    if (data.id && !old) throw new HttpsError('not-found', 'Item not found')
    if (old) sameRev(old, data.version)
    // What a change leaves out stays as stored.
    const next: Row = { gstRateBp: 0, hsn: '', active: true, ...old, ...data }
    const name = text(next.name)
    if (!name) throw bad('Name is required')
    const gstRateBp = next.gstRateBp
    if (!Number.isInteger(gstRateBp) || (gstRateBp as number) < 0 || (gstRateBp as number) > 10_000) throw bad('GST rate must be 0 to 10000 basis points')
    for (const [list, value, current, label] of [[settings.categories, next.categoryId, old?.categoryId, 'Category'], [settings.units, next.unitId, old?.unitId, 'Unit']] as const) {
      if (!list.some(row => row.id === value && (row.active || row.id === current))) throw bad(`${label} is not valid`)
    }
    const version = Number(old?.version ?? 0) + 1
    tx.set(ref, { name, categoryId: next.categoryId, unitId: next.unitId, gstRateBp, hsn: text(next.hsn, 20), active: next.active !== false, version, createdBy: old?.createdBy ?? actor.email, updatedBy: actor.email, updatedAt: new Date().toISOString() })
    return { id: ref.id, version }
  })
})

async function linesOf(db: Firestore, raw: unknown, kept: Set<string>): Promise<RequisitionLine[]> {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_LINES) throw bad(`Give 1 to ${MAX_LINES} lines`)
  const lines: RequisitionLine[] = []
  for (const value of raw as Row[]) {
    const itemId = idOf(value?.itemId, 'Item')
    if (lines.some(line => line.itemId === itemId)) throw bad('Each item goes on one line')
    const item = (await db.doc(`proc_items/${itemId}`).get()).data()
    if (!item || (item.active === false && !kept.has(itemId))) throw bad('Choose an active item')
    if (!validQty(value.qty)) throw bad('Quantity must be more than zero, with at most three decimals')
    if (!validRate(value.estRatePaise)) throw bad('Estimated rate must be whole paise, more than zero')
    lines.push({ itemId, name: String(item.name), categoryId: String(item.categoryId), unitId: String(item.unitId), qty: value.qty, estRatePaise: value.estRatePaise, amountPaise: lineAmount(value.qty, value.estRatePaise) })
  }
  return lines
}

// Request: { id?, version?, projectId, neededBy, note?, lines: [{ itemId, qty, estRatePaise }] }. Saving always leaves a draft.
export const procRequisitionSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'request')
  const data = dataOf(request)
  const ref = data.id ? db.doc(`requisitions/${idOf(data.id, 'Requisition')}`) : db.collection('requisitions').doc()
  const ctx = await loadFinanceContext(db)
  const tagged = resolveTags(ctx, { projectId: data.projectId })
  if (!tagged.ok) throw bad(tagged.error)
  if (!ctx.lists.projects.some(project => project.id === tagged.tags.projectId)) throw bad('That project does not exist')
  const neededBy = dateOf(data.neededBy, 'Needed-by date')
  const before = data.id ? (await ref.get()).data() as Requisition | undefined : undefined
  const lines = await linesOf(db, data.lines, new Set(before?.lines.map(line => line.itemId)))
  const totalPaise = lines.reduce((sum, line) => sum + line.amountPaise, 0)
  if (totalPaise > MAX_PAISE) throw bad('The total is too large')
  const entity = ctx.entities.find(item => item.id === tagged.tags.entityId) ?? ctx.entities[0]
  return db.runTransaction(async tx => {
    const old = data.id ? (await tx.get(ref)).data() as Requisition | undefined : undefined
    if (data.id && !old) throw new HttpsError('not-found', 'Requisition not found')
    if (old) {
      if (old.createdBy !== actor.email && !may(actor, settings, 'buy')) throw denied()
      sameRev(old, data.version)
      if (old.status !== 'draft' && old.status !== 'rejected') throw refused('Only a draft or rejected requisition can be changed')
      if (old.projectId !== tagged.tags.projectId) throw refused('The project of a requisition cannot change')
    }
    const number = old?.number ?? await nextNumber(tx, entity, 'requisition', istToday(), tagged.tags.projectId)
    const version = (old?.version ?? 0) + 1
    tx.set(ref, {
      number, projectId: tagged.tags.projectId, entityId: tagged.tags.entityId, neededBy, note: data.note === undefined ? old?.note ?? '' : text(data.note, 500), lines, totalPaise, categoryIds: [...new Set(lines.map(line => line.categoryId))], status: 'draft', version,
      history: [...(old?.history ?? []), stamp(actor.email, old ? 'change' : 'create')], createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? new Date().toISOString(),
    })
    return { id: ref.id, number, version }
  })
})

// Request: { id, version }. Sends a draft for approval; if the approval cannot be raised it stays a draft.
export const procRequisitionSubmit = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'request')
  const data = dataOf(request)
  const id = idOf(data.id, 'Requisition')
  const ref = db.doc(`requisitions/${id}`)
  const found = await db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Requisition | undefined
    if (!old) throw new HttpsError('not-found', 'Requisition not found')
    if (old.createdBy !== actor.email && !may(actor, settings, 'buy')) throw denied()
    sameRev(old, data.version)
    if (old.status !== 'draft') throw refused('Only a draft can be sent for approval')
    const close = await closeStale(tx, db, REQUISITION_APPROVAL, id, actor.email)
    close()
    tx.update(ref, { status: 'pending-approval', version: old.version + 1, history: [...old.history, stamp(actor.email, 'submit')] })
    return old
  })
  try {
    const approval = await submitServerApproval(db, { type: REQUISITION_APPROVAL, subjectId: id, amount: found.totalPaise, requestedBy: actor.email, summary: `Requisition ${found.number}: ${found.lines.length} item(s), needed by ${dayText(found.neededBy)}` })
    await ref.update({ approvalId: approval.id })
    return { id, approvalId: approval.id, version: found.version + 1 }
  } catch (error) {
    await ref.update({ status: 'draft' })
    throw error
  }
})

// Request: { id, version, reason }. A requisition with a live order cannot be cancelled.
export const procRequisitionCancel = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'request')
  const data = dataOf(request)
  const id = idOf(data.id, 'Requisition')
  const reason = text(data.reason, 500)
  if (!reason) throw bad('Give a reason')
  return db.runTransaction(async tx => {
    const ref = db.doc(`requisitions/${id}`)
    const old = (await tx.get(ref)).data() as Requisition | undefined
    if (!old) throw new HttpsError('not-found', 'Requisition not found')
    if (old.createdBy !== actor.email && !may(actor, settings, 'buy')) throw denied()
    sameRev(old, data.version)
    if (old.status === 'cancelled') throw refused('It is already cancelled')
    const orders = await tx.get(db.collection('purchase_orders').where('requisitionId', '==', id))
    for (const order of orders.docs) {
      if (await standing(tx, db, order.id, order.data().status)) throw refused('It has purchase orders that are live or have received goods')
    }
    tx.update(ref, { status: 'cancelled', version: old.version + 1, history: [...old.history, stamp(actor.email, 'cancel', reason)] })
    return { id, version: old.version + 1 }
  })
})

const COLLECTIONS = { item: 'proc_items', requisition: 'requisitions', rfq: 'rfqs', order: 'purchase_orders', grn: 'grns', level: 'stock_levels', move: 'stock_moves' } as const

// Request: { kind: item|requisition|rfq|order|grn|level|move }.
export const procList = onCall(async request => {
  const { db, actor, settings, version } = await signedIn(request, 'view')
  const kind = String(dataOf(request).kind)
  if (!Object.prototype.hasOwnProperty.call(COLLECTIONS, kind)) throw bad('Kind is not valid')
  const snaps = await db.collection(COLLECTIONS[kind as keyof typeof COLLECTIONS]).get()
  const rows: Row[] = snaps.docs.map(snap => ({ id: snap.id, ...snap.data() }))
  // The pages read nothing else, so what their forms list and name comes with the rows.
  const [ctx, access] = await Promise.all([loadFinanceContext(db), db.doc('shared_documents/access').get()])
  const users = (access.data()?.doc?.users ?? []) as { email?: string; name?: string }[]
  const names = Object.fromEntries(users.filter(user => user.email && user.name).map(user => [String(user.email).toLowerCase(), String(user.name)]))
  // Roles the admin added, for the role choices in the settings.
  const roles = ((access.data()?.doc?.roles ?? []) as { id?: string; label?: string }[]).filter(role => role.id).map(role => ({ id: String(role.id), label: String(role.label ?? role.id) }))
  rows.sort((a, b) => String(b.createdAt ?? b.updatedAt ?? '').localeCompare(String(a.createdAt ?? a.updatedAt ?? '')))
  // Stock is issued to a villa, so the store screens get the villas to pick from and to name.
  const villas = kind === 'level' || kind === 'move'
    ? (await db.collection('crm_units').get()).docs.map(snap => ({ id: snap.id, label: String(snap.data().unitNo ?? snap.id), projectId: String(snap.data().project ?? '') }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    : undefined
  return {
    ...(villas ? { villas } : {}),
    rows: rows.slice(0, 500), more: rows.length > 500, settings, projects: ctx.lists.projects, names, me: actor.email, isAdmin: actor.isAdmin, ...(actor.isAdmin ? { version, roles } : {}),
    can: { request: may(actor, settings, 'request'), buy: may(actor, settings, 'buy'), store: may(actor, settings, 'store') },
  }
})

registerApproval(REQUISITION_APPROVAL, REQUISITION_CHAIN, {
  collection: 'requisitions',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by) => {
    const ref = db.doc(`requisitions/${approval.subjectId}`)
    const found = (await tx.get(ref)).data() as Requisition | undefined
    // The amount guards against an approval raised for an earlier form of the requisition.
    if (!found || found.status !== 'pending-approval' || found.totalPaise !== approval.amount) throw refused('This requisition is no longer waiting for this approval')
    tx.update(ref, { status: 'approved', version: found.version + 1, history: [...found.history, stamp(by, 'approve')] })
  },
  reject: async (tx, db, approval, by) => {
    const ref = db.doc(`requisitions/${approval.subjectId}`)
    const found = (await tx.get(ref)).data() as Requisition | undefined
    if (found?.status === 'pending-approval') tx.update(ref, { status: 'rejected', version: found.version + 1, history: [...found.history, stamp(by, 'reject')] })
  },
})
