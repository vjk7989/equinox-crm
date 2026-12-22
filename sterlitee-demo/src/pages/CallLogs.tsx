import { useContext, useEffect, useMemo, useState } from 'react'
import { Download, ExternalLink, Mic, PhoneIncoming, PhoneOutgoing, Search } from 'lucide-react'
import type { Role } from '../auth/roles'
import { useCrmSettings } from '../crm/crmSettings'
import { callColumns, callDuration, customerLabel, DEFAULT_FILTERS, fetchCalls, filterCalls, fmtCallTime, agentOptions, isMissedInbound, seesAllCalls, STATUS_COLOR, STATUS_FILTERS, type CallFilters, type CallLog, type RangeKey } from '../crm/callLogs'
import { csvFilename, downloadPermitted, toCsv } from '../crm/csvExport'
import { maskName, maskPhone, usePhoneMasked } from '../crm/mask'
import { Button } from '../ui/Button'
import { canHearRecordings, canUseMcube, startMcubeCall } from '../crm/mcube'
import { CrmContext } from '../crm/context'
import { Chip, SkeletonRows, TopBar } from '../ui'
import { EmptyState } from '../ui/EmptyState'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Segmented } from '../ui/Segmented'
import '../styles/call-logs.css'

const RANGES: { id: RangeKey; label: string }[] = [{ id: 'today', label: 'Today' }, { id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }, { id: 'custom', label: 'Custom' }]

