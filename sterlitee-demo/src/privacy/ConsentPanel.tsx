import { useEffect, useRef, useState } from 'react'
import { useMaskName } from '../crm/mask'
import { fmtDT } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { ConfirmDialog } from '../ui/Dialog'
import { Panel } from '../ui/Panel'
import { privacyCall } from './privacyClient'

type Consent = { id: string; purpose: string; channel: string; source: string; proof: string; givenAt: string; withdrawnAt: string | null; recordedBy: string }
type Found = { consents: Consent[]; purposes: string[]; channels: string[] }
const BLANK = { purpose: '', channel: '', source: '', proof: '', givenAt: '' }

export function ConsentPanel() {
  const mask = useMaskName()
  const [who, setWho] = useState({ phone: '', email: '' })
  const [found, setFound] = useState<Found | null>(null)
  const [draft, setDraft] = useState(BLANK)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Raised whenever the person typed changes, so an answer about the earlier one is dropped.
  const asked = useRef(0)
  const [withdrawing, setWithdrawing] = useState<Consent | null>(null)
  // A call disables the button that was pressed, so focus is moved to what it brought back.
  const results = useRef<HTMLDivElement>(null)
  useEffect(() => { if (found) results.current?.focus() }, [found])
  const run = async (action?: (current: () => boolean) => Promise<unknown>) => {
    const mine = ++asked.current
    const current = () => mine === asked.current
    setError('')
    setBusy(true)
    try {
      await action?.(current)
      if (!current()) return
      const result = await privacyCall<Found>('privacyConsentList', who)
      if (current()) setFound(result)
    } catch (failure) {
      if (current()) setError((failure as Error).message)
    } finally {
      if (current()) setBusy(false)
    }
  }
  const set = (patch: Partial<typeof who>) => { asked.current++; setBusy(false); setError(''); setWho({ ...who, ...patch }); setFound(null); setDraft(BLANK) }
  const add = () => run(async current => {
    const { givenAt, ...rest } = draft
    await privacyCall('privacyConsentAdd', { ...who, ...rest, ...(givenAt ? { givenAt: new Date(givenAt).toISOString() } : {}) })
    if (current()) setDraft(BLANK)
  })
  const choice = (label: string, key: 'purpose' | 'channel', items: string[]) => <label className="in"><span>{label}</span><select value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })}><option value="">Choose…</option>{items.map(item => <option key={item}>{item}</option>)}</select></label>
  return (<>
    <Panel title="Consent of one person">
      <label className="in"><span>Phone</span><input type="tel" value={who.phone} onChange={event => set({ phone: event.target.value })} /></label>
      <label className="in"><span>Email</span><input type="email" value={who.email} onChange={event => set({ email: event.target.value })} /></label>
      <Button busy={busy} disabled={!who.phone && !who.email} onClick={() => { void run() }}>Show consent</Button>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      <div ref={results} tabIndex={-1}>
      {found && !found.consents.length && <p className="muted">No consent recorded.</p>}
      {found?.consents.map(consent => <div key={consent.id}>
        <p><b>{consent.purpose}</b> by {consent.channel} <small className="muted">given {fmtDT(consent.givenAt)} · {mask(consent.source)} · recorded by {consent.recordedBy}{consent.withdrawnAt && ` · withdrawn ${fmtDT(consent.withdrawnAt)}`}</small></p>
        <p className="muted">{mask(consent.proof)}</p>
        {!consent.withdrawnAt && <Button size="sm" disabled={busy} onClick={() => setWithdrawing(consent)}>Withdraw</Button>}
      </div>)}
      </div>
    </Panel>
    {found && <Panel title="Record consent">
      {choice('Purpose', 'purpose', found.purposes)}
      {choice('Channel', 'channel', found.channels)}
      <label className="in"><span>Source</span><input value={draft.source} maxLength={200} placeholder="Where it was given" onChange={event => setDraft({ ...draft, source: event.target.value })} /></label>
      <label className="in"><span>Proof</span><textarea rows={3} maxLength={2000} value={draft.proof} onChange={event => setDraft({ ...draft, proof: event.target.value })} /></label>
      <label className="in"><span>Given at (blank: now)</span><input type="datetime-local" value={draft.givenAt} onChange={event => setDraft({ ...draft, givenAt: event.target.value })} /></label>
      <Button variant="primary" busy={busy} disabled={!draft.purpose || !draft.channel || !draft.source.trim() || !draft.proof.trim()} onClick={() => { void add() }}>Save consent</Button>
    </Panel>}
    {withdrawing && <ConfirmDialog title="Withdraw this consent?" body={`${withdrawing.purpose} by ${withdrawing.channel}. It stays on record as withdrawn. To have it again, record a new consent.`} confirmLabel="Withdraw consent" destructive onConfirm={() => { const { id } = withdrawing; setWithdrawing(null); void run(() => privacyCall('privacyConsentWithdraw', { id })) }} onCancel={() => setWithdrawing(null)} />}
  </>)
}
