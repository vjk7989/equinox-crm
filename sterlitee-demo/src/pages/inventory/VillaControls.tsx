import { useEffect, useState } from 'react'
import type { ConfigItem } from '../../../functions/src/crm/listsLib'
import type { VillaType } from '../../../functions/src/crm/villaTypesLib'
import { FloorPlanPanel } from '../../crm/FloorPlanPanel'
import { TagChips } from '../../crm/TagChips'
import { submitApproval } from '../../crm/approvalsClient'
import { allocateUnit, blockUnit, extendBlock, releaseBlock, restrictUnit } from '../../crm/unitControlsClient'
import { tagIds } from '../../crm/inventoryReports'
import type { Unit } from '../../data'

export type TrackField = 'agreementStatus' | 'registrationStatus' | 'constructionStatus'
export type VillaControlsProps = {
  unit: Unit
  userEmail: string
  role: string
  tags: ConfigItem[]
  tracks: { field: TrackField; title: string; items: ConfigItem[] }[]
  restrictionTypes: ConfigItem[]
  ownerParties: ConfigItem[]
  type: VillaType | undefined
  onSetTrack?: (unitId: string, field: TrackField, value: string) => void
}

// Time left on a block as "1d 4h", "3h 20m", "12m" or "<1m"; empty once it has ended or when a time is not a number.
export function timeLeft(until: number, now: number): string {
  if (!Number.isFinite(until) || !Number.isFinite(now) || until - now <= 0) return ''
  const minutes = Math.floor((until - now) / 60000)
  if (minutes < 1) return '<1m'
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60)
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

const labelIn = (items: ConfigItem[], id: string | undefined) => (id ? items.find(item => item.id === id)?.label ?? id : '')

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  return now
}

type Form = '' | 'lift' | 'owner' | 'restrict' | 'allocate'

// Everything a villa card offers beyond its price: the block, restriction and owner state, progress tracks, tags and floor plan.
export function VillaControls({ unit, userEmail, role, tags, tracks, restrictionTypes, ownerParties, type, onSetTrack }: VillaControlsProps) {
  const now = useNow()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState<Form>('')
  const [reason, setReason] = useState('')
  const [choice, setChoice] = useState('')
  const [share, setShare] = useState('')
  const [plan, setPlan] = useState(false)
  const block = unit.block && unit.block.until > now ? unit.block : null
  const mine = Boolean(block && userEmail && String(block.by ?? '').trim().toLowerCase() === userEmail.trim().toLowerCase())
  const left = block ? timeLeft(block.until, now) : ''
  const admin = role === 'admin'

  const run = async (task: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
    setBusy(true)
    const result = await task()
    setBusy(false)
    setMessage(result.ok ? done : result.error)
    if (result.ok) { setForm(''); setReason(''); setChoice(''); setShare('') }
  }
  const submit = () => {
    if (form === 'lift') return run(() => submitApproval('restriction-lift', unit.id, 0, reason), 'Lift requested')
    if (form === 'owner') return run(() => submitApproval('owner-transfer', unit.id, 0, reason, { ownerParty: choice, ...(shareValue === undefined ? {} : { ownerSharePct: shareValue }) }), 'Owner change requested')
    if (form === 'restrict') return run(() => restrictUnit(unit.id, choice, reason), 'Villa restricted')
    if (form === 'allocate') return run(() => allocateUnit(unit.id, choice, shareValue), 'Owner set')
  }
  const shareValue = share.trim() && Number.isFinite(Number(share)) ? Number(share) : undefined
  const shareBad = share.trim() !== '' && (shareValue === undefined || shareValue < 0 || shareValue > 100)
  const needsChoice = form === 'owner' || form === 'allocate' || form === 'restrict'
  const choices = form === 'restrict' ? restrictionTypes : ownerParties
  const ready = !busy && !shareBad && (!needsChoice || choice !== '') && (form === 'allocate' || form === 'owner' || reason.trim() !== '')

  return (
    <div className="inv-controls" style={{ minWidth: 0 }}>
      <TagChips ids={tagIds(unit as unknown as Parameters<typeof tagIds>[0])} items={tags} />
      {block && <div><span className="muted">Blocked by {block.byName || block.by || 'another user'}{left ? ` · ${left} left` : ''}</span></div>}
      {unit.restriction && <div><b>Restricted: {labelIn(restrictionTypes, unit.restriction.typeId)}</b> <span className="muted">{unit.restriction.reason}</span></div>}
      {unit.ownerParty && <div><span className="muted">Owner: {labelIn(ownerParties, unit.ownerParty)}{unit.ownerSharePct == null ? '' : ` (${unit.ownerSharePct}%)`}</span></div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '6px 0' }}>
        {!block && !unit.restriction && <button className="btn" style={{ minHeight: 44 }} disabled={busy} onClick={() => run(() => blockUnit(unit.id), 'Villa blocked')}>Block</button>}
        {block && (mine || admin) && <button className="btn" style={{ minHeight: 44 }} disabled={busy} onClick={() => run(() => extendBlock(unit.id), 'Block extended')}>Extend</button>}
        {block && (mine || admin) && <button className="btn" style={{ minHeight: 44 }} disabled={busy} onClick={() => run(() => releaseBlock(unit.id), 'Block released')}>Release</button>}
        {unit.restriction && <button className="btn" style={{ minHeight: 44 }} onClick={() => setForm('lift')}>Request lift</button>}
        {unit.ownerParty && <button className="btn" style={{ minHeight: 44 }} onClick={() => setForm('owner')}>Request owner change</button>}
        {admin && !unit.restriction && <button className="btn" style={{ minHeight: 44 }} onClick={() => setForm('restrict')}>Restrict</button>}
        {admin && !unit.ownerParty && <button className="btn" style={{ minHeight: 44 }} onClick={() => setForm('allocate')}>Set owner</button>}
        <button className="btn" style={{ minHeight: 44 }} aria-expanded={plan} onClick={() => setPlan(!plan)}>Floor plan</button>
      </div>
      {form && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
          {needsChoice && (
            <select aria-label={form === 'restrict' ? 'Restriction type' : 'Owner party'} value={choice} onChange={event => setChoice(event.target.value)}>
              <option value="">Choose…</option>{choices.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          )}
          {(form === 'allocate' || form === 'owner') && <input aria-label="Owner share (%)" inputMode="decimal" placeholder="Share %" value={share} onChange={event => setShare(event.target.value)} style={{ width: 90 }} />}
          {form !== 'allocate' && <input aria-label="Reason" placeholder="Reason" value={reason} onChange={event => setReason(event.target.value)} />}
          <button className="btn pri" style={{ minHeight: 44 }} disabled={!ready} onClick={submit}>Submit</button>
          <button className="btn" style={{ minHeight: 44 }} onClick={() => setForm('')}>Cancel</button>
        </div>
      )}
      {tracks.map(track => (
        <label key={track.field} className="muted" style={{ display: 'block' }}>{track.title}{' '}
          {onSetTrack
            ? <select aria-label={track.title} value={unit[track.field] ?? ''} onChange={event => onSetTrack(unit.id, track.field, event.target.value)}>
              <option value="">Not set</option>{track.items.filter(item => item.active || item.id === unit[track.field]).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            : <b>{labelIn(track.items, unit[track.field]) || '–'}</b>}
        </label>
      ))}
      {plan && <FloorPlanPanel type={type} />}
      {message && <div role="status" className="muted">{message}</div>}
    </div>
  )
}
