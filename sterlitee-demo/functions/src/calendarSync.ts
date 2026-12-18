import './options'
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { CalendarError, deleteEvent, listChanged, upsertEvent, type CalendarEvent } from './calendarApi'
import { DEFAULT_SCHEDULING, sanitizeScheduling, type SchedulingSettings } from './crm/schedulingLib'
import { sanitizeLists } from './crm/listsLib'
import { applyPulled, normaliseItems, patchRows, planSync, staffEmails, toEvent, type CalDoc, type CalItem, type CalLink, type SyncAction } from './calendarLib'

const STATE_PATH = 'calendar_sync/state'
const PULL_OVERLAP_MS = 2 * 60 * 1000
const MAX_ACTIONS = 100
const AUTHOR = 'calendar@sterlitee.com'

type Patches = Record<CalDoc, Record<string, Record<string, string>>>
type Note = { leadId: string; body: string }
type State = { lastPulledAt: number; links: Record<string, CalLink> }

const splitRef = (ref: string): { doc: CalDoc; rowId: string } | null => {
  const [doc, ...rest] = ref.split(':')
  return (doc === 'tasks' || doc === 'visits') && rest.length ? { doc, rowId: rest.join(':') } : null
}
const rowOf = (stored: unknown, rowId: string) => {
  const added = (stored as { doc?: { added?: unknown } } | null)?.doc?.added
  return Array.isArray(added) ? (added.find(row => (row as { id?: unknown })?.id === rowId) as Record<string, unknown> | undefined) : undefined
}
const stamp = (patches: Patches, ref: string, fields: Record<string, string>) => {
  const parts = splitRef(ref)
  if (parts) patches[parts.doc][parts.rowId] = { ...patches[parts.doc][parts.rowId], ...fields }
}

async function pull(state: State, docs: Record<CalDoc, unknown>, patches: Patches, notes: Note[]): Promise<boolean> {
  const since = new Date(state.lastPulledAt - PULL_OVERLAP_MS).toISOString()
  let complete = true
  for (const calendarId of new Set(Object.values(state.links).map(link => link.calendarId))) {
    try {
      const events = await listChanged(calendarId, since)
      // A truncated listing is applied but the cursor must not advance past events that were never seen.
      if (events.truncated) complete = false
      for (const event of events) {
        const ref = event.extendedProperties?.private?.crmRef
        const link = ref ? state.links[ref] : undefined
        const parts = ref ? splitRef(ref) : null
        if (!ref || !link || !parts || link.calendarId !== calendarId || link.eventId !== event.id || event.etag === link.etag) continue
        const row = rowOf(docs[parts.doc], parts.rowId)
        link.etag = event.etag ?? link.etag
        const patch = row ? applyPulled(row, event) : null
        if (!row || !patch) continue
        stamp(patches, ref, patch)
        const leadId = typeof row.leadId === 'string' ? row.leadId : ''
        if (leadId) notes.push({ leadId, body: patch.status ? 'Cancelled in Google Calendar' : 'Rescheduled in Google Calendar' })
      }
    } catch (error) {
      // A broken calendar (not delegated, deleted) is skipped; a transient failure keeps the window open for the next run.
      console.warn('calendarSync pull failed', calendarId, error)
      if (!(error instanceof CalendarError && error.permanent)) complete = false
    }
  }
  return complete
}

// Only the leads behind rows about to be pushed are read, one document each.
async function leadPhones(db: Firestore, actions: SyncAction[]): Promise<(leadId: string) => string> {
  const ids = new Set<string>()
  for (const action of actions) if ((action.type === 'insert' || action.type === 'update' || action.type === 'move') && action.item.leadId) ids.add(action.item.leadId)
  const phones = new Map<string, string>()
  await Promise.all([...ids].map(async id => phones.set(id, String((await db.doc(`crm_leads/${id}`).get()).data()?.phone ?? ''))))
  return leadId => phones.get(leadId) ?? ''
}

const failureOf = (error: unknown) => ({ permanent: error instanceof CalendarError && error.permanent, message: error instanceof Error ? error.message : 'Calendar request failed' })

