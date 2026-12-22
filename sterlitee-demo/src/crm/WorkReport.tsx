import { useEffect, useRef, useState } from 'react'
import { useCrmSettings } from './crmSettings'
import { followUpDay } from './followUp'
import type { Staff } from './staff'
import { listReports, saveReport, type WorkReportRow } from './taskClient'
import { fmtDT } from '../data/util'
import { useMaskName } from './mask'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { ConfirmDialog } from '../ui/Dialog'
import '../styles/tasks.css'

const MAX_TEXT = 4000

export function WorkReport({ email, staff, onUnsaved }: { email: string; staff: Staff[]; onUnsaved?: (unsaved: boolean) => void }) {
  const { tasks } = useCrmSettings()
  const me = email.toLowerCase()
  const mask = useMaskName()
  const today = followUpDay(0)
  const nameOf = (who: string) => staff.find(person => person.email === who)?.name ?? who
  const [date, setDate] = useState(today)
  // null until that day's report has loaded, so a save never overwrites one not yet seen.
  const [form, setForm] = useState<{ done: string; pending: string; version?: number } | null>(null)
  const [range, setRange] = useState({ from: followUpDay(-6), to: today })
  const [person, setPerson] = useState('')
  // reports is null while a list is loading or after it failed, so another choice's reports are never left on screen.
  const [found, setFound] = useState<{ reports: WorkReportRow[] | null; team: string[] }>({ reports: null, team: [] })
  const [error, setError] = useState('')
  const [listError, setListError] = useState('')
  const [savedDate, setSavedDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [askDate, setAskDate] = useState('')
  const openDate = useRef(date)
  openDate.current = date
  const latest = useRef(form)
  latest.current = form
  // What the server holds (or is being sent) for the day open, and texts whose save failed after that day was left.
  const base = useRef({ done: '', pending: '' })
  const drafts = useRef<Record<string, { done: string; pending: string }>>({})
  const unsaved = Boolean(form) && (form!.done !== base.current.done || form!.pending !== base.current.pending)
  useEffect(() => { onUnsaved?.(unsaved) }, [unsaved])
  const own = async (day: string) => (await listReports({ from: day, to: day, email: me })).reports.find(report => report.date === day)
  useEffect(() => {
    let current = true
    setForm(null)
    own(date).then(report => {
      if (!current) return
      base.current = { done: report?.done ?? '', pending: report?.pending ?? '' }
      setForm({ ...base.current, ...drafts.current[date], version: report?.version })
      delete drafts.current[date]
    }, (failure: Error) => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [date, me])
  useEffect(() => {
    let current = true
    setListError('')
    setFound(previous => ({ ...previous, reports: null }))
    listReports({ ...range, ...(person ? { email: person } : {}) }).then(result => { if (current) setFound(previous => ({ reports: result.reports, team: [...new Set([...previous.team, ...result.team, ...result.reports.map(report => report.email)])] })) }, (failure: Error) => { if (current) setListError(failure.message) })
    return () => { current = false }
  }, [range, person, reload])
  const save = async () => {
    if (!form) return
    const day = date
    const sent = { done: form.done, pending: form.pending }
    const before = base.current
    base.current = sent
    setError('')
    setSavedDate('')
    setBusy(true)
    try {
      await saveReport({ date: day, ...form })
      setReload(count => count + 1)
      // Only the version is taken back, so words typed while the save was on its way stay.
      const report = await own(day)
      if (openDate.current !== day) return
      setForm(current => current && { ...current, version: report?.version })
      if (latest.current?.done === sent.done && latest.current.pending === sent.pending) setSavedDate(day)
    } catch (failure) {
      if (openDate.current === day) {
        base.current = before
        setError((failure as Error).message)
      } else {
        drafts.current[day] = sent
        setError(`Not saved for ${day}: ${(failure as Error).message}`)
      }
    } finally {
      setBusy(false)
    }
  }
  const edit = (patch: Partial<{ done: string; pending: string }>) => { setSavedDate(''); setForm(current => current && { ...current, ...patch }) }
  const openDay = (day: string) => { setAskDate(''); setSavedDate(''); setError(''); setDate(day) }
  // Kept across filtering; admins read everyone, so whoever has a report is offered too.
  const people = found.team.filter(who => who !== me)
  return (<>
    <div className="panel tsk-form">
      <h4>My report</h4>
      <label className="in"><span>Date</span><input type="date" value={date} min={followUpDay(-tasks.reportDaysBack)} max={today} onChange={event => { if (!event.target.value) return; if (unsaved) setAskDate(event.target.value); else openDay(event.target.value) }} /></label>
      <Field label="What I did" required><textarea aria-label="What I did" rows={4} maxLength={MAX_TEXT} disabled={!form} value={form?.done ?? ''} onChange={event => edit({ done: event.target.value })} /></Field>
      <Field label="Still pending"><textarea aria-label="Still pending" rows={3} maxLength={MAX_TEXT} disabled={!form} value={form?.pending ?? ''} onChange={event => edit({ pending: event.target.value })} /></Field>
      {savedDate === date && <Banner tone="good">Saved</Banner>}
      <Button variant="primary" busy={busy} disabled={!form?.done.trim()} onClick={() => { void save() }}>{form?.version ? 'Save correction' : 'Submit report'}</Button>
    </div>
    {error && <Banner tone="bad">{error}</Banner>}
    {askDate && <ConfirmDialog title="Discard unsaved report?" body="What you typed for this day is not saved." confirmLabel="Discard" cancelLabel="Keep editing" destructive onConfirm={() => openDay(askDate)} onCancel={() => setAskDate('')} />}
    <div className="panel">
      <h4>Reports</h4>
      <label className="in"><span>From</span><input type="date" value={range.from} max={range.to} onChange={event => { if (event.target.value) setRange({ ...range, from: event.target.value }) }} /></label>
      <label className="in"><span>To</span><input type="date" value={range.to} min={range.from} max={today} onChange={event => { if (event.target.value) setRange({ ...range, to: event.target.value }) }} /></label>
      {people.length > 0 && <label className="in"><span>Person</span><select value={person} onChange={event => setPerson(event.target.value)}><option value="">Everyone I can see</option><option value={me}>Me</option>{people.map(who => <option key={who} value={who}>{nameOf(who)}</option>)}</select></label>}
      {listError && <Banner tone="bad">{listError}</Banner>}
      {!found.reports && !listError && <p className="muted">Loading…</p>}
      {found.reports?.length === 0 && <p className="muted">No reports in these dates.</p>}
      {found.reports?.map(report => <div key={report.id}>
        <p><b>{nameOf(report.email)}</b> <small className="muted">{report.date}{report.edits > 0 && ` · corrected ${report.edits} ${report.edits === 1 ? 'time' : 'times'}, last ${fmtDT(report.updatedAt)}`}</small></p>
        <p>{mask(report.done)}</p>
        {report.pending && <p className="muted">Pending: {mask(report.pending)}</p>}
        {report.revisions && report.revisions.length > 0 && <details><summary>Earlier versions</summary>
          {[...report.revisions].reverse().map(revision => <p key={revision.at}><small className="muted">{fmtDT(revision.at)}</small><br />{mask(revision.done)}{revision.pending && <><br />Pending: {mask(revision.pending)}</>}</p>)}
        </details>}
      </div>)}
    </div>
  </>)
}
