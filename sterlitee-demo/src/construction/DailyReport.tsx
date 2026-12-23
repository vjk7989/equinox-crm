import { useEffect, useRef, useState } from 'react'
import { istDate } from '../../functions/src/command/commandLib'
import { addDays, daysFrom } from '../../functions/src/construction/constructionLib'
import { fmtDate } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, uploadPhotos, useDraft, type Report, type SiteData } from './conClient'
import { draftKeys, readDraft } from './drafts'
import { contractorsOf, PhotoPicker, Select, SendError, SentPhotos, Unsent, useMask, useSend } from './siteUi'

type Props = { site: SiteData; projectId: string; email: string; isAdmin: boolean; refresh: () => void }

// Today in India by the phone's clock, or the server's if that is later: a kept copy can be days old.
function useToday(server: string) {
  const [now, setNow] = useState(() => istDate(Date.now()))
  useEffect(() => {
    const check = () => setNow(istDate(Date.now()))
    const timer = setInterval(check, 60_000)
    return () => clearInterval(timer)
  }, [])
  return now > server ? now : server
}

export function DailyReport(props: Props) {
  const { site, projectId, email } = props
  const today = useToday(site.today)
  const [date, setDate] = useState(today)
  const [unsent, setUnsent] = useState<string[]>([])
  const [sentNote, setSentNote] = useState('')
  const [newDay, setNewDay] = useState('')
  const last = useRef(today)
  const prefix = `${email}|report|${projectId}|`
  const look = () => { void draftKeys(prefix).then(keys => setUnsent(keys.map(key => key.slice(prefix.length)).sort()), () => {}) }
  useEffect(look, [prefix, date])
  // Left open past midnight the form moves on, unless something is typed; then it asks.
  useEffect(() => {
    const before = last.current
    last.current = today
    if (before === today || date !== before) return
    let current = true
    readDraft(prefix + before).then(draft => { if (current) { if (draft) setNewDay(today); else setDate(today) } }, () => { if (current) setNewDay(today) })
    return () => { current = false }
  }, [today])
  const pick = (day: string) => { setSentNote(''); setNewDay(''); setDate(day) }
  return (<>
    <Field label="Date" required><input type="date" value={date} max={today} onChange={event => { if (event.target.value) pick(event.target.value) }} /></Field>
    {newDay && newDay !== date && <Banner tone="info">It is now {fmtDate(newDay)}. This entry is still for {fmtDate(date)}.</Banner>}
    {newDay && newDay !== date && <Button onClick={() => pick(newDay)}>Start today's report</Button>}
    {unsent.filter(other => other !== date).map(other => <Button key={other} onClick={() => pick(other)}>Not sent: {fmtDate(other)}</Button>)}
    {sentNote && <Banner tone="good" refusal>{sentNote === date ? 'Report sent.' : `Report sent. It was for ${fmtDate(sentNote)}.`}</Banner>}
    <Day key={prefix + date} {...props} today={today} date={date} draftKey={prefix + date} onSent={() => { setSentNote(date); look() }} />
  </>)
}

type DayProps = Props & { today: string; date: string; draftKey: string; onSent: () => void }
const LISTED = 60

// A day older than the reports that came with the site is fetched; until then it is not shown as empty.
function Day(props: DayProps) {
  const { site, projectId, date } = props
  const listed = site.reports ?? []
  const found = listed.find(row => row.date === date)
  const older = !found && listed.length >= LISTED && date < listed[listed.length - 1].date
  const [fetched, setFetched] = useState<Report | null | undefined>(undefined)
  const [failed, setFailed] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!older) return
    let current = true
    conCall<SiteData>('conSiteGet', { projectId, date }).then(data => {
      if (!current) return
      setFetched(data.dayReport)
      setFailed(data.dayReport === undefined ? 'It was not loaded.' : '')
    }, (failure: Error) => { if (current) setFailed(failure.message) })
    return () => { current = false }
  }, [older, projectId, date, reload])
  if (older && fetched === undefined) {
    return failed
      ? <><Banner tone="warn">This day is older than the newest reports listed here. {failed}</Banner><Button onClick={() => setReload(count => count + 1)}>Try again</Button></>
      : <p className="muted">Loading that day…</p>
  }
  return <ReportForm {...props} report={older ? fetched ?? undefined : found} refresh={() => { props.refresh(); setReload(count => count + 1) }} />
}

const storedOf = (report?: Report) => ({ weatherId: report?.weatherId ?? '', work: report?.work ?? '', issues: report?.issues ?? '', labour: report?.labour ?? [] })

