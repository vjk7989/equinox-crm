// The stock ledger (R9.7): moves are only ever added, and each level is the running total changed in the same transaction.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { emailsWithRole } from '../crm/notifyLib'
import { goneEmails } from '../tasks/access'
import { milli, type ProcSettings } from './procLib'
import { refused } from './store'

export type Move = {
  id: string; storeId: string; itemId: string; name: string; unitId: string; qty: number
  kind: 'receipt' | 'issue' | 'reversal' | 'adjustment' | 'transfer'; ref: string; projectId: string; date: string; note: string
  // The villa an issue went to; absent when it went to the project. unitId is the unit of measure.
  villaId?: string
}
export type Level = { storeId: string; itemId: string; name: string; unitId: string; qty: number; reorderQty: number; reorderVersion: number; low: boolean; updatedAt: string }

export const levelRef = (db: Firestore, storeId: string, itemId: string) => db.doc(`stock_levels/${storeId}_${itemId}`)
export const isLow = (qty: number, reorderQty: number) => reorderQty > 0 && qty <= reorderQty

// Reads everything it needs and returns the writes, so the caller can finish its own reads first.
export async function planMoves(tx: Transaction, db: Firestore, settings: ProcSettings, by: string, moves: Move[]): Promise<() => void> {
  const totals = new Map<string, Move[]>()
  for (const move of moves) {
    const key = `${move.storeId}_${move.itemId}`
    totals.set(key, [...(totals.get(key) ?? []), move])
  }
  const now = new Date().toISOString()
  const levels: Level[] = []
  const alerts: { id: string; title: string }[] = []
  for (const group of totals.values()) {
    const { storeId, itemId, name, unitId } = group[0]
    const store = settings.stores.find(row => row.id === storeId)?.label ?? storeId
    const old = (await tx.get(levelRef(db, storeId, itemId))).data() as Level | undefined
    if (old && old.unitId !== unitId) throw refused(`${name} is held in another unit in ${store}`)
    const before = old?.qty ?? 0
    const qty = (milli(before) + group.reduce((sum, move) => sum + milli(move.qty), 0)) / 1000
    if (qty < 0) throw refused(`Not enough ${name} in ${store}`)
    const reorderQty = old?.reorderQty ?? 0
    levels.push({ storeId, itemId, name, unitId, qty, reorderQty, reorderVersion: old?.reorderVersion ?? 0, low: isLow(qty, reorderQty), updatedAt: now })
    // Told once, on the move that takes the level down to the reorder quantity.
    if (isLow(qty, reorderQty) && !isLow(before, reorderQty)) {
      const unit = settings.units.find(row => row.id === unitId)?.label ?? unitId
      alerts.push({ id: `stock-low-${group[0].id}`, title: `Reorder ${name}: ${qty} ${unit} left in ${store}` })
    }
  }
  let people: string[] = []
  if (alerts.length) {
    const access = (await tx.get(db.doc('shared_documents/access'))).data()
    const gone = await goneEmails(db)
    const holders = (roles: string[]) => [...new Set(roles.flatMap(role => emailsWithRole(access, role)))].filter(email => !gone.has(email))
    people = holders([...settings.storeRoles, ...settings.buyRoles])
    if (!people.length) people = holders(['admin'])
  }
  return () => {
    for (const { id, ...move } of moves) tx.set(db.doc(`stock_moves/${id}`), { ...move, by, createdAt: now })
    for (const level of levels) tx.set(levelRef(db, level.storeId, level.itemId), level)
    for (const alert of alerts) {
      for (const toEmail of people) tx.set(db.doc(`notifications/${alert.id}-${toEmail}`), { toEmail, kind: 'stock_reorder', leadId: '', title: alert.title, at: now, read: false })
    }
  }
}
