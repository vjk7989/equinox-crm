// Pieces the site forms share.
import { useRef, useState } from 'react'
import type { Photo } from '../../functions/src/construction/constructionLib'
import { MAX_FILE_BYTES } from '../../functions/src/legal/legalLib'
import { maskName, usePhoneMasked } from '../crm/mask'
import { currentPlace } from '../crm/visitFeedback'
import { fmtDT } from '../data/util'
import { compressImage } from '../imageCompress'
import { named } from '../legal/legalTypes'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { conCall, newId, type Choice, type Picked, type SiteData } from './conClient'

export const useMask = () => { const masked = usePhoneMasked(); return (value: unknown) => maskName(masked, value) }

// A choice that was switched off or removed stays visible on a record that has it.
export function options(items: { id: string; label: string; hint?: string; active?: boolean }[], chosen: string) {
  const list = named(items.filter(item => item.active !== false || item.id === chosen).map(item => ({ id: item.id, hint: item.hint, label: item.active === false ? `${item.label} (removed)` : item.label })))
  return chosen && !list.some(item => item.id === chosen) ? [...list, { id: chosen, label: 'Removed from the list' }] : list
}

export function Select({ label, value, items, blank = 'Choose…', required, disabled, onChange }: {
  label: string; value: string; items: (Choice & { active?: boolean; hint?: string })[]; blank?: string; required?: boolean; disabled?: boolean; onChange: (value: string) => void
}) {
  const mask = useMask()
  return (<Field label={label} required={required}><select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
    <option value="">{blank}</option>
    {options(items, value).map(item => <option key={item.id} value={item.id}>{mask(item.label)}</option>)}
  </select></Field>)
}
export const contractorsOf = (site: SiteData) => site.vendors.map(vendor => ({ id: vendor.id, label: vendor.name, active: !vendor.archived }))

// Busy while sending, a second tap does nothing, and a refusal is told in words with the entry still here.
export function useSend(onFailed: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sending = useRef(false)
  const send = async (action: () => Promise<void>) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try { await action() } catch (failure) {
      setError((failure as Error).message)
      // The newest version is read, in case someone else saved first.
      onFailed()
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return { busy, error, send }
}

// A refused or lost send, and where the entry is now: never "kept" when the phone could not store it.
export function SendError({ error, draft }: { error: string; draft: { lost: boolean } }) {
  return error ? <Banner tone="bad" refusal>{error} {draft.lost ? 'What you entered is only on this screen: do not close it.' : 'What you entered is kept on this phone.'}</Banner> : null
}

export function Unsent({ draft }: { draft: { unsent: boolean; lost: boolean } }) {
  if (draft.lost) return <Banner tone="warn">This phone could not keep a copy. Send before closing the page.</Banner>
  return draft.unsent ? <Banner tone="info">Not sent yet. Kept on this phone.</Banner> : null
}

export const MAX_PICKED = 10
// A phone that never answers must not hold the photo back.
const PLACE_WAIT_MS = 10_000
const placeSoon = () => Promise.race([currentPlace(PLACE_WAIT_MS), new Promise<null>(resolve => { setTimeout(() => resolve(null), PLACE_WAIT_MS) })])

export function PhotoPicker({ photos, disabled, onChange, onWorking }: { photos: Picked[]; disabled: boolean; onChange: (next: (old: Picked[]) => Picked[]) => void; onWorking: (working: boolean) => void }) {
  const [withPlace, setWithPlace] = useState(false)
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)
  const add = async (files: File[]) => {
    const room = MAX_PICKED - photos.length
    setNote(files.length > room ? `Up to ${MAX_PICKED} photos go at a time.` : '')
    setWorking(true)
    onWorking(true)
    const place = withPlace ? await placeSoon() : null
    for (const file of files.slice(0, Math.max(room, 0))) {
      const small = await compressImage(file)
      if (!['image/jpeg', 'image/png'].includes(small.type) || !small.size) { setNote('Only JPG or PNG photos can be added.'); continue }
      if (small.size > MAX_FILE_BYTES) { setNote('Photos must be 25 MB or smaller.'); continue }
      const source = `${file.name} ${file.size} ${file.lastModified}`
      const photo: Picked = {
        source, id: newId(), blob: small, name: file.name, type: small.type,
        takenAt: withPlace ? new Date(file.lastModified || Date.now()).toISOString() : null, lat: place?.lat ?? null, lng: place?.lng ?? null,
      }
      onChange(old => (old.some(other => other.source === source) ? old : [...old, photo]))
    }
    setWorking(false)
    onWorking(false)
  }
  return (<fieldset><legend>Photos</legend>
    <label className="hr-check"><input type="checkbox" checked={withPlace} onChange={event => setWithPlace(event.target.checked)} />Keep the date and my location with new photos</label>
    <Field label="Take or choose photos"><input type="file" accept="image/*" multiple disabled={disabled || working} onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void add(files) }} /></Field>
    {working && <p className="muted">Preparing…</p>}
    {note && <p className="muted">{note}</p>}
    {photos.map(photo => <div className="cset-row" key={photo.id}>
      <span>{photo.name} <small className="muted">{placeText(photo)}</small></span>
      <Button disabled={disabled} onClick={() => onChange(old => old.filter(other => other.id !== photo.id))}>Remove</Button>
    </div>)}
  </fieldset>)
}

const placeText = (photo: { takenAt: string | null; lat: number | null; lng: number | null }) =>
  `Date: ${photo.takenAt ? fmtDT(photo.takenAt) : 'not available'} · Place: ${photo.lat === null ? 'not available' : `${photo.lat}, ${photo.lng}`}`

// Photos already on a record; a link is asked for only when wanted.
export function SentPhotos({ kind, id, photos }: { kind: 'report' | 'snag'; id: string; photos: Photo[] }) {
  const [links, setLinks] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const get = async (path: string) => {
    setError('')
    try {
      const { url } = await conCall<{ url: string }>('conFileUrl', { kind, id, path })
      setLinks(old => ({ ...old, [path]: url }))
    } catch (failure) { setError((failure as Error).message) }
  }
  return (<>
    {photos.map((photo, index) => <div className="cset-row" key={photo.path}>
      <span>Photo {index + 1} <small className="muted">{placeText(photo)}</small></span>
      {links[photo.path] ? <a href={links[photo.path]} target="_blank" rel="noreferrer">Open photo</a> : <Button onClick={() => { void get(photo.path) }}>Get photo</Button>}
    </div>)}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
  </>)
}
