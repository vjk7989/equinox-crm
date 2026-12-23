import { useCallback, useEffect, useRef, useState } from 'react'
import { DATA_SOURCE, DOCUMENT_IDS, type DocumentId } from '../config'
import { auth } from '../firebase'
import { RECORD_STORES, isRecordId, type RecordId, type RecordsDoc } from '../data/records'
import { StaleRecordError, hasChanges, isKnownAccess, ownEmailOf, planChanges, subscribeRecords, subscriptionsFor, watchAccess, writePlan, type Access, type Subscription } from '../data/crmCollections'
import { DOCUMENT_SPECS, type Documents } from './documents'
import { flushQueuedEvents } from './activityLog'
import { loadAll, saveDocument, withTimeout, type RemoteDocument, type SaveResult } from './sharedStore'
import { isOutdated, releaseKnown, SETTINGS_LOADING, settingsRead, settingsSavable, STALE_SAVE } from '../release'

export type Mutation<K extends DocumentId> = (data: Documents[K]) => Documents[K]
type Pending = { [K in DocumentId]: Mutation<K>[] }
type Target = { [K in DocumentId]: { id: K; mutation: Mutation<K> } }[DocumentId]

// recordsUnsaved: offline, and crm_* records are affected (only shared documents are kept on the device).
export type SyncStatus = { offline: boolean; lastSynced: number | null; recordsUnsaved?: boolean; refused?: boolean }

