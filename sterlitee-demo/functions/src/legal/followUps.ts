// What reminders may be raised for a record, and taking back the ones already sent when the record changes.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import type { LegalSettings } from './legalLib'
import type { Case, Obligation } from './registers'

export type Item = Obligation | Case
export type Target = { collection: 'legal_obligations' | 'legal_cases'; itemId: string; sub: string; label: string; date: string; steps: number[] }
export const PLAIN_TITLE = 'A legal reminder needs your attention'

// What may be reminded about in this record now.
export function targetsOf(collection: Target['collection'], itemId: string, item: Item, settings: LegalSettings): Target[] {
  if (item.archived) return []
  if (collection === 'legal_obligations') {
    const found = item as Obligation
    return found.status === 'open' ? [{ collection, itemId, sub: '', label: 'Legal obligation due', date: found.dueDate, steps: settings.reminderDays }] : []
  }
  const found = item as Case
  if (found.status === 'closed') return []
  return (found.hearings ?? []).filter(row => !row.cancelled && !row.outcome)
    .map(row => ({ collection, itemId, sub: row.id, label: 'Court hearing', date: row.date, steps: settings.hearingDays }))
}

// Call before the transaction's first write; run what it returns with the other writes.
// An open task whose date no longer stands is archived. A restricted record keeps no task and no words in notices already sent.
export async function followUps(tx: Transaction, db: Firestore, collection: Target['collection'], itemId: string, next: Item, settings: LegalSettings): Promise<() => void> {
  const sent = (await tx.get(db.collection('legal_reminders').where('itemId', '==', itemId))).docs
  const live = targetsOf(collection, itemId, next, settings)
  const stale = sent.filter(marker => next.restricted || !live.some(target => target.sub === String(marker.data().sub ?? '') && target.date === marker.data().date))
  const tasks = await Promise.all(stale.map(marker => tx.get(db.doc(`crm_tasks/${marker.id}`))))
  const notices = !next.restricted ? [] : await Promise.all(sent.flatMap(marker => ((marker.data().people ?? []) as string[]).map(email => tx.get(db.doc(`notifications/${marker.id}-${email}`)))))
  return () => {
    for (const task of tasks) {
      if (task.exists && task.data()?.status !== 'Done' && task.data()?.archived !== true) tx.update(db.doc(`crm_tasks/${task.id}`), { archived: true, archivedAt: new Date().toISOString() })
    }
    for (const notice of notices) if (notice.exists) tx.update(db.doc(`notifications/${notice.id}`), { title: PLAIN_TITLE })
  }
}
