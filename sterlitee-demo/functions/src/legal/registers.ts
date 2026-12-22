// Obligations (R8.4) and court cases with their hearings (R8.5). Same access rule as the documents; nothing is deleted.
import '../options'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import type { Firestore } from 'firebase-admin/firestore'
import { normaliseEmail } from '../lib'
import { requireActor } from '../hr/auth'
import { bad, caller, dataOf, denied, historyOf, idOf, linksOf, loadItem, logRef, text, unchanged } from './documents'
import { followUps } from './followUps'
import { canSee, mayManage, type Guarded } from './legalLib'

type Change = { at: string; by: string; field: string; from: unknown; to: unknown; hearingId?: string }
type Base = Guarded & {
  title: string; links: { kind: string; id: string }[]; owners: string[]; restricted: boolean; allowed: string[]
  archived: boolean; rev: number; history: Change[]; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string
}
export type Obligation = Base & { dueDate: string; status: 'open' | 'done'; outcome: string; reopened?: number }
export type Hearing = { id: string; date: string; purpose: string; outcome: string; cancelled: boolean }
export type Case = Base & { caseNumber: string; court: string; status: string; hearings: Hearing[] }

const signedIn = async (request: CallableRequest<unknown>) => {
  const db = getFirestore()
  return caller(await requireActor(db, request))
}

const MAX_HEARINGS = 200
const MAX_LISTED = 500

const dateOf = (value: unknown, label: string): string => {
  const date = text(value, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw bad(`${label} is not a date`)
  return date
}
const ownersOf = (value: unknown): string[] => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 20) throw bad('Give up to 20 people')
  const emails = [...new Set(value.map(normaliseEmail).filter(Boolean))]
  // Each is looked up as a document id.
  if (emails.some(email => email.length > 254 || !/^[^\s/@]+@[^\s/@]+$/.test(email))) throw bad('An owner address is not valid')
  return emails
}

const changesIn = (old: object | undefined, next: object, fields: string[], by: string, at: string, hearingId?: string): Change[] =>
  !old ? [] : fields.flatMap(field => {
    const [from, to] = [(old as Record<string, unknown>)[field], (next as Record<string, unknown>)[field]]
    return JSON.stringify(from) === JSON.stringify(to) ? [] : [{ at, by, field, from: from ?? null, to, ...(hearingId ? { hearingId } : {}) }]
  })

// A field left out keeps its stored value; clearing one takes an explicit empty value.
const kept = <V,>(value: unknown, stored: V | undefined, read: (value: unknown) => V): V => (value === undefined && stored !== undefined ? stored : read(value))

// The part the two registers share: access, title, links, owners, archive, revision and who.
async function save<T extends Base>(request: CallableRequest<unknown>, collection: 'legal_obligations' | 'legal_cases', tracked: string[], own: (data: Record<string, unknown>, old: T | undefined, statuses: string[]) => Partial<T>) {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = data.id ? idOf(data.id, 'Record') : db.collection(collection).doc().id
  if (data.id) await loadItem<T>(null, db, collection, id, actor, settings)
  if (!mayManage(actor, settings)) throw denied()
  const title = data.title === undefined && data.id ? undefined : text(data.title)
  if (title === '') throw bad('Title is required')
  const links = data.links === undefined ? undefined : await linksOf(db, data.links)
  const owners = data.owners === undefined ? undefined : ownersOf(data.owners)
  return db.runTransaction(async tx => {
    const old = data.id ? await loadItem<T>(tx, db, collection, id, actor, settings) : undefined
    if (old) unchanged(old, data.rev)
    const now = new Date().toISOString()
    const restricted = old ? old.restricted : data.restricted === true
    // Whoever creates a restricted record would otherwise lose it at once.
    const allowed = old ? old.allowed : restricted && !actor.isAdmin ? [actor.email] : []
    const next = {
      ...old, title: title ?? old!.title, links: links ?? old?.links ?? [], owners: owners ?? old?.owners ?? [], restricted, allowed,
      archived: kept(data.archived, old?.archived, value => value === true),
      rev: (old?.rev ?? 0) + 1, createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? now, updatedBy: actor.email, updatedAt: now,
      ...own(data, old, settings.caseStatuses.filter(row => row.active).map(row => row.id)),
    } as T
    const after = old ? await followUps(tx, db, collection, id, next as never, settings) : undefined
    next.history = historyOf(tx, db, `${collection}/${id}`, next.rev, [...(old?.history ?? []), ...changesIn(old, next, ['title', 'archived', 'links', 'owners', ...tracked], actor.email, now)])
    tx.set(db.doc(`${collection}/${id}`), next)
    after?.()
    if (!old && restricted) tx.set(logRef(db), { docId: id, action: 'restrict', email: '', by: actor.email, at: now })
    if (!old) for (const email of allowed) tx.set(logRef(db), { docId: id, action: 'grant', email, by: actor.email, at: now })
    return { id, rev: next.rev }
  })
}