const POLL_MS = 15000
// What a settings form says right after it asks to save.
const SAVED = /^Saved($|\. )| settings saved$|^Added to channel partner list$/
const MAX_CONFLICT_RETRIES = 4
const TOAST_MS = 4000
const TOAST_ACTION_MS = 8000
// `ms` overrides how long the toast stays (default TOAST_ACTION_MS).
export type ToastAction = { label: string; run: () => void; ms?: number }
const SYNC_FAILED = "Couldn't sync, saved on this device"
// Record writes are not kept on this device.
const SAVE_FAILED = "Couldn't save. Check your connection and try again."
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
  // Collections some page or write has asked for. It only grows, so each stays live until sign-out.
  const [wanted, setWanted] = useState<Set<RecordId>>(new Set())
  // One entry per collection asked of this role; `off` is gone once its listener has failed.
  const opened = useRef(new Map<RecordId, { ownEmail: string | null; off?: () => void }>())
  const [errored, setErrored] = useState<Set<RecordId>>(new Set())
  const [accessFailed, setAccessFailed] = useState(false)
  const [noRole, setNoRole] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(current => current + 1), [])
  const loaded = useRef(new Set<RecordId>())
  const failed = useRef(new Set<RecordId>())
  const waiters = useRef(new Map<RecordId, Array<(ok: boolean) => void>>())
  const toastTimer = useRef<ReturnType<typeof setTimeout>>()
  // The version check of the CRM settings save being asked for right now.
  const deciding = useRef<Promise<boolean> | null>(null)
  // Messages shown when asked for; a held "Saved" gives way to any shown after it.
  const said = useRef(0)
  // Set once this old tab holds a settings change it will not write.
  const unsaved = useRef(false)

  const show = useCallback(<K extends DocumentId>(id: K, next: Documents[K]) => {
    DOCUMENT_SPECS[id].writeLocal(next)
    setData(previous => ({ ...previous, [id]: next }))
  }, [])

  const showRecords = useCallback((id: RecordId, next: RecordsDoc) => {
    dataRef.current = { ...dataRef.current, [id]: next }
    setData(previous => ({ ...previous, [id]: next }))
  }, [])

  const say = useCallback((message: string, action?: ToastAction, kind?: 'error' | 'success') => {
    setToast(message)
    setToastAction(action ?? null)
    setToastKind(kind ?? null)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => { setToast(''); setToastAction(null) }, action ? (action.ms ?? TOAST_ACTION_MS) : TOAST_MS)
  }, [])

  const notify = useCallback((message: string, action?: ToastAction, kind?: 'error' | 'success') => {
    // A form's "Saved", said right after it asks to save, waits for the check and is dropped on a refusal.
    const check = deciding.current
    if (check && SAVED.test(message)) {
      const before = said.current
      void check.then(refused => { if (!refused && said.current === before) say(message, action, kind) })
      return
    }
    said.current += 1
    say(message, action, kind)
  }, [say])

  // The chain survives failures; the returned promise carries this job's own result.
  const enqueue = useCallback((job: () => Promise<void>): Promise<void> => {
    const run = queue.current.then(job)
    queue.current = run.catch(() => undefined)
    return run
  }, [])

  const settle = useCallback(async <K extends DocumentId>(id: K, remote: RemoteDocument, mutation: Mutation<K> | null): Promise<SaveResult | 'refused'> => {
    if (!remote.ok) {
      if (mutation) {
        pending.current[id].push(mutation)
        notify(SYNC_FAILED)
      }
      return 'failed'
    }
    if (id === 'crm_settings') settingsRead.current = true
    const spec = DOCUMENT_SPECS[id]
    const base = spec.fromRemote(remote.doc)
    const mutations = mutation ? [...pending.current[id], mutation] : [...pending.current[id]]
    if (!mutations.length) {
      show(id, base)
      return 'saved'
    }
    const merged = mutations.reduce((current, item) => item(current), base)
    // An old tab would write the settings without the fields it does not know.
    // The first write of a save reuses the read just made for it; a retry asks again.
    if (id === 'crm_settings' && releaseKnown() && await isOutdated(mutation ? 5000 : 0)) {
      if (mutation) pending.current[id].push(mutation)
      // Kept on screen to be typed again, but not in the local copy, which a reloaded tab starts from.
      spec.writeLocal(base)
      setData(previous => ({ ...previous, [id]: merged }))
      if (mutation || !unsaved.current) notify(STALE_SAVE, undefined, 'error')
      unsaved.current = true
      return 'refused'
    }
    const result = await saveDocument(id, spec.toRemote(merged), remote.version)
    if (!alive.current) return result
    const held = pending.current[id]
    held.length = 0
    if (result !== 'saved') held.push(...mutations)
    if (result === 'failed' && mutation) notify(SYNC_FAILED)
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
    // A refused change has its own notice; it does not mean the server is out of reach.
    setOffline(results.some(result => result !== 'saved' && result !== 'refused'))
    if (healthy) setLastSynced(Date.now())
  }, [settle])

  const refresh = useCallback(() => {
    void enqueue(() => sync(null)).catch(() => undefined)
  }, [enqueue, sync])

  // Safe during render: it only sets state while something is missing.
  const need = useCallback((ids: readonly RecordId[]) => {
    if (COLLECTIONS && ids.some(id => !wanted.has(id))) setWanted(current => new Set([...current, ...ids]))
  }, [wanted])

  const release = useCallback((id: RecordId, ok: boolean) => {
    waiters.current.get(id)?.forEach(done => done(ok))
    waiters.current.delete(id)
  }, [])

  // A write is planned only against real rows: the first snapshot, or a collection this role never reads.
  const canPlan = useCallback((id: RecordId) => loaded.current.has(id) || (accessRef.current !== null && !subscriptionsFor(accessRef.current).some(subscription => subscription.id === id)), [])

  const whenLoaded = useCallback((id: RecordId) => new Promise<void>((resolve, reject) => {
    const done = (ok: boolean) => (ok ? resolve() : reject(new Error(`${id} did not load`)))
    if (failed.current.has(id)) return done(false)
    waiters.current.set(id, [...(waiters.current.get(id) ?? []), done])
    setWanted(current => (current.has(id) ? current : new Set(current).add(id)))
  }), [])

  const updateRecords = useCallback((id: RecordId, mutation: Mutation<RecordId>): Promise<void> => {
    const apply = (): Promise<void> => {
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
    }
    if (canPlan(id)) return apply()
    return whenLoaded(id).then(apply, error => {
      // Nothing to tell anyone after sign-out.
      if (alive.current) notify(SAVE_FAILED, undefined, 'error')
      throw error
    })
  }, [canPlan, enqueue, notify, showRecords, whenLoaded])

  const update = useCallback(<K extends DocumentId>(id: K, mutation: Mutation<K>): Promise<void> => {
    if (isCollectionId(id)) return updateRecords(id, mutation as unknown as Mutation<RecordId>)
    const apply = () => {
      setData(previous => {
        const next = mutation(previous[id])
        DOCUMENT_SPECS[id].writeLocal(next)
        return { ...previous, [id]: next }
      })
      return enqueue(() => sync({ id, mutation } as unknown as Target))
    }
    // Checked before anything changes on screen, so a refused form keeps what was typed.
    if (id === 'crm_settings' && releaseKnown()) {
      const refuse = (why: string) => notify(why, undefined, 'error')
      const read = settingsSavable()
      const check = read ? isOutdated() : Promise.resolve(true)
      deciding.current = check
      queueMicrotask(() => { deciding.current = null })
      if (!read) return Promise.resolve(refuse(SETTINGS_LOADING))
      return check.then(stale => (stale ? refuse(STALE_SAVE) : apply()))
    }
    return apply()
  }, [enqueue, notify, sync, updateRecords])

  useEffect(() => {
    alive.current = true
    refresh()
    const onFocus = () => refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, POLL_MS)
    const onStorage = (event: StorageEvent) => {
      if (!SYNCED_IDS.some(id => DOCUMENT_SPECS[id].isLocalKey(event.key))) return
      // A newer release removes this one's settings copy. That must not put default settings on screen here.
      setData(previous => {
        const next = readAll()
        return next.crm_settings === DOCUMENT_SPECS.crm_settings.empty ? { ...next, crm_settings: previous.crm_settings } : next
      })
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('storage', onStorage)
    const onOnline = () => { retry(); refresh() }
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('online', onOnline)
      alive.current = false
      settingsRead.current = false
      clearInterval(timer)
      clearTimeout(toastTimer.current)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('storage', onStorage)
    }
  }, [refresh, retry])

  useEffect(() => {
    const email = COLLECTIONS ? auth.currentUser?.email : null
    if (!email) return
    let last = ''
    return watchAccess(email, next => {
      setAccessFailed(false)
      // The role read succeeded and found nothing: say so, rather than wait for a role that is not coming.
      setNoRole(!isKnownAccess(next))
      if (!isKnownAccess(next)) return
      const key = JSON.stringify(next)
      if (key === last) return
      last = key
      accessRef.current = next
      setAccess(next)
    }, () => setAccessFailed(true))
  }, [])

  // Re-subscribe only the collections that are new, whose own-only filter changed, or whose listener failed.
  const allowed = access ? subscriptionsFor(access) : []
  const subscriptions = allowed.filter(subscription => wanted.has(subscription.id))
  const subscriptionKey = JSON.stringify(subscriptions)
  useEffect(() => () => {
    opened.current.forEach(entry => entry.off?.())
    opened.current.clear()
    loaded.current.clear()
    failed.current.clear()
    waiters.current.forEach((_, id) => release(id, false))
  }, [release])
  useEffect(() => {
    const next = JSON.parse(subscriptionKey) as Subscription[]
    const without = (id: RecordId) => (previous: Set<RecordId>) => (previous.has(id) ? new Set([...previous].filter(item => item !== id)) : previous)
    // Lost or re-filtered: the rows held so far are no longer this role's to see.
    opened.current.forEach((entry, id) => {
      if (next.some(subscription => subscription.id === id && subscription.ownEmail === entry.ownEmail)) return
      entry.off?.()
      opened.current.delete(id)
      loaded.current.delete(id)
      failed.current.delete(id)
      delete lastServer.current[id]
      showRecords(id, RECORD_STORES[id].empty)
      setFirstSnapshot(without(id))
      setErrored(without(id))
    })
    const seen = (id: RecordId) => setFirstSnapshot(previous => (previous.has(id) ? previous : new Set(previous).add(id)))
    next.filter(subscription => !opened.current.get(subscription.id)?.off).forEach(subscription => {
      const { id, ownEmail } = subscription
      const entry: { ownEmail: string | null; off?: () => void } = { ownEmail }
      opened.current.set(id, entry)
      failed.current.delete(id)
      entry.off = subscribeRecords(subscription, recordsDoc => {
        lastServer.current[id] = recordsDoc
        showRecords(id, recordsDoc)
        loaded.current.add(id)
        setErrored(without(id))
        release(id, true)
        seen(id)
        setLastSynced(Date.now())
      }, () => {
        entry.off?.()
        entry.off = undefined
        if (!loaded.current.has(id)) failed.current.add(id)
        setErrored(previous => new Set(previous).add(id))
        release(id, false)
        seen(id)
      })
    })
  }, [subscriptionKey, access, attempt, showRecords, release])
  // A write that waited for the role, which turns out not to read that collection, goes ahead.
  useEffect(() => {
    waiters.current.forEach((_, id) => { if (access && canPlan(id)) release(id, true) })
  }, [access, canPlan, release])

  // True until each of these collections has delivered its first snapshot (never in 'shared' mode).
  const loading = (ids: readonly RecordId[]) => COLLECTIONS && ids.length > 0 && (!access || allowed.some(subscription => ids.includes(subscription.id) && !firstSnapshot.has(subscription.id)))
  // One of these never arrived, so a page would show it as empty.
  const loadFailed = (ids: readonly RecordId[]) => allowed.some(subscription => ids.includes(subscription.id) && errored.has(subscription.id) && !loaded.current.has(subscription.id))
  const down = offline || accessFailed || errored.size > 0
  const status: SyncStatus = { offline: down || unsaved.current, lastSynced, recordsUnsaved: COLLECTIONS && down, refused: unsaved.current }
  // No local copy of this release and no answer from the server yet: the settings on screen would be defaults.
  const settingsWaiting = releaseKnown() && !down && data.crm_settings === DOCUMENT_SPECS.crm_settings.empty
  // Once the pages have opened the loading screen never comes back: it would close them and lose typed text.
  const settingsShown = useRef(false)
  if (!settingsWaiting) settingsShown.current = true
  const settingsLoading = settingsWaiting && !settingsShown.current
  return { data, update, settingsLoading, status, toast, toastAction, toastKind, notify, need, loading, loadFailed, retry, noRole }
}
