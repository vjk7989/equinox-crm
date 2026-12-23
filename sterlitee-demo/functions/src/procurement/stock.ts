// Stores (R9.7): issues to a project, reversal of an issue, count adjustments, transfers and reorder levels.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { resolveTags } from '../crm/entityLib'
import { istToday } from '../crm/receiptLib'
import { loadFinanceContext } from '../finance/financeAccess'
import { nextNumber } from '../numbering'
import { requireActor } from '../hr/auth'
import { MAX_LINES, milli, validQty, type ProcSettings } from './procLib'
import { isLow, levelRef, planMoves, type Level, type Move } from './stockLib'
import { bad, caller, dataOf, dateOf, idOf, refused, text, type Row, type Need } from './store'

const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

const linesOf = (raw: unknown) => {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_LINES) throw bad(`Give 1 to ${MAX_LINES} lines`)
  const lines = (raw as Row[]).map(row => {
    if (!validQty(row?.qty)) throw bad('Give a quantity for every line')
    return { itemId: idOf(row.itemId, 'Item'), qty: row.qty }
  })
  if (new Set(lines.map(line => line.itemId)).size !== lines.length) throw bad('Each item goes on one line')
  return lines
}
const storeOf = (settings: ProcSettings, value: unknown) => {
  const id = idOf(value, 'Store')
  if (!settings.stores.some(store => store.id === id)) throw bad('Store is not valid')
  return id
}
// A repeated call with the same key gets the first answer back and changes nothing.
async function once<T>(db: Firestore, by: string, retryKey: unknown, request: unknown, work: (tx: Transaction) => Promise<T>): Promise<T> {
  const ref = db.doc(`stock_keys/${by}_${idOf(retryKey, 'Retry key')}`)
  const input = JSON.stringify(request)
  return db.runTransaction(async tx => {
    const done = (await tx.get(ref)).data()
    if (done) {
      if (done.input !== input) throw new HttpsError('already-exists', 'This retry key was used for a different change')
      return done.result as T
    }
    const result = await work(tx)
    tx.set(ref, { input, result, at: new Date().toISOString() })
    return result
  })
}

// Request: { retryKey?, storeId, projectId, villaId?, issuedTo, date, note?, lines: [{ itemId, qty }] }. The screens always send the key.
export const procStockIssue = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const storeId = storeOf(settings, data.storeId)
  const issuedTo = text(data.issuedTo, 100)
  if (!issuedTo) throw bad('Say who the material was issued to')
  const date = dateOf(data.date, 'Issue date')
  if (date > istToday()) throw bad('Material cannot be issued in the future')
  const lines = linesOf(data.lines)
  const ctx = await loadFinanceContext(db)
  const tagged = resolveTags(ctx, { projectId: data.projectId })
  if (!tagged.ok) throw bad(tagged.error)
  if (!ctx.lists.projects.some(project => project.id === tagged.tags.projectId)) throw bad('That project does not exist')
  const entity = ctx.entities.find(item => item.id === tagged.tags.entityId) ?? ctx.entities[0]
  const villaId = data.villaId ? idOf(data.villaId, 'Villa') : ''
  if (villaId && (await db.doc(`crm_units/${villaId}`).get()).data()?.project !== tagged.tags.projectId) throw bad('Choose a villa of this project')
  const slip = db.collection('stock_moves').doc().id
  const issue = async (tx: Transaction) => {
    const held = await Promise.all(lines.map(async line => (await tx.get(levelRef(db, storeId, line.itemId))).data() as Level | undefined))
    const moves = lines.map((line, index): Move => {
      const level = held[index]
      if (!level) throw refused('An item is not held in this store')
      return {
        id: `${slip}-${line.itemId}`, storeId, itemId: line.itemId, name: level.name, unitId: level.unitId, qty: -line.qty,
        kind: 'issue', ref: '', projectId: tagged.tags.projectId, ...(villaId ? { villaId } : {}), date, note: `${issuedTo}${data.note ? `: ${text(data.note, 500)}` : ''}`,
      }
    })
    const write = await planMoves(tx, db, settings, actor.email, moves)
    // The slip number is taken last: it writes, and every read must come first.
    const number = await nextNumber(tx, entity, 'issue', istToday(), tagged.tags.projectId)
    for (const move of moves) move.ref = number
    write()
    return { number, moveIds: moves.map(move => move.id) }
  }
  return data.retryKey === undefined ? db.runTransaction(issue) : once(db, actor.email, data.retryKey, ['issue', storeId, data.projectId, villaId, issuedTo, date, data.note ?? '', lines], issue)
})

