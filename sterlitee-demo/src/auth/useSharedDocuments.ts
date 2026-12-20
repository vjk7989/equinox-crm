import { useCallback, useEffect, useRef, useState } from 'react'
import { DATA_SOURCE, DOCUMENT_IDS, type DocumentId } from '../config'
import { auth } from '../firebase'
import { RECORD_STORES, isRecordId, type RecordId, type RecordsDoc } from '../data/records'
import { StaleRecordError, hasChanges, ownEmailOf, planChanges, subscribeRecords, subscriptionsFor, watchAccess, writePlan, type Access } from '../data/crmCollections'
import { DOCUMENT_SPECS, type Documents } from './documents'
import { flushQueuedEvents } from './activityLog'
import { loadAll, saveDocument, withTimeout, type RemoteDocument, type SaveResult } from './sharedStore'

export type Mutation<K extends DocumentId> = (data: Documents[K]) => Documents[K]
type Pending = { [K in DocumentId]: Mutation<K>[] }
type Target = { [K in DocumentId]: { id: K; mutation: Mutation<K> } }[DocumentId]

export type SyncStatus = { offline: boolean; lastSynced: number | null }

const POLL_MS = 15000
const MAX_CONFLICT_RETRIES = 4
const TOAST_MS = 4000
const TOAST_ACTION_MS = 8000
// `ms` overrides how long the toast stays (default TOAST_ACTION_MS).
export type ToastAction = { label: string; run: () => void; ms?: number }
const SAVE_FAILED = "Couldn't sync, saved on this device"
const UNAVAILABLE: RemoteDocument = { ok: false }

const COLLECTIONS = DATA_SOURCE === 'collections'
// Record stores live in crm_* collections; only the rest still sync through shared_documents.
const SYNCED_IDS: readonly DocumentId[] = COLLECTIONS ? DOCUMENT_IDS.filter(id => !isRecordId(id)) : DOCUMENT_IDS
const isCollectionId = (id: DocumentId): id is RecordId => COLLECTIONS && isRecordId(id)

const mapIds = <TValue,>(build: (id: DocumentId) => TValue) => Object.fromEntries(DOCUMENT_IDS.map(id => [id, build(id)]))
const emptyPending = () => mapIds(() => []) as unknown as Pending
const readAll = () => mapIds(id => (isCollectionId(id) ? RECORD_STORES[id].empty : DOCUMENT_SPECS[id].readLocal())) as Documents

