import { addDoc, collection, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, updateDoc, where, type DocumentData } from 'firebase/firestore'
import { auth, db } from '../firebase'
import { withTimeout } from './sharedStore'

export type ActivityKind = 'note' | 'call' | 'whatsapp' | 'email' | 'status' | 'recording' | 'meeting' | 'system'
export type ActivityMeta = Record<string, unknown>
export type LeadActivity = { id: string; lead_id: string; at: string; kind: ActivityKind; author_email: string; author_name: string; body: string; meta: ActivityMeta | null; edited_at: string | null; voided_by?: string }
export type ActivityInput = { leadId: string; kind: ActivityKind; body: string; authorEmail: string; authorName: string; meta?: ActivityMeta }
export type ActivityResult<TData> = { ok: true; data: TData } | { ok: false; error: string; unavailable: boolean }

export const MAX_ACTIVITY_BODY = 4000

const KINDS: ActivityKind[] = ['note', 'call', 'whatsapp', 'email', 'status', 'recording', 'meeting', 'system']
const MAX_META_BYTES = 7500
const LIST_LIMIT = 300
const activities = () => collection(db, 'lead_activities')
const actor = () => auth.currentUser?.email?.toLowerCase() ?? ''

const failure = (error: string, unavailable = false): { ok: false; error: string; unavailable: boolean } => ({ ok: false, error, unavailable })
const clip = (value: string, max: number) => value.trim().slice(0, max)

function firestoreFailure(error: unknown) {
  if (error instanceof Error && error.message === 'timed out') return failure('Request timed out')
  const code = (error as { code?: string } | null)?.code
  if (code === 'permission-denied') return failure('Not permitted')
  // A missing index (failed-precondition) or an unreachable backend means the timeline cannot be loaded at all.
  return failure('Network error', code === 'failed-precondition' || code === 'unavailable')
}

function parse(id: string, item: DocumentData): LeadActivity | null {
  if (typeof item.at !== 'string' || !KINDS.includes(item.kind)) return null
  const meta = typeof item.meta === 'object' && item.meta !== null && !Array.isArray(item.meta) ? (item.meta as ActivityMeta) : null
  return { id, lead_id: String(item.lead_id ?? ''), at: item.at, kind: item.kind as ActivityKind, author_email: String(item.author_email ?? ''), author_name: String(item.author_name ?? ''), body: String(item.body ?? ''), meta, edited_at: typeof item.edited_at === 'string' ? item.edited_at : null, ...(typeof item.voidedBy === 'string' ? { voided_by: item.voidedBy } : {}) }
}

async function list(...constraints: Parameters<typeof query>[1][]): Promise<ActivityResult<LeadActivity[]>> {
  try {
    const snapshot = await withTimeout(getDocs(query(activities(), ...constraints)))
    return { ok: true, data: snapshot.docs.map(row => parse(row.id, row.data())).filter((row): row is LeadActivity => row !== null) }
  } catch (error) {
    return firestoreFailure(error)
  }
}

export const listActivities = (leadId: string) => list(where('lead_id', '==', leadId), orderBy('at', 'desc'), limit(LIST_LIMIT))

// The trigger log is not a collection of its own: it is every automatic WhatsApp entry on any timeline.
export const listAutomaticSends = (max: number) => list(where('kind', '==', 'whatsapp'), where('meta.automatic', '==', true), orderBy('at', 'desc'), limit(max))

export async function createActivity(input: ActivityInput): Promise<ActivityResult<LeadActivity>> {
  try {
    const meta = input.meta && JSON.stringify(input.meta).length <= MAX_META_BYTES ? input.meta : {}
    const payload = { lead_id: clip(input.leadId, 60), at: new Date().toISOString(), kind: input.kind, author_email: clip(input.authorEmail.toLowerCase(), 100), author_name: clip(input.authorName, 60), body: input.body.trim().slice(0, MAX_ACTIVITY_BODY), meta, edited_at: null }
    const ref = await withTimeout(addDoc(activities(), payload))
    const created = parse(ref.id, payload)
    return created ? { ok: true, data: created } : failure('Unexpected response')
  } catch (error) {
    return firestoreFailure(error)
  }
}

export async function updateActivity(id: string, body: string): Promise<ActivityResult<LeadActivity>> {
  try {
    const ref = doc(db, 'lead_activities', id)
    const before = (await withTimeout(getDoc(ref))).data()
    const editedAt = new Date().toISOString()
    // The rules accept an edit only when the previous text is appended to history.
    const history = [...(before?.history ?? []), { body: before?.body ?? '', at: editedAt, by: actor() }]
    await withTimeout(updateDoc(ref, { body: body.trim().slice(0, MAX_ACTIVITY_BODY), edited_at: editedAt, history }))
    const snapshot = await withTimeout(getDoc(ref))
    const updated = snapshot.exists() ? parse(id, snapshot.data()) : null
    return updated ? { ok: true, data: updated } : failure('Not permitted')
  } catch (error) {
    return firestoreFailure(error)
  }
}

export async function removeActivity(id: string): Promise<ActivityResult<true>> {
  try {
    await withTimeout(updateDoc(doc(db, 'lead_activities', id), { voidedAt: serverTimestamp(), voidedBy: actor() }))
    return { ok: true, data: true }
  } catch (error) {
    return firestoreFailure(error)
  }
}

// Built-in defaults only; the live list is the admin's `callOutcomes` setting.
export const QUICK_CALL_OUTCOMES = ['Connected', 'No answer', 'Busy', 'Wrong number'] as const

export function quickCallEntry(outcome: string, note: string): { body: string; meta: ActivityMeta } {
  const clean = note.trim().slice(0, 1000)
  const summary = `Call: ${outcome}`
  return { body: clean ? `${summary}\n${clean}` : summary, meta: { outcome, notes: clean } }
}

// A double tap on a tel: link must write one "call started" entry, not two.
export const CALL_START_DEBOUNCE_MS = 5000
export const isRepeatCallStart = (lastAt: number, now: number) => now - lastAt < CALL_START_DEBOUNCE_MS
