// Team scope: each CRM row names who may see it, so the rules need no role lookup per row. Server-written only.
import type { Firestore, Transaction } from 'firebase-admin/firestore'

export const TEAM_COLLECTIONS = ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks']
const BATCH = 400

const clean = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

// The executive and their reporting manager.
export const visibleToFor = (execEmail: unknown, managerEmail: unknown): string[] => [...new Set([clean(execEmail), clean(managerEmail)].filter(Boolean))]

const stamped = (current: unknown, next: string[]) => Array.isArray(current) && current.length === next.length && next.every((email, index) => current[index] === email)

// The manager named by one person's HR records. Exited records count only when the person has no other.
export function managerFrom(records: Record<string, unknown>[]): string {
  const active = records.filter(record => record.status !== 'exited')
  return (active.length ? active : records).map(record => clean(record.managerEmail)).find(Boolean) ?? ''
}

async function managerOf(db: Firestore, execEmail: unknown, tx?: Transaction): Promise<string> {
  const email = clean(execEmail)
  if (!email) return ''
  const query = db.collection('hr_employees').where('email', '==', email)
  return managerFrom((await (tx ? tx.get(query) : query.get())).docs.map(row => row.data()))
}

type Row = Record<string, unknown>

// A row is looked at when it is new, changes hands or has no stamp; other writes (including the stamp itself) cost no read.
// Events can be late or out of order, so the stamp comes from the row as it is now.
export async function stampRow(db: Firestore, path: string, before: Row | undefined, after: Row | undefined): Promise<boolean> {
  if (!after || (before && clean(before.execEmail) === clean(after.execEmail) && after.visibleTo !== undefined)) return false
  return db.runTransaction(async tx => {
    const ref = db.doc(path)
    const current = (await tx.get(ref)).data()
    if (!current) return false
    const next = visibleToFor(current.execEmail, await managerOf(db, current.execEmail, tx))
    if (stamped(current.visibleTo, next)) return false
    tx.update(ref, { visibleTo: next })
    return true
  })
}

// Restamps every row of the executives whose reporting line an HR change touched.
export async function restampTeam(db: Firestore, before: Row | undefined, after: Row | undefined): Promise<number> {
  if (clean(before?.email) === clean(after?.email) && clean(before?.managerEmail) === clean(after?.managerEmail)) return 0
  let count = 0
  for (const email of new Set([clean(before?.email), clean(after?.email)].filter(Boolean))) {
    const next = visibleToFor(email, await managerOf(db, email))
    const stale = (row: Row | undefined) => !!row && clean(row.execEmail) === email && !stamped(row.visibleTo, next)
    for (const name of TEAM_COLLECTIONS) {
      // The whole collection: a query cannot match an executive stored with capitals. Reporting lines change rarely.
      const refs = (await db.collection(name).get()).docs.filter(row => stale(row.data())).map(row => row.ref)
      for (let start = 0; start < refs.length; start += BATCH) {
        // Re-read, so a row that changed hands meanwhile keeps its new team.
        count += await db.runTransaction(async tx => {
          const rows = await Promise.all(refs.slice(start, start + BATCH).map(ref => tx.get(ref)))
          const due = rows.filter(row => stale(row.data()))
          for (const row of due) tx.update(row.ref, { visibleTo: next })
          return due.length
        })
      }
    }
  }
  return count
}