// Request: { moveId, reason }. Puts an issue back by adding the opposite move, once.
export const procStockReverse = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const moveId = idOf(data.moveId, 'Stock move')
  const reason = text(data.reason, 500)
  if (!reason) throw bad('Give a reason')
  return db.runTransaction(async tx => {
    const move = (await tx.get(db.doc(`stock_moves/${moveId}`))).data() as Move | undefined
    if (!move) throw new HttpsError('not-found', 'Stock move not found')
    if (move.kind !== 'issue') throw refused('Only an issue is reversed here; a receipt is reversed by cancelling it')
    if ((await tx.get(db.doc(`stock_moves/rev-${moveId}`))).exists) throw refused('This issue has already been reversed')
    const write = await planMoves(tx, db, settings, actor.email, [{
      id: `rev-${moveId}`, storeId: move.storeId, itemId: move.itemId, name: move.name, unitId: move.unitId, qty: -move.qty,
      kind: 'reversal', ref: move.ref, projectId: move.projectId, ...(move.villaId ? { villaId: move.villaId } : {}), date: istToday(), note: reason,
    }])
    write()
    return { id: `rev-${moveId}` }
  })
})

// Request: { retryKey, storeId, itemId, countedQty, expectedQty, reason }. Sets the stock to what was counted, as a move
// for the difference; also how an opening balance is entered. expectedQty is what the system showed the counter.
export const procStockAdjust = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const storeId = storeOf(settings, data.storeId)
  const itemId = idOf(data.itemId, 'Item')
  const { countedQty, expectedQty } = data
  if (countedQty !== 0 && !validQty(countedQty)) throw bad('Counted quantity is not valid')
  const reason = text(data.reason, 500)
  if (!reason) throw bad('Give a reason')
  const id = db.collection('stock_moves').doc().id
  return once(db, actor.email, data.retryKey, ['adjust', storeId, itemId, countedQty, expectedQty, reason], async tx => {
    const level = (await tx.get(levelRef(db, storeId, itemId))).data() as Level | undefined
    const item = level ?? (await tx.get(db.doc(`proc_items/${itemId}`))).data()
    if (!item) throw new HttpsError('not-found', 'Item not found')
    const held = level?.qty ?? 0
    if (expectedQty !== held) throw new HttpsError('aborted', 'The stock has changed since it was counted. Reload and count again.')
    const change = (milli(countedQty) - milli(held)) / 1000
    if (!change) throw refused('The count matches the stock already')
    const write = await planMoves(tx, db, settings, actor.email, [{
      id, storeId, itemId, name: String(item.name), unitId: String(item.unitId), qty: change,
      kind: 'adjustment', ref: '', projectId: '', date: istToday(), note: reason,
    }])
    write()
    return { id, qty: countedQty }
  })
})

// Request: { retryKey, fromStoreId, toStoreId, date, note?, lines: [{ itemId, qty }] }. Both sides change together or not at all.
export const procStockTransfer = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const from = storeOf(settings, data.fromStoreId)
  const to = storeOf(settings, data.toStoreId)
  if (from === to) throw bad('Choose two different stores')
  if (!settings.stores.some(store => store.id === to && store.active)) throw bad('That store is closed')
  const date = dateOf(data.date, 'Transfer date')
  if (date > istToday()) throw bad('Material cannot be moved in the future')
  const note = text(data.note, 500)
  const lines = linesOf(data.lines)
  const id = db.collection('stock_moves').doc().id
  return once(db, actor.email, data.retryKey, ['transfer', from, to, date, note, lines], async tx => {
    const held = await Promise.all(lines.map(async line => (await tx.get(levelRef(db, from, line.itemId))).data() as Level | undefined))
    const moves = lines.flatMap((line, index): Move[] => {
      const level = held[index]
      if (!level) throw refused('An item is not held in this store')
      const side = { itemId: line.itemId, name: level.name, unitId: level.unitId, kind: 'transfer' as const, ref: id, projectId: '', date, note }
      return [{ ...side, id: `${id}-out-${line.itemId}`, storeId: from, qty: -line.qty }, { ...side, id: `${id}-in-${line.itemId}`, storeId: to, qty: line.qty }]
    })
    const write = await planMoves(tx, db, settings, actor.email, moves)
    write()
    return { id, moveIds: moves.map(move => move.id) }
  })
})

// Request: { storeId, itemId, reorderQty, version? }. 0 turns the alert off; version is the level's reorderVersion.
export const procReorderSet = onCall(async request => {
  const { db, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const storeId = idOf(data.storeId, 'Store')
  if (!settings.stores.some(store => store.id === storeId)) throw bad('Store is not valid')
  const itemId = idOf(data.itemId, 'Item')
  const reorderQty = data.reorderQty
  if (reorderQty !== 0 && !validQty(reorderQty)) throw bad('Reorder quantity is not valid')
  return db.runTransaction(async tx => {
    const old = (await tx.get(levelRef(db, storeId, itemId))).data() as Level | undefined
    const item = (await tx.get(db.doc(`proc_items/${itemId}`))).data()
    if (!old && !item) throw new HttpsError('not-found', 'Item not found')
    if ((data.version ?? 0) !== (old?.reorderVersion ?? 0)) throw new HttpsError('aborted', 'Someone else changed this level. Reload and try again.')
    const qty = old?.qty ?? 0
    const version = (old?.reorderVersion ?? 0) + 1
    tx.set(levelRef(db, storeId, itemId), {
      storeId, itemId, name: old?.name ?? String(item!.name), unitId: old?.unitId ?? String(item!.unitId), qty, reorderQty, reorderVersion: version, low: isLow(qty, reorderQty), updatedAt: new Date().toISOString(),
    })
    return { version }
  })
})
