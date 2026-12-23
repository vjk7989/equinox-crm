import { useEffect, useRef, useState } from 'react'
import type { ConSettings, Photo } from '../../functions/src/construction/constructionLib'
import { privacyCall as conCall } from '../privacy/privacyClient'
import { clearConstructionDrafts, dropDraft, readDraft, writeDraft } from './drafts'
import { merge3, rebase, same, useSaved } from './merge'

export { conCall }
export type Choice = { id: string; label: string }
export type Report = { id: string; date: string; weatherId: string; work: string; issues: string; labour: { contractorId: string; tradeId: string; count: number }[]; photos: Photo[]; rev: number; updatedBy: string }
export type Snag = { id: string; unitId: string; typeId: string; title: string; description: string; contractorId: string; status: 'open' | 'fixed' | 'closed'; photos: Photo[]; rev: number; createdBy: string }
export type Inspection = { id: string; unitId: string; checklist: string; date: string; passed: boolean; snagId: string; note: string; by: string; results: { pointId: string; label: string; result: 'pass' | 'fail' | 'na'; note: string }[] }
export type Activity = import('../../functions/src/construction/constructionLib').Activity
export type Schedule = { id: string; unitId: string; rev: number; activities: Activity[]; updatedBy: string }
export type Drawing = { id: string; unitId: string; number: string; title: string; rev: number; archived: boolean; revisions: { n: number; label: string; note: string; by: string; at: string; superseded: boolean }[] }
export type SiteTask = { id: string; unitId: string; title: string; status: string; exec: string; start: unknown }
export type SiteData = {
  dayReport?: Report | null
  schedules?: Schedule[]; oldPlans?: (Schedule & { projectId: string })[]; drawings?: Drawing[]; tasks?: SiteTask[]
  today: string; settings: ConSettings; version: number; canManage: boolean; projects: (Choice & { active?: boolean })[]; vendors: { id: string; name: string; archived?: boolean }[]
  units?: Choice[]; reports?: Report[]; snags?: Snag[]; inspections?: Inspection[]
}

// Shows what this phone last read while the newest is fetched, so a form can be filled without signal.
export function useSite(email: string, projectId: string) {
  const [state, setState] = useState<{ projectId: string; data: SiteData } | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let current = true
    let fresh = false
    const key = `${email}|cache|${projectId}`
    setError('')
    readDraft<SiteData>(key).then(data => { if (current && !fresh && data) setState({ projectId, data }) }, () => {})
    conCall<SiteData>('conSiteGet', projectId ? { projectId } : {}).then(data => {
      if (!current) return
      fresh = true
      setState({ projectId, data })
      void writeDraft(key, data).catch(() => {})
    }, (failure: Error) => {
      if (!current) return
      // No access any more: the copy on the phone goes too.
      if (failure.message.includes('account has been closed')) void clearConstructionDrafts(email).catch(() => {})
      if (failure.message.includes('do not have access')) { fresh = true; setState(null); void dropDraft(key).catch(() => {}) }
      setError(failure.message)
    })
    return () => { current = false }
  }, [email, projectId, reload])
  return { data: state?.projectId === projectId ? state.data : null, error, refresh: () => setReload(count => count + 1) }
}

export type Picked = { id: string; source?: string; blob: Blob; name: string; type: string; takenAt: string | null; lat: number | null; lng: number | null; path?: string }
type Kept<T> = { fields: T; base: T; photos: Picked[]; requestId: string; savedAt: number }
export const newId = (): string => crypto.randomUUID()

