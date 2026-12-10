import { useCallback, useEffect, useRef, useState } from 'react'
import { clearAccessData, EMPTY_DATA, isAccessDataKey, loadAccessData, saveAccessData, type AccessData } from './directory'
import { isSharedStoreConfigured, load, save } from './sharedStore'

type Mutation = (data: AccessData) => AccessData

export type SyncStatus = { shared: boolean; offline: boolean; lastSynced: number | null }

const POLL_MS = 15000
const TOAST_MS = 5000
const SAVE_FAILED = "Couldn't sync, saved on this device"

const applyAll = (data: AccessData, mutations: Mutation[]) => mutations.reduce((current, mutation) => mutation(current), data)

export function useSharedAccess() {
  const [data, setData] = useState<AccessData>(loadAccessData)
  const [offline, setOffline] = useState(false)
  const [lastSynced, setLastSynced] = useState<number | null>(null)
  const [toast, setToast] = useState('')
  const pending = useRef<Mutation[]>([])
  const queue = useRef<Promise<void>>(Promise.resolve())
  const alive = useRef(true)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>()

  const show = useCallback((next: AccessData) => {
    saveAccessData(next)
    setData(next)
  }, [])

  const notify = useCallback((message: string) => {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), TOAST_MS)
  }, [])

  const enqueue = useCallback((job: () => Promise<void>) => {
    queue.current = queue.current.then(job).catch(() => undefined)
  }, [])

  const sync = useCallback(async (mutation: Mutation | null) => {
    const remote = await load()
    if (!alive.current) return
    if (!remote.ok) {
      setOffline(true)
      if (mutation) {
        pending.current.push(mutation)
        notify(SAVE_FAILED)
      }
      return
    }
    const mutations = mutation ? [...pending.current, mutation] : [...pending.current]
    if (!mutations.length) {
      setOffline(false)
      setLastSynced(Date.now())
      show(remote.data)
      return
    }
    const merged = applyAll(remote.data, mutations)
    const saved = await save(merged)
    if (!alive.current) return
    if (saved) {
      pending.current = []
      setOffline(false)
      setLastSynced(Date.now())
      show(merged)
      return
    }
    pending.current = mutations
    setOffline(true)
    if (mutation) notify(SAVE_FAILED)
    show(merged)
  }, [notify, show])

  const refresh = useCallback(() => {
    if (isSharedStoreConfigured) enqueue(() => sync(null))
  }, [enqueue, sync])

  const update = useCallback((mutation: Mutation) => {
    setData(previous => {
      const next = mutation(previous)
      saveAccessData(next)
      return next
    })
    if (isSharedStoreConfigured) enqueue(() => sync(mutation))
  }, [enqueue, sync])

  const reset = useCallback(async () => {
    pending.current = []
    clearAccessData()
    setData(EMPTY_DATA)
    if (!isSharedStoreConfigured) return
    const saved = await save(EMPTY_DATA)
    if (!alive.current) return
    if (saved) {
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
    const onStorage = (event: StorageEvent) => { if (isAccessDataKey(event.key)) setData(loadAccessData()) }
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

  const status: SyncStatus = { shared: isSharedStoreConfigured, offline, lastSynced }
  return { data, update, reset, status, toast }
}