function usePhone() {
  const query = '(max-width:600px)'
  const [phone, setPhone] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const media = matchMedia(query)
    const update = () => setPhone(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return phone
}

function Recording({ call, playing, onPlay, canHear }: { call: CallLog; playing: string; onPlay: (id: string) => void; canHear: boolean }) {
  const callerLabel = useCallerLabel()
  if (!call.recordingUrl || !canHear) return <span className="muted">—</span>
  if (playing === call.id) return <audio controls autoPlay preload="none" src={call.recordingUrl} onEnded={() => onPlay('')} />
  return <button className="btn" aria-label={`Play recording of ${callerLabel(call)}`} onClick={() => onPlay(call.id)}><Mic size={14} />Play</button>
}

// The number stands in for a missing lead name, so the label is masked with it.
function useCallerLabel() {
  const masked = usePhoneMasked()
  return (call: CallLog) => maskName(masked, customerLabel(masked ? { ...call, customerNumber: maskPhone(call.customerNumber) } : call))
}

const Direction = ({ call }: { call: CallLog }) => call.direction === 'inbound'
  ? <span className="cl-dir" title="Inbound"><PhoneIncoming size={14} />In</span>
  : <span className="cl-dir" title="Outbound"><PhoneOutgoing size={14} />Out</span>

function LeadLink({ call }: { call: CallLog }) {
  const callerLabel = useCallerLabel()
  return call.leadId ? <a className="btn" href={'#/leads/' + encodeURIComponent(call.leadId)} aria-label={`Open lead ${callerLabel(call)}`}><ExternalLink size={14} />Lead</a> : null
}

// Same call path as the lead page: MCube rings the agent's phone when it is set up, otherwise the device dialer opens.
function CallBack({ call }: { call: CallLog }) {
  const { telephony } = useCrmSettings()
  const crm = useContext(CrmContext)
  const [calling, setCalling] = useState(false)
  const callerLabel = useCallerLabel()
  const masked = usePhoneMasked()
  if (!isMissedInbound(call)) return null
  if (crm && call.leadId && canUseMcube(telephony, crm.user.email)) {
    const start = () => {
      setCalling(true)
      void startMcubeCall(call.leadId).then(result => crm.notify(result.ok ? `MCube is calling your phone \u2014 pick up to connect to ${callerLabel(call)}` : result.error)).finally(() => setTimeout(() => setCalling(false), 3000))
    }
    return <button type="button" className="btn pri" disabled={calling} onClick={start}>Call back</button>
  }
  const number = call.customerNumber.replace(/[^\d+]/g, '')
  if (!number) return null
  // A tel: link would carry the hidden number.
  if (masked) return <Button variant="primary" onClick={() => { window.location.href = `tel:${number}` }}>Call back</Button>
  return <a className="btn pri" href={`tel:${number}`}>Call back</a>
}

export function CallLogs({ role, email }: { role: Role; email: string }) {
  const { telephony } = useCrmSettings()
  const phone = usePhone()
  const all = seesAllCalls(role)
  const canHear = canHearRecordings(telephony, all)
  const [filters, setFilters] = useState<CallFilters>(DEFAULT_FILTERS)
  const [pages, setPages] = useState(1)
  const [visible, setVisible] = useState(50)
  const [calls, setCalls] = useState<CallLog[]>([])
  const [more, setMore] = useState(false)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [playing, setPlaying] = useState('')
  const [attempt, setAttempt] = useState(0)
  const set = (changes: Partial<CallFilters>) => { setFilters(current => ({ ...current, ...changes })); setVisible(50) }
  // Only the date range reaches the server for admins; everything else filters what is already loaded.
  const serverKey = all ? `${filters.range}|${filters.from}|${filters.to}` : 'own'
  useEffect(() => { setPages(1) }, [serverKey])
  useEffect(() => {
    let alive = true
    setState(current => (current === 'ready' ? current : 'loading'))
    fetchCalls({ role, email, filters, pages }).then(result => { if (alive) { setCalls(result.calls); setMore(result.more); setState('ready') } }).catch(() => { if (alive) setState('error') })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey, pages, email, role.id, attempt])
  const list = useMemo(() => filterCalls(calls, filters), [calls, filters])
  const shown = list.slice(0, visible)
  const agents = useMemo(() => agentOptions(calls), [calls])
  const masked = usePhoneMasked()
  const callerLabel = useCallerLabel()
  const [exportNote, setExportNote] = useState('')
  const [exporting, setExporting] = useState(false)
  const exportCsv = async () => {
    setExporting(true)
    setExportNote('')
    const rows = masked ? list.map(call => ({ ...call, leadName: maskName(true, call.leadName), customerNumber: maskPhone(call.customerNumber) })) : list
    setExportNote(await downloadPermitted('call-logs', csvFilename('call-logs'), toCsv(callColumns(canHear), rows), rows.length))
    setExporting(false)
  }
  const canLoadMore = visible < list.length || more
  const loadMore = () => { if (visible < list.length) setVisible(visible + 50); else setPages(pages + 1) }
  return (<>
    <TopBar title="Call logs" icon={<PhoneIncoming size={16} />}>
      <div className="search"><Search size={14} /><input placeholder="Search number or name…" aria-label="Search calls" value={filters.search} onChange={event => set({ search: event.target.value })} /></div>
      {all && <button className="btn" disabled={!list.length || exporting} aria-busy={exporting || undefined} onClick={() => void exportCsv()}><Download size={14} />Export CSV</button>}
    </TopBar>
    <div className="pad">
      {exportNote && <div className="note" role="alert">{exportNote}</div>}
      <FilterBar label="Call filters">
        <Segmented label="Date range" value={filters.range} onChange={range => set({ range })} options={RANGES.map(item => ({ id: item.id, label: item.label }))} />
        {filters.range === 'custom' && <>
          <label className="in"><span>From</span><input type="date" value={filters.from} onChange={event => set({ from: event.target.value })} /></label>
          <label className="in"><span>To</span><input type="date" value={filters.to} onChange={event => set({ to: event.target.value })} /></label>
        </>}
        <label className="in"><span>Direction</span><select value={filters.direction} onChange={event => set({ direction: event.target.value as CallFilters['direction'] })}><option value="">All</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option></select></label>
        <label className="in"><span>Status</span><select value={filters.status} onChange={event => set({ status: event.target.value as CallFilters['status'] })}><option value="">All</option>{STATUS_FILTERS.map(item => <option key={item}>{item}</option>)}</select></label>
        {all && <label className="in"><span>Agent</span><select value={filters.agent} onChange={event => set({ agent: event.target.value })}><option value="">All</option>{agents.map(item => <option key={item.email} value={item.email}>{item.name}</option>)}</select></label>}
      </FilterBar>
      {state === 'loading' && <SkeletonRows label="Loading calls" />}
      {state === 'error' && <LoadError message="Couldn't load the call logs." onRetry={() => { setState('loading'); setAttempt(attempt + 1) }} />}
      {state === 'ready' && !list.length && <EmptyState message={calls.length ? 'No calls match these filters.' : 'No calls yet. Calls made or received through MCube appear here.'} />}
      {state === 'ready' && list.length > 0 && (phone ? (
        <ul className="rc-list cl-cards">
          {shown.map(call => (
            <li key={call.id} className={'rc' + (isMissedInbound(call) ? ' cl-missed' : '')}>
              <div className="rc-h"><b>{callerLabel(call)}</b><Chip v={call.status} color={STATUS_COLOR[call.status]} /></div>
              <div className="rc-m"><Direction call={call} /><span>{fmtCallTime(call.at)}</span><span>{callDuration(call)}</span>{call.agent && <span>{call.agent}</span>}</div>
              <div className="cl-actions"><Recording call={call} playing={playing} onPlay={setPlaying} canHear={canHear} /><CallBack call={call} /><LeadLink call={call} /></div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl small">
            <thead><tr><th>Date and time</th><th>Dir</th><th>Customer</th><th>Agent</th><th>Status</th><th>Duration</th><th>Recording</th><th /></tr></thead>
            <tbody>{shown.map(call => (
              <tr key={call.id} className={isMissedInbound(call) ? 'cl-missed' : ''}>
                <td>{fmtCallTime(call.at)}</td>
                <td><Direction call={call} /></td>
                <td>{callerLabel(call)}{call.leadName && call.customerNumber && <small className="muted"> {masked ? maskPhone(call.customerNumber) : call.customerNumber}</small>}</td>
                <td>{call.agent || '—'}</td>
                <td><Chip v={call.status} color={STATUS_COLOR[call.status]} /></td>
                <td>{callDuration(call)}</td>
                <td><Recording call={call} playing={playing} onPlay={setPlaying} canHear={canHear} /></td>
                <td><CallBack call={call} /> <LeadLink call={call} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      {state === 'ready' && canLoadMore && <div className="ph"><button className="btn" onClick={loadMore}>Load more</button></div>}
    </div>
  </>)
}
