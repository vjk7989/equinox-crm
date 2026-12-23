import { useEffect, useRef, useState } from 'react'
import { useMaskName } from '../crm/mask'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { ConfirmDialog } from '../ui/Dialog'
import { confirmSentence, fieldWords, keptGroups, mergedSentence, recordGroups, type EraseList } from './eraseText'
import { privacyCall } from './privacyClient'
import './privacy.css'

type Request = EraseList & { id: string; status: string; reason: string; requestedBy: string; leftOut: string[]; keptReasons?: Record<string, string>; more?: { collection: string; why: string; count: number }[]; recheck?: boolean; wording?: { path: string; title: string; notes: string; version: string; changed: boolean }[]; stoppedWhy?: string }

export const ERASE_STATUS: Record<string, string> = { pending: 'Waiting for approval', approved: 'Approved, not yet erased', running: 'Erasing, not finished', stopped: 'Stopped, not finished', incomplete: 'Erased in part, check the rest by hand', done: 'Erased', rejected: 'Rejected', stale: 'Records changed, ask again', closed: 'Closed without erasing' }

// Used on the privacy page and in Approvals. `canRun` adds the erase and close actions.
// `onList` hands up the list on screen, and nothing while it is loading or failed: there is nothing to approve then.
export function EraseDetail({ id, canRun = false, onChange, onList, ticked, onTick }: { id: string; canRun?: boolean; onChange?: () => void; onList?: (list: EraseList | undefined) => void; ticked?: boolean; onTick?: (ticked: boolean) => void }) {
  const mask = useMaskName()
  const [found, setFound] = useState<Request | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [asking, setAsking] = useState<'run' | 'close' | null>(null)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  // Repeating task -> the version of its words the admin says no longer has the name.
  const [sure, setSure] = useState<Record<string, string>>({})
  const head = useRef<HTMLParagraphElement>(null)
  // Retry leaves with the error it sits under, so focus moves to what it loaded.
  const retried = useRef(false)
  useEffect(() => {
    if (!found || !retried.current) return
    retried.current = false
    head.current?.focus()
  }, [found])
  useEffect(() => {
    let current = true
    onList?.(undefined)
    privacyCall<Request>('privacyRequestGet', { id }).then(result => {
      if (!current) return
      setFound(result)
      if (retried.current) setError('')
      onTick?.(false)
      onList?.(result)
    }, (failure: Error) => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [id, reload, onList, onTick])
  // Checking again erases nothing, so it asks no confirmation.
  const act = async (action = asking) => {
    setAsking(null)
    setError('')
    setNote('')
    setBusy(true)
    try {
      if (action === 'close') await privacyCall('privacyEraseClose', { id })
      else {
        const result = await privacyCall<{ status: string }>('privacyEraseRun', { id, ...(found?.recheck ? { confirmed: sure } : {}) })
        // A stopped run says why in the request itself, which is read again below.
        if (result.status !== 'stopped') setNote(result.status === 'pending' ? 'More records appeared since the approval. It has been sent for approval again.'
          : result.status !== 'incomplete' ? 'The details are erased.'
          : found?.recheck || found?.kept.some(path => path.startsWith('task_recurrences/')) ? 'Not finished. A repeating task still needs your confirmation, or a record could not be told apart. Read its words below, change or pause it, then check again.'
          : 'Not finished: some records could not be told apart. They are listed below.')
      }
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
      // The button that was used is gone or greyed out by now.
      head.current?.focus()
      setReload(count => count + 1)
      onChange?.()
    }
  }
  const again = () => { setError(''); setReload(count => count + 1) }
  if (!found) return error ? <><Banner tone="bad">{error}</Banner><div><Button size="sm" onClick={() => { retried.current = true; setReload(count => count + 1) }}>Retry</Button></div></> : <p className="muted">Loading…</p>
  const open = ['pending', 'approved', 'running', 'stopped'].includes(found.status)
  const kept = keptGroups(found.kept, found.keptReasons, found.more).map(group => <p key={group.label + group.why}><b>{group.label}: {group.count}</b> <small className="muted">{group.why} {group.ids.join(', ')}{group.rest ? ` and ${group.rest} more` : ''}</small></p>)
  return (<div className="erase-detail">
    <p ref={head} tabIndex={-1}><b>{ERASE_STATUS[found.status] ?? found.status}</b> <small className="muted">{found.looked} · asked by {found.requestedBy} · {found.reason}</small></p>
    <div><Button size="sm" disabled={busy} onClick={again}>Refresh</Button></div>
    {note && <Banner tone="good">{note}</Banner>}
    {error && <Banner tone="bad">{error}</Banner>}
    {open && !!found.mergedBefore?.length && <Banner tone="warn">{mergedSentence(found.mergedBefore.map(lead => ({ ...lead, name: mask(lead.name) })))}
      {onTick && <label className="hr-check"><input type="checkbox" checked={ticked === true} onChange={event => onTick(event.target.checked)} /> I accept that their history is erased too</label>}
    </Banner>}
    {found.status === 'stopped' && <Banner tone="warn">{found.stoppedWhy} What was not reached is kept. Settle that, then check again: what is left goes for approval.</Banner>}
    {open ? <>
      <h4>Will be erased</h4>
      {recordGroups(found.records).map(group => <details key={group.collection}><summary>{group.label}: {group.rows.length}</summary>
        {group.rows.map((row, index) => <p key={row.id || index}>{mask(row.name) || 'No name'} <small className="muted">{row.id} · {row.numberOnly ? 'only the phone number: ' : ''}{fieldWords(row.fields)}</small></p>)}
      </details>)}
      <h4>Kept, and why</h4>
      {!found.kept.length && <p className="muted">Nothing that was found is kept.</p>}
      {kept}
      {found.leftOut.length > 0 && <p>Left alone, sharing the number or email: {found.leftOut.map(name => mask(name)).join(', ')}</p>}
      <p className="muted">Not covered: files, call recordings, Google Calendar, Telegram, mail already sent and providers’ own copies. Booking and finance records are kept on purpose. Staff alerts sent before 23 December 2026 may still name the person.</p>
    </> : found.status === 'incomplete' ? <><h4>Still to check by hand</h4>{kept}
      {canRun && found.recheck && <><p className="muted">A repeating task listed above named this person and still makes tasks. Take the name out of it or pause it, then check again.</p>
        {found.wording?.map(task => <div key={task.path}><p><b>{task.title}</b> <small className="muted">{task.notes} ({task.path})</small></p>
          {task.changed ? <label className="hr-check"><input type="checkbox" checked={sure[task.path] === task.version} onChange={event => setSure(all => ({ ...all, [task.path]: event.target.checked ? task.version : '' }))} /> The name is no longer in these words</label>
            : <p className="muted">These are still the words that named the person.</p>}
        </div>)}
        <div className="hr-actions"><Button busy={busy} onClick={() => void act('run')}>Check again</Button></div></>}
    </> : found.status === 'done' ? <><h4>Kept, check by hand if needed</h4>{found.kept.length ? kept : <p className="muted">Nothing that was found is kept.</p>}
      <p className="muted">The erased records are no longer listed. This list of what was kept stays with the request.</p></> : <p className="muted">The list is dropped once a request is settled.</p>}
    {canRun && ['approved', 'running', 'stopped'].includes(found.status) && <div className="hr-actions">
      <Button variant="danger" busy={busy} onClick={() => setAsking('run')}>{found.status === 'stopped' ? 'Check again' : 'Erase now'}</Button>
      {(found.status === 'approved' || found.status === 'stopped') && <Button disabled={busy} onClick={() => setAsking('close')}>Close without erasing</Button>}
    </div>}
    {asking && <ConfirmDialog title={asking === 'run' ? 'Erase these details?' : 'Close this request?'} body={asking === 'run' ? confirmSentence(found, mask) : found.status === 'stopped' ? 'Nothing more is erased. The request cannot be reopened.' : 'Nothing is erased. The request cannot be reopened.'} confirmLabel={asking === 'run' ? 'Erase' : 'Close request'} destructive={asking === 'run'} onConfirm={() => { void act() }} onCancel={() => setAsking(null)} />}
  </div>)
}