// One form's unsent entry. The caller gives the form a new React key when the storage key changes.
export function useDraft<T extends object>(key: string, stored: T) {
  const [kept, setKept] = useState<Kept<T> | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [lost, setLost] = useState(false)
  const latest = useRef<Kept<T> | null>(null)
  const fallbackId = useRef(newId())
  useEffect(() => {
    let current = true
    const done = (found?: Kept<T>) => { if (current) { latest.current = found ?? null; setKept(found ?? null); setLoaded(true) } }
    readDraft<Kept<T>>(key).then(done, () => done())
    return () => { current = false }
  }, [key])
  const { seen, hold } = useSaved(stored)
  const fieldsOf = (from: Kept<T> | null) => (from ? merge3(from.base, from.fields, seen) : seen)
  const baseOf = (from: Kept<T> | null) => (from ? rebase(from.base, fieldsOf(from), seen) : seen)
  const write = (next: Kept<T>) => {
    latest.current = next
    setKept(next)
    void writeDraft(key, next).then(() => setLost(false), () => setLost(true))
  }
  // The request id is made when the form opens and stays with the entry until it is sent.
  const change = (patch: Partial<T>, photos?: (old: Picked[]) => Picked[], without?: keyof T) => {
    const from = latest.current
    const fields = { ...fieldsOf(from), ...patch }
    if (without !== undefined) delete fields[without]
    write({ fields, base: baseOf(from), photos: photos ? photos(from?.photos ?? []) : from?.photos ?? [], requestId: from?.requestId ?? fallbackId.current, savedAt: Date.now() })
  }
  const clear = async () => {
    latest.current = null
    setKept(null)
    fallbackId.current = newId()
    await dropDraft(key).catch(() => {})
  }
  // The stored copy now says what was typed, as after a save whose answer was lost: nothing is left to send.
  const caughtUp = kept !== null && !kept.photos.length && !same(kept.fields, kept.base) && same(fieldsOf(kept), seen)
  useEffect(() => { if (caughtUp) void clear() }, [caughtUp])
  // Typed here and changed by someone else since.
  const clashes = !kept ? [] : (Object.keys(kept.fields) as (keyof T)[]).filter(name =>
    !same(kept.fields[name], kept.base[name]) && !same(seen[name], kept.base[name]) && !same(kept.fields[name], seen[name]))
  const settleClash = (mine: boolean) => {
    const from = latest.current
    if (!from) return
    const fields = { ...fieldsOf(from) }
    const base = { ...baseOf(from) }
    for (const name of clashes) { base[name] = seen[name]; if (!mine) fields[name] = seen[name] }
    write({ ...from, fields, base, savedAt: Date.now() })
  }
  return {
    loaded, lost, unsent: kept !== null && !caughtUp, clashes, settleClash, clear,
    fields: fieldsOf(kept), photos: kept?.photos ?? [], requestId: kept?.requestId ?? fallbackId.current,
    set: (patch: Partial<T>) => change(patch),
    remove: (name: keyof T) => change({}, undefined, name),
    setPhotos: (next: (old: Picked[]) => Picked[]) => change({}, next),
    uploaded: (id: string, path: string) => change({}, old => old.map(photo => (photo.id === id ? { ...photo, path } : photo))),
    // Kept as it is, so a send with nothing typed still has a lasting request id.
    hold: () => { if (!latest.current) change({}) },
    // After a send: what was typed or chosen while it was on its way stays, as a new entry over what was sent.
    // `saved` is for a form that edits a stored record, which keeps showing what was sent until it is read back.
    settle: async (sent: { fields: T; photos: Picked[] }, saved = false) => {
      const now = latest.current
      if (saved) hold(sent.fields)
      const added = now?.photos.filter(photo => !sent.photos.some(other => other.id === photo.id)) ?? []
      if (!now || (!added.length && same(now.fields, sent.fields))) return clear()
      fallbackId.current = newId()
      write({ fields: now.fields, base: sent.fields, photos: added, requestId: fallbackId.current, savedAt: Date.now() })
    },
  }
}

export async function uploadPhotos(projectId: string, photos: Picked[], uploaded: (id: string, path: string) => void) {
  const sent = []
  for (const photo of photos) {
    let { path } = photo
    if (!path) {
      const target = await conCall<{ url: string; path: string; headers: Record<string, string> }>('conUploadUrl', { kind: 'photo', projectId, type: photo.type, size: photo.blob.size })
      const put = await fetch(target.url, { method: 'PUT', headers: { ...target.headers, 'Content-Type': photo.type }, body: photo.blob }).catch(() => null)
      if (!put?.ok) throw new Error('A photo was not uploaded.')
      path = target.path
      uploaded(photo.id, path)
    }
    sent.push({ path, takenAt: photo.takenAt, lat: photo.lat, lng: photo.lng })
  }
  return sent
}
