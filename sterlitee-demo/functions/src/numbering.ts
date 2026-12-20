// Firestore binding for numberingLib: numbers come only from server transactions on number_counters.
import { getFirestore, type Transaction } from 'firebase-admin/firestore'
import { nextNumber as nextNumberIn, type NumberingEntity } from './crm/numberingLib'

export * from './crm/numberingLib'

export const COUNTERS = 'number_counters'

// Call inside db.runTransaction, before any write of the same transaction.
export function nextNumber(tx: Transaction, entity: NumberingEntity, series: string, at: Date | number | string, project?: string): Promise<string> {
  const db = getFirestore()
  return nextNumberIn(tx, id => db.collection(COUNTERS).doc(id), entity, series, at, project)
}