export function useSharedDocuments() {
  const [data, setData] = useState<Documents>(readAll)
  const [offline, setOffline] = useState(false)
  const [lastSynced, setLastSynced] = useState<number | null>(null)
  const [toast, setToast] = useState('')
  const [toastAction, setToastAction] = useState<ToastAction | null>(null)
  const [toastKind, setToastKind] = useState<'error' | 'success' | null>(null)
  const pending = useRef<Pending>(emptyPending())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const alive = useRef(true)
  const dataRef = useRef(data)
  const accessRef = useRef<Access | null>(null)
  const lastServer = useRef<Partial<Record<RecordId, RecordsDoc>>>({})
  const [access, setAccess] = useState<Access | null>(null)
  const [firstSnapshot, setFirstSnapshot] = useState<Set<RecordId>>(new Set())
  const toastTimer = useRef<ReturnType<typeof setTimeout>>()

  const show = useCallback(<K extends DocumentId>(id: K, next: Documents[K]) => {
    DOCUMENT_SPECS[id].writeLocal(next)
    setData(previous => ({ ...previous, [id]: next }))
  }, [])

  const showRecords = useCallback((id: RecordId, next: RecordsDoc) => {
    dataRef.current = { ...dataRef.current, [id]: next }
    setData(previous => ({ ...previous, [id]: next }))
  }, [])

  const notify = useCallback((message: string, action?: ToastAction, kind?: 'error' | 'success') => {
    setToast(message)
    setToastAction(action ?? null)
    setToastKind(kind ?? null)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => { setToast(''); setToastAction(null) }, action ? (action.ms ?? TOAST_ACTION_MS) : TOAST_MS)
  }, [])

  // The chain survives failures; the returned promise carries this job's own result.
  const enqueue = useCallback((job: () => Promise<void>): Promise<void> => {
    const run = queue.current.then(job)
    queue.current = run.catch(() => undefined)
    return run
  }, [])

  const settle = useCallback(async <K extends DocumentId>(id: K, remote: RemoteDocument, mutation: Mutation<K> | null): Promise<SaveResult> => {
    if (!remote.ok) {
      if (mutation) {
        pending.current[id].push(mutation)
        notify(SAVE_FAILED)
      }
      return 'failed'
    }
    const spec = DOCUMENT_SPECS[id]
    const base = spec.fromRemote(remote.doc)
    const mutations = mutation ? [...pending.current[id], mutation] : [...pending.current[id]]
    if (!mutations.length) {
      show(id, base)
      return 'saved'
    }
    const merged = mutations.reduce((current, item) => item(current), base)
    const result = await saveDocument(id, spec.toRemote(merged), remote.version)
    if (!alive.current) return result
    const held = pending.current[id]
    held.length = 0
    if (result !== 'saved') held.push(...mutations)
    if (result === 'failed' && mutation) notify(SAVE_FAILED)
    show(id, merged)
    return result
  }, [notify, show])

  const sync = useCallback(async (target: Target | null, attempt = 0): Promise<void> => {
    const remote = await loadAll(SYNCED_IDS)
    if (!alive.current) return
    if (remote.ok) void flushQueuedEvents()
    const results = await Promise.all(SYNCED_IDS.map(id => settle(id, remote.ok ? remote.docs[id] : UNAVAILABLE, target?.id === id ? (target.mutation as Mutation<typeof id>) : null)))
    if (!alive.current) return
    if (results.includes('conflict') && attempt < MAX_CONFLICT_RETRIES) {
      await new Promise(resolve => setTimeout(resolve, 150 + Math.random() * 350))
      return sync(null, attempt + 1)
    }
    const healthy = results.every(result => result === 'saved')
    setOffline(!healthy)
    if (healthy) setLastSynced(Date.now())
  }, [settle])

  const refresh = useCallback(() => {
    void enqueue(() => sync(null)).catch(() => undefined)
  }, [enqueue, sync])

  const updateRecords = useCallback((id: RecordId, mutation: Mutation<RecordId>): Promise<void> => {
    const before = dataRef.current[id]
    const after = mutation(before)
    if (after === before) return Promise.resolve()
    showRecords(id, after)
    const plan = planChanges(id, before, after, ownEmailOf(accessRef.current), accessRef.current?.email)
    if (!hasChanges(plan)) return Promise.resolve()
    return enqueue(async () => {
      try {
        await withTimeout(writePlan(id, plan))
      } catch (error) {
        const server = lastServer.current[id]
        if (alive.current && server) showRecords(id, server)
        notify(error instanceof StaleRecordError ? 'This villa was just booked by someone else' : SAVE_FAILED, undefined, 'error')
        throw error
      }
    })
  }, [enqueue, notify, showRecords])

  const update = useCallback(<K extends DocumentId>(id: K, mutation: Mutation<K>): Promise<void> => {
    if (isCollectionId(id)) return updateRecords(id, mutation as unknown as Mutation<RecordId>)
    setData(previous => {
      const next = mutation(previous[id])
      DOCUMENT_SPECS[id].writeLocal(next)
      return { ...previous, [id]: next }
    })
    return enqueue(() => sync({ id, mutation } as unknown as Target))
  }, [enqueue, sync, updateRecords])

  useEffect(() => {
    alive.current = true
    refresh()
    const onFocus = () => refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, POLL_MS)
    const onStorage = (event: StorageEvent) => {
      if (SYNCED_IDS.some(id => DOCUMENT_SPECS[id].isLocalKey(event.key))) setData(readAll())
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('storage', onStorage)
    return () => {
      alive.current = false
      clearInterval(timer)
      clearTimeout(toastTimer.current)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('storage', onStorage)
    }
  }, [refresh])

  useEffect(() => {
    const email = COLLECTIONS ? auth.currentUser?.email : null
    if (!email) return
    let last = ''
    return watchAccess(email, next => {
      const key = JSON.stringify(next)
      if (key === last) return
      last = key
      accessRef.current = next
      setAccess(next)
    })
  }, [])

  // Re-subscribe only when the set of collections or an own-only filter changes.
  const subscriptions = access ? subscriptionsFor(access) : []
  const subscriptionKey = JSON.stringify(subscriptions)
  useEffect(() => {
    setFirstSnapshot(new Set())
    const seen = (id: RecordId) => setFirstSnapshot(previous => (previous.has(id) ? previous : new Set(previous).add(id)))
    const offs = (JSON.parse(subscriptionKey) as ReturnType<typeof subscriptionsFor>).map(subscription =>
      subscribeRecords(subscription, recordsDoc => {
        lastServer.current[subscription.id] = recordsDoc
        showRecords(subscription.id, recordsDoc)
        seen(subscription.id)
        setLastSynced(Date.now())
      }, () => { setOffline(true); seen(subscription.id) }),
    )
    return () => offs.forEach(off => off())
  }, [subscriptionKey, showRecords])

  // True until every subscribed collection has delivered its first snapshot (never in 'shared' mode).
  const recordsLoading = COLLECTIONS && (!access || subscriptions.some(subscription => !firstSnapshot.has(subscription.id)))
  const status: SyncStatus = { offline, lastSynced }
  return { data, update, status, toast, toastAction, toastKind, notify, recordsLoading }
}
