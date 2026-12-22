// Global search (R6.4) over what the caller could open under firestore.rules.
import '../options'
import { getFirestore, type Firestore, type Query } from 'firebase-admin/firestore'
import { onCall } from 'firebase-functions/v2/https'
import { mayFinance, sanitizeFinance } from '../crm/financeSettingsLib'
import { requireActor, type Actor } from '../hr/auth'
import { accessOf } from './access'
import { asksForNumber, cases, hitOf, parseQuery, type Hit, type Kind } from './searchLib'

type Row = Record<string, unknown> & { id: string }

// Reads are bounded: this many per prefix query and per scoped person's collection. More are read than are shown,
// so archived rows do not crowd out live ones.
export const RESULT_LIMIT = 10
export const PREFIX_LIMIT = 50
export const SCOPE_LIMIT = 2000

const applicant = (row: Record<string, unknown>) => (row.applicants as { name?: unknown; email?: unknown; phone?: unknown }[] | undefined)?.[0] ?? {}

const LEADS: Kind = { kind: 'lead', collection: 'crm_leads', title: row => row.name, subtitle: row => row.exec, email: row => row.email, phone: row => row.phone, names: ['name'] }
const DEALS: Kind = { kind: 'deal', collection: 'crm_deals', title: row => row.customer, subtitle: row => row.stage, email: row => row.email, phone: row => row.phone, names: ['customer'] }
const TASKS: Kind = { kind: 'task', collection: 'crm_tasks', title: row => row.title, subtitle: row => row.status, names: ['title'] }
// A customer's name sits inside a list, which Firestore cannot search by prefix.
const CUSTOMERS: Kind = { kind: 'customer', collection: 'crm_customers', title: row => applicant(row).name, subtitle: row => row.execEmail, email: row => applicant(row).email, phone: row => applicant(row).phone, names: [] }
const UNITS: Kind = { kind: 'unit', collection: 'crm_units', title: row => row.unitNo, subtitle: row => row.status, names: ['unitNo'] }
const PARTNERS: Kind = { kind: 'partner', collection: 'crm_partners', title: row => row.name, subtitle: row => row.kind, names: ['name'] }

export async function searchAll(db: Firestore, actor: Actor, raw: unknown) {
  const query = parseQuery(raw)
  if (query.text.length < 2) return { results: [] as Hit[], capped: false, phoneSearchOff: false }
  const doc = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc ?? {}) as Record<string, unknown>
  const access = await accessOf(db, actor, doc)
  if (access.masked && asksForNumber(query.text)) return { results: [] as Hit[], capped: false, phoneSearchOff: true }

  let capped = false
  const read = async (found: Query, limit: number): Promise<Row[]> => {
    const docs = (await found.limit(limit).get()).docs
    if (docs.length >= limit) capped = true
    return docs.map(row => ({ ...row.data(), id: row.id }))
  }
  const prefix = (kind: Kind, field: string, value: string) => read(db.collection(kind.collection).where(field, '>=', value).where(field, '<', `${value}\uf8ff`), PREFIX_LIMIT)

  // Rows by prefix, for someone who may read the whole collection.
  const byPrefix = (kind: Kind) => {
    const found = kind.names.flatMap(field => cases(query.text).map(value => prefix(kind, field, value)))
    if (kind.names.length && kind.email && !query.text.includes(' ')) found.push(...[...new Set([query.text, query.lower])].map(value => prefix(kind, 'email', value)))
    if (kind.phone && query.phone && !access.masked) {
      // Customers keep their numbers in a list, so only the whole number finds them.
      found.push(kind === CUSTOMERS ? read(db.collection(kind.collection).where('phones', 'array-contains', query.phone), PREFIX_LIMIT) : prefix(kind, 'phone', query.phone))
    }
    return Promise.all(found).then(lists => lists.flat())
  }
  // Scoped people search their own rows, filtered on one field so no composite index is needed.
  const scoped = (kind: Kind, field: string, op: '==' | 'array-contains') => read(db.collection(kind.collection).where(field, op, actor.email), SCOPE_LIMIT)

  const searches: [Kind, Promise<Row[]>][] = [[UNITS, byPrefix(UNITS)]]
  if (access.crmReader) {
    for (const kind of [LEADS, DEALS, TASKS]) {
      searches.push([kind, access.ownOnly ? scoped(kind, 'execEmail', '==') : access.teamOnly ? scoped(kind, 'visibleTo', 'array-contains') : byPrefix(kind)])
    }
  }
  // The customer rules have no team scope.
  if (access.staffP4) searches.push([CUSTOMERS, access.ownOnly ? scoped(CUSTOMERS, 'execEmail', '==') : byPrefix(CUSTOMERS)])
  // partnerDesk() in the rules.
  if (actor.isAdmin || (access.finance && mayFinance(actor.role, 'commission', sanitizeFinance(doc.finance)))) searches.push([PARTNERS, byPrefix(PARTNERS)])

  const results = (await Promise.all(searches.map(async ([kind, rows]) => {
    const hits = new Map<string, Hit>()
    for (const row of await rows) {
      const hit = hitOf(kind, row, query, access.masked)
      if (hit) hits.set(hit.id, hit)
    }
    if (hits.size > RESULT_LIMIT) capped = true
    return [...hits.values()].slice(0, RESULT_LIMIT)
  }))).flat()
  return { results, capped, phoneSearchOff: false }
}

export const globalSearch = onCall({ maxInstances: 5 }, async request => {
  const db = getFirestore()
  return searchAll(db, await requireActor(db, request), (request.data as { q?: unknown } | null)?.q)
})