// Applies the CRM side to Google Calendar and records per-row results; transient failures change nothing so the next run retries.
async function push(items: CalItem[], actions: SyncAction[], state: State, phoneOf: (leadId: string) => string, patches: Patches, scheduling: SchedulingSettings = DEFAULT_SCHEDULING): Promise<void> {
  const sync = (ref: string, value: string) => stamp(patches, ref, { calSync: value })
  const byRef = new Map(items.map(item => [item.ref, item]))
  for (const action of actions) {
    if (action.type === 'error') {
      sync(action.ref, 'error')
      continue
    }
    if (action.type === 'delete') {
      try {
        await deleteEvent(action.calendarId, action.eventId)
        delete state.links[action.ref]
        if (byRef.get(action.ref)) sync(action.ref, 'synced')
      } catch (error) {
        const failure = failureOf(error)
        console.warn('calendarSync delete failed', action.ref, failure.message)
        if (failure.permanent) delete state.links[action.ref]
      }
      continue
    }
    const { item } = action
    try {
      const saved = await upsertEvent(action.calendarId, action.eventId, toEvent(item, phoneOf(item.leadId), scheduling) as CalendarEvent)
      state.links[item.ref] = { calendarId: action.calendarId, eventId: action.eventId, hash: action.hash, etag: saved.etag ?? '' }
      sync(item.ref, 'synced')
      if (action.type === 'move') await deleteEvent(action.from.calendarId, action.from.eventId).catch(error => console.warn('calendarSync old event not removed', item.ref, error))
    } catch (error) {
      const failure = failureOf(error)
      console.warn('calendarSync push failed', item.ref, failure.message)
      if (!failure.permanent) continue
      // Remember the attempted hash so an unchanged row is not retried every minute; editing it retries.
      state.links[item.ref] = { calendarId: action.calendarId, eventId: action.eventId, hash: action.hash, etag: '', error: failure.message }
      sync(item.ref, 'error')
    }
  }
}

const COLLECTIONS: Record<CalDoc, string> = { tasks: 'crm_tasks', visits: 'crm_visits' }

// Re-reads each patched row inside the transaction so concurrent CRM edits are kept; only rows whose fields differ are written.
async function commit(patches: Patches, notes: Note[], state: State, now: number): Promise<void> {
  const db = getFirestore()
  await db.runTransaction(async (tx: Transaction) => {
    const stamped = new Date(now).toISOString()
    const jobs = (Object.keys(COLLECTIONS) as CalDoc[]).flatMap(name => Object.entries(patches[name]).map(([rowId, patch]) => ({ ref: db.doc(`${COLLECTIONS[name]}/${rowId}`), patch })))
    const snapshots = await Promise.all(jobs.map(job => tx.get(job.ref)))
    jobs.forEach((job, index) => {
      const row = snapshots[index].data()
      if (!row || Object.entries(job.patch).every(([key, value]) => row[key] === value)) return
      tx.update(job.ref, job.patch)
    })
    tx.set(db.doc(STATE_PATH), state)
    for (const note of notes) {
      tx.create(db.collection('lead_activities').doc(), { lead_id: note.leadId, at: stamped, kind: 'system', author_email: AUTHOR, author_name: 'Google Calendar', body: note.body, meta: { calendar: true }, edited_at: null })
    }
  })
}

// The calendar logic works on overlay-shaped documents, so each collection is presented as {doc: {added: rows}}.
const asOverlay = (snapshot: { docs: { id: string; data: () => Record<string, unknown> }[] }) => ({ doc: { added: snapshot.docs.map(row => ({ ...row.data(), id: row.id })) } })

export const calendarSync = onSchedule({ schedule: 'every 1 minutes', timeZone: 'Asia/Kolkata', concurrency: 1, maxInstances: 1, timeoutSeconds: 120, retryCount: 0 }, async () => {
  const db = getFirestore()
  const now = Date.now()
  const [access, stateSnapshot, crmSettings] = await Promise.all(['shared_documents/access', STATE_PATH, 'shared_documents/crm_settings'].map(path => db.doc(path).get()))
  const [tasks, visits] = await Promise.all([db.collection(COLLECTIONS.tasks).get(), db.collection(COLLECTIONS.visits).get()])
  const saved = stateSnapshot.data() as Partial<State> | undefined
  const state: State = { lastPulledAt: typeof saved?.lastPulledAt === 'number' ? saved.lastPulledAt : now, links: { ...(saved?.links ?? {}) } }
  const docs: Record<CalDoc, unknown> = { tasks: asOverlay(tasks), visits: asOverlay(visits) }
  const patches: Patches = { tasks: {}, visits: {} }
  const notes: Note[] = []

  const pulled = await pull(state, docs, patches, notes)
  // Push sees the rows as they will be after the pulled edits, so a calendar move is not overwritten.
  const merged = { tasks: patchRows(docs.tasks, patches.tasks).doc, visits: patchRows(docs.visits, patches.visits).doc }
  // Missing or invalid settings give the built-in behaviour.
  const settings = (crmSettings.data() as { doc?: { scheduling?: unknown; lists?: unknown } } | undefined)?.doc
  const scheduling = sanitizeScheduling(settings?.scheduling)
  const visitStates = Object.fromEntries(sanitizeLists(settings?.lists).visitStatuses.map(item => [item.id, { state: item.state, removeEvent: item.removeEvent }]))
  const items = normaliseItems({ tasks: { doc: merged.tasks }, visits: { doc: merged.visits } }, visitStates)
  const staff = staffEmails(access.data())
  const actions = planSync(items, state.links, staff, now, scheduling).slice(0, MAX_ACTIONS)
  await push(items, actions, state, await leadPhones(db, actions), patches, scheduling)
  if (pulled) state.lastPulledAt = now
  await commit(patches, notes, state, now)
})
