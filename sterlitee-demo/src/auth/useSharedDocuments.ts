import { useCallback, useEffect, useRef, useState } from 'react'
import { DOCUMENT_IDS, type DocumentId } from '../config'
import { blankRemote, DOCUMENT_SPECS, type Documents } from './documents'
import { flushQueuedEvents } from './activityLog'
import { isSharedStoreConfigured, loadAll, saveDocument, type RemoteDocument, type SaveResult } from './sharedStore'

export type Mutation<K extends DocumentId> = (data: Documents[K]) => Documents[K]
type Pending = { [K in DocumentId]: Mutation<K>[] }
type Target = { [K in DocumentId]: { id: K; mutation: Mutation<K> } }[DocumentId]

export type SyncStatus = { shared: boolean; offline: boolean; lastSynced: number | null; missing: DocumentId[] }

const POLL_MS = 15000
const MAX_CONFLICT_RETRIES = 4
const TOAST_MS = 5000
const SAVE_FAILED = "Couldn't sync, saved on this device"
const UNAVAILABLE: RemoteDocument = { ok: false }
const NOT_AVAILABLE = 'Not available on the shared server, saved on this device only'

const mapIds = <TValue,>(build: (id: DocumentId) => TValue) => Object.fromEntries(DOCUMENT_IDS.map(id => [id, build(id)]))
const emptyPending = () => mapIds(() => []) as unknown as Pending
const readAll = () => mapIds(id => DOCUMENT_SPECS[id].readLocal()) as Documents

export function useSharedDocuments() {
  const [data, setData] = useState<Documents>(readAll)
  const [offline, setOffline] = useState(false)
  const [lastSynced, setLastSynced] = useState<number | null>(null)
  const [missing, setMissing] = useState<DocumentId[]>([])
  const [toast, setToast] = useState('')
  const pending = useRef<Pending>(emptyPending())
  const missingIds = useRef(new Set<DocumentId>())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const alive = useRef(true)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>()

  const show = useCallback(<K extends DocumentId>(id: K, next: Documents[K]) => {
    DOCUMENT_SPECS[id].writeLocal(next)
    setData(previous => ({ ...previous, [id]: next }))
  }, [])

  const notify = useCallback((message: string) => {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), TOAST_MS)
  }, [])

  const enqueue = useCallback((job: () => Promise<void>) => {
    queue.current = queue.current.then(job).catch(() => undefined)
  }, [])

  const settle = useCallback(async <K extends DocumentId>(id: K, remote: RemoteDocument, mutation: Mutation<K> | null): Promise<SaveResult> => {
    if (!remote.ok && remote.missing) {
      missingIds.current.add(id)
      if (mutation) notify(NOT_AVAILABLE)
      return 'saved'
    }
    missingIds.current.delete(id)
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
    const remote = await loadAll()
    if (!alive.current) return
    if (remote.ok) void flushQueuedEvents()
    const results = await Promise.all(DOCUMENT_IDS.map(id => settle(id, remote.ok ? remote.docs[id] : UNAVAILABLE, target?.id === id ? (target.mutation as Mutation<typeof id>) : null)))
    if (!alive.current) return
    if (results.includes('conflict') && attempt < MAX_CONFLICT_RETRIES) {
      await new Promise(resolve => setTimeout(resolve, 150 + Math.random() * 350))
      return sync(null, attempt + 1)
    }
    const healthy = results.every(result => result === 'saved')
    const missingNow = DOCUMENT_IDS.filter(id => missingIds.current.has(id))
    setMissing(previous => (previous.join() === missingNow.join() ? previous : missingNow))
    setOffline(!healthy)
    if (healthy) setLastSynced(Date.now())
  }, [settle])

  const refresh = useCallback(() => {
    if (isSharedStoreConfigured) enqueue(() => sync(null))
  }, [enqueue, sync])

  const update = useCallback(<K extends DocumentId>(id: K, mutation: Mutation<K>) => {
    setData(previous => {
      const next = mutation(previous[id])
      DOCUMENT_SPECS[id].writeLocal(next)
      return { ...previous, [id]: next }
    })
    if (isSharedStoreConfigured) enqueue(() => sync({ id, mutation } as unknown as Target))
  }, [enqueue, sync])

  const reset = useCallback(async () => {
    pending.current = emptyPending()
    for (const id of DOCUMENT_IDS) DOCUMENT_SPECS[id].clearLocal()
    setData(mapIds(id => DOCUMENT_SPECS[id].empty) as Documents)
    if (!isSharedStoreConfigured) return
    const results = await Promise.all(DOCUMENT_IDS.map(async id => (missingIds.current.has(id) ? 'saved' : saveDocument(id, blankRemote(id)))))
    if (!alive.current) return
    if (results.every(result => result === 'saved')) {
      setOffline(false)
      setLastSynced(Date.now())
    } else {
      setOffline(true)
      notify("Couldn't reset shared data")
    }
  }, [notify])

  useEffect(() => {
    alive.current = true
    refresh()
    const onFocus = () => refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, POLL_MS)
    const onStorage = (event: StorageEvent) => {
      if (DOCUMENT_IDS.some(id => DOCUMENT_SPECS[id].isLocalKey(event.key))) setData(readAll())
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

  const status: SyncStatus = { shared: isSharedStoreConfigured, offline, lastSynced, missing }
  return { data, update, reset, status, toast, notify }
}