function ReportForm({ site, projectId, email, isAdmin, refresh, today, date, draftKey, report, onSent }: DayProps & { report?: Report }) {
  const mask = useMask()
  const draft = useDraft(draftKey, storedOf(report))
  const { busy, error, send } = useSend(refresh)
  const [preparing, setPreparing] = useState(false)
  const { fields, photos, set } = draft
  if (!draft.loaded) return <p className="muted">Loading…</p>
  const late = !isAdmin && daysFrom(date, today) > site.settings.correctDays
  const locked = !site.canManage || late
  const setLabour = (index: number, patch: Partial<typeof fields.labour[number]>) => set({ labour: fields.labour.map((row, at) => (at === index ? { ...row, ...patch } : row)) })
  // Someone else wrote where this entry was typed: the person chooses.
  const clash = !locked && report && report.updatedBy !== email && draft.clashes.length > 0
  const stored = storedOf(report)
  const shown = (key: keyof typeof stored, value: unknown) => key === 'labour' ? `${(value as typeof fields.labour).length} labour rows`
    : key === 'weatherId' ? site.settings.weather.find(item => item.id === value)?.label ?? 'none' : mask(value) || 'empty'
  const NAMES = { weatherId: 'Weather', work: 'Work done', issues: 'Problems', labour: 'Labour' }
  const submit = () => send(async () => {
    draft.hold()
    const sent = { fields, photos }
    const addPhotos = await uploadPhotos(projectId, photos, draft.uploaded)
    await conCall('conReportSave', { projectId, date, rev: report?.rev ?? 0, requestId: draft.requestId, ...fields, addPhotos })
    await draft.settle(sent, true)
    onSent()
    refresh()
  })
  return (<Panel title={report ? 'Correct the report' : 'Daily report'}>
    {report && <p className="muted">Sent by {report.updatedBy}. Changes are kept in its history.</p>}
    {late && <Banner tone="warn">Reports can be changed for {site.settings.correctDays} days, from {fmtDate(addDays(today, -site.settings.correctDays))}. Ask an admin.</Banner>}
    <Unsent draft={draft} />
    {clash && <fieldset><legend>Sent by someone else since you started</legend>
      {draft.clashes.map(key => <p key={key}><b>{NAMES[key]}</b><br />Theirs: {shown(key, stored[key])}<br />Yours: {shown(key, fields[key])}</p>)}
      <Button onClick={() => draft.settleClash(true)}>Keep mine</Button>
      <Button onClick={() => draft.settleClash(false)}>Use theirs</Button>
    </fieldset>}
    <Select label="Weather" value={fields.weatherId} items={site.settings.weather} disabled={locked} onChange={weatherId => set({ weatherId })} />
    <Field label="Work done" required><textarea rows={4} maxLength={4000} value={locked ? mask(fields.work) : fields.work} readOnly={locked} onChange={event => set({ work: event.target.value })} /></Field>
    <Field label="Problems"><textarea rows={3} maxLength={4000} value={locked ? mask(fields.issues) : fields.issues} readOnly={locked} onChange={event => set({ issues: event.target.value })} /></Field>
    <fieldset><legend>Labour on site</legend>
      {fields.labour.map((row, index) => <div className="con-row" key={index}>
        <Select label="Trade" required value={row.tradeId} items={site.settings.trades} disabled={locked} onChange={tradeId => setLabour(index, { tradeId })} />
        <Select label="Contractor" value={row.contractorId} items={contractorsOf(site)} blank="Own labour" disabled={locked} onChange={contractorId => setLabour(index, { contractorId })} />
        <Field label="Number" required><input type="number" inputMode="numeric" min={0} max={2000} value={Number.isNaN(row.count) ? '' : row.count} readOnly={locked} onChange={event => setLabour(index, { count: event.target.value === '' ? NaN : Number(event.target.value) })} /></Field>
        {!locked && <Button onClick={() => set({ labour: fields.labour.filter((_, at) => at !== index) })}>Remove row</Button>}
      </div>)}
      {!locked && fields.labour.length < 60 && <Button onClick={() => set({ labour: [...fields.labour, { tradeId: '', contractorId: '', count: NaN }] })}>Add labour</Button>}
    </fieldset>
    {report && <SentPhotos kind="report" id={report.id} photos={report.photos} />}
    {!locked && <PhotoPicker photos={photos} disabled={busy} onChange={draft.setPhotos} onWorking={setPreparing} />}
    <SendError error={error} draft={draft} />
    {preparing && <p className="muted">Send waits until the photos are ready.</p>}
    {!locked && <Button variant="primary" busy={busy} disabled={preparing || clash || !fields.work.trim() || fields.labour.some(row => !row.tradeId || !Number.isInteger(row.count))} onClick={() => { void submit() }}>Send report</Button>}
  </Panel>)
}
