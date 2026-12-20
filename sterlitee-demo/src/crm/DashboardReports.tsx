import { useMemo, useState } from 'react'
import { useCrm } from './context'
import { useCrmSettings } from './crmSettings'
import { bandScoreFactor, buildForecast } from './forecast'
import { Select } from '../ui/Select'
import { buildLossReport, withoutReasonCount, type LossDimension, type LossPeriod } from './lossReport'

type Row = Record<string, any>

const PERIODS: { id: LossPeriod; label: string }[] = [{ id: 30, label: 'Last 30 days' }, { id: 90, label: 'Last 90 days' }, { id: 365, label: 'Last year' }, { id: 'all', label: 'All time' }]
const DIMENSIONS: { id: LossDimension; label: string }[] = [{ id: 'source', label: 'Source' }, { id: 'executive', label: 'Executive' }, { id: 'stage', label: 'Stage lost from' }]

export function DashboardReports({ leads }: { leads: Row[] }) {
  const { statuses } = useCrm()
  const { lists, scoring, leadViews } = useCrmSettings()
  const [period, setPeriod] = useState<LossPeriod>(90)
  const [dimension, setDimension] = useState<LossDimension>('source')
  const [open, setOpen] = useState('')
  const now = useMemo(() => Date.now(), [])
  const report = useMemo(() => buildLossReport({ leads, statuses, lists, period, now }), [leads, statuses, lists, period, now])
  const forecast = useMemo(() => buildForecast({ leads, statuses, now, neglectedDays: leadViews.neglected.days, scoreFactor: scoring.enabled ? bandScoreFactor(scoring.forecastFactor) : undefined }), [leads, statuses, now, scoring, leadViews.neglected.days])
  const groups = report.groups[dimension]
  const opened = groups.find(group => group.key === open)
  const names = new Map(leads.map(lead => [String(lead.id), String(lead.name)]))
  const peak = Math.max(1, ...forecast.months.map(month => month.expected))
  return (
    <div className="grid2">
      <div className="panel"><h3>Lost leads</h3>
        <div className="row rep-filters">
          <Select label="Period" value={String(period)} onChange={value => setPeriod(value === 'all' ? 'all' : (Number(value) as LossPeriod))} options={PERIODS.map(item => ({ value: String(item.id), label: item.label }))} />
          <Select label="Group by" value={dimension} onChange={value => { setDimension(value as LossDimension); setOpen('') }} options={DIMENSIONS.map(item => ({ value: item.id, label: `By ${item.label.toLowerCase()}` }))} />
          <span className="rep-count"><b>{report.total} lost</b>{report.total > 0 && <span className="muted"> · with reason {report.total - withoutReasonCount(report)} · without {withoutReasonCount(report)}</span>}</span>
        </div>
        {report.total === 0 ? <p className="muted">No lost leads in this period.</p> : <>
          <table className="tbl small"><thead><tr><th>{DIMENSIONS.find(item => item.id === dimension)!.label}</th><th>Lost</th><th>Top reason</th></tr></thead>
            <tbody>{groups.map(group => <tr key={group.key} onClick={() => setOpen(open === group.key ? '' : group.key)} className="rep-row" aria-selected={open === group.key}><td>{group.label}</td><td className="num">{group.count}</td><td>{group.reasons[0]?.label} ({group.reasons[0]?.count})</td></tr>)}</tbody></table>
          {opened && <div className="note" role="region" aria-label={`Leads lost: ${opened.label}`}>
            <b>{opened.label}</b>: {opened.reasons.map(reason => `${reason.label} ${reason.count}`).join(', ')}
            <ul>{opened.leadIds.map(id => <li key={id}>{names.get(id) ?? id}</li>)}</ul></div>}
          <h4>Reasons</h4>{report.reasons.map(item => <div className="fun" key={item.key}><span>{item.label}</span><progress className="fun-bar" aria-label={`${item.label}: ${item.count}`} value={item.count} max={report.reasons[0].count} /><b>{item.count}</b></div>)}
          {report.competitors.length > 0 && <><h4>Top competitors</h4>{report.competitors.map(item => <div className="fun" key={item.key}><span>{item.label}</span><progress className="fun-bar" aria-label={`${item.label}: ${item.count}`} value={item.count} max={report.competitors[0].count} /><b>{item.count}</b></div>)}</>}
        </>}
      </div>
      <div className="panel"><h3>Sales forecast</h3>
        {!forecast.configured ? <p className="muted">Set a booking chance per status in Settings, Lead statuses, to see the forecast.</p> : <>
          <p className="muted">{forecast.openLeads} open leads{forecast.staleLeads > 0 ? ` · ${forecast.staleLeads} not contacted in ${leadViews.neglected.days} days left out` : ''} · about {forecast.total} expected bookings in 3 months</p>
          {forecast.months.map(month => <div className="fun" key={month.key}><span>{month.label}</span><progress className="fun-bar" aria-label={`${month.label}: ${month.expected}`} value={month.expected} max={peak} /><b>{month.expected}</b></div>)}
        </>}
      </div>
    </div>
  )
}