// Request: { id?, rev?, title, dueDate, links?, owners?, done?, outcome?, archived?, restricted? (on create) }
export const legalObligationSave = onCall(async request => save<Obligation>(request, 'legal_obligations', ['dueDate', 'status', 'outcome'], (data, old) => {
  const status = kept(data.done, old?.status, value => (value === true ? 'done' : 'open') as never)
  return {
    dueDate: kept(data.dueDate, old?.dueDate, value => dateOf(value, 'Due date')),
    status,
    outcome: kept(data.outcome, old?.outcome, value => text(value, 1000)),
    // Counted so that its reminders and tasks are raised afresh.
    ...(old?.status === 'done' && status === 'open' ? { reopened: (old.reopened ?? 0) + 1 } : {}),
  }
}))

// Request: { id?, rev?, title, caseNumber?, court?, status, links?, owners?, archived?, restricted? (on create) }
export const legalCaseSave = onCall(async request => save<Case>(request, 'legal_cases', ['status', 'caseNumber', 'court'], (data, old, statuses) => {
  const status = kept(data.status, old?.status, value => text(value, 40) || 'open')
  if (!statuses.includes(status) && status !== old?.status) throw bad('Status is not valid')
  return { caseNumber: kept(data.caseNumber, old?.caseNumber, value => text(value, 100)), court: kept(data.court, old?.court, value => text(value)), status, hearings: old?.hearings ?? [] }
}))

// Request: { caseId, rev, hearingId?, date, purpose?, outcome?, cancelled? }. A hearing is cancelled, never removed.
export const legalHearingSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = idOf(data.caseId, 'Case')
  return db.runTransaction(async tx => {
    const found = await loadItem<Case>(tx, db, 'legal_cases', id, actor, settings)
    if (!mayManage(actor, settings)) throw denied()
    unchanged(found, data.rev)
    const hearings = found.hearings ?? []
    const old = data.hearingId ? hearings.find(row => row.id === data.hearingId) : undefined
    if (data.hearingId && !old) throw new HttpsError('not-found', 'Hearing not found')
    if (!old && hearings.length >= MAX_HEARINGS) throw new HttpsError('failed-precondition', 'This case has too many hearings')
    const next: Hearing = {
      id: old?.id ?? `h${hearings.length + 1}`,
      date: kept(data.date, old?.date, value => dateOf(value, 'Hearing date')),
      purpose: kept(data.purpose, old?.purpose, value => text(value)),
      outcome: kept(data.outcome, old?.outcome, value => text(value, 1000)),
      cancelled: kept(data.cancelled, old?.cancelled, value => value === true),
    }
    const now = new Date().toISOString()
    const changes = old ? changesIn(old, next, ['date', 'purpose', 'outcome', 'cancelled'], actor.email, now, next.id) : [{ at: now, by: actor.email, field: 'hearing', from: null, to: next.date, hearingId: next.id }]
    const updated = old ? hearings.map(row => (row.id === next.id ? next : row)) : [...hearings, next]
    const after = await followUps(tx, db, 'legal_cases', id, { ...found, hearings: updated }, settings)
    tx.update(db.doc(`legal_cases/${id}`), {
      hearings: updated, history: historyOf(tx, db, `legal_cases/${id}`, found.rev + 1, [...found.history, ...changes]), rev: found.rev + 1, updatedBy: actor.email, updatedAt: now,
    })
    after()
    return { id, hearingId: next.id, rev: found.rev + 1 }
  })
})

const listed = async (db: Firestore, collection: string) =>
  (await db.collection(collection).get()).docs.map(snap => ({ id: snap.id, ...(snap.data() as Base) }))

// Request: { kind: 'case' | 'obligation', archived? }. Only what the caller may see is returned or counted.
export const legalRegisterList = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  if (data.kind !== 'case' && data.kind !== 'obligation') throw bad('Kind is not valid')
  const mine = (await listed(db, data.kind === 'case' ? 'legal_cases' : 'legal_obligations')).filter(item => canSee(actor, settings, item))
  if (!mine.length && !mayManage(actor, settings) && !settings.viewRoles.includes(actor.role)) throw denied()
  const found = mine.filter(item => item.archived === (data.archived === true)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return {
    items: found.slice(0, MAX_LISTED).map(({ allowed, ...item }) => ({ ...item, ...(actor.isAdmin ? { allowed } : {}) })),
    more: found.length > MAX_LISTED, canManage: mayManage(actor, settings),
    caseStatuses: settings.caseStatuses, reminderDays: settings.reminderDays, hearingDays: settings.hearingDays,
  }
})
