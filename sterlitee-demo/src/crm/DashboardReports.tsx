import { useMemo, useState } from 'react'
import { useCrm } from './context'
import { useCrmSettings } from './crmSettings'
import { bandScoreFactor, buildForecast } from './forecast'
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
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          <select aria-label="Loss period" value={String(period)} onChange={event => setPeriod(event.target.value === 'all' ? 'all' : (Number(event.target.value) as LossPeriod))}>{PERIODS.map(item => <option key={item.id} value={String(item.id)}>{item.label}</option>)}</select>
          <select aria-label="Group losses by" value={dimension} onChange={event => { setDimension(event.target.value as LossDimension); setOpen('') }}>{DIMENSIONS.map(item => <option key={item.id} value={item.id}>By {item.label.toLowerCase()}</option>)}</select>
          <b>{report.total} lost</b>{report.total > 0 && <span className="muted">with reason {report.total - withoutReasonCount(report)} / without {withoutReasonCount(report)}</span>}
        </div>
        {report.total === 0 ? <p className="muted">No lost leads in this period.</p> : <>
          <table className="tbl small"><thead><tr><th>{DIMENSIONS.find(item => item.id === dimension)!.label}</th><th>Lost</th><th>Top reason</th></tr></thead>
            <tbody>{groups.map(group => <tr key={group.key} onClick={() => setOpen(open === group.key ? '' : group.key)} style={{ cursor: 'pointer' }} aria-selected={open === group.key}><td>{group.label}</td><td className="num">{group.count}</td><td>{group.reasons[0]?.label} ({group.reasons[0]?.count})</td></tr>)}</tbody></table>
          {opened && <div className="note" role="region" aria-label={`Leads lost: ${opened.label}`}>
            <b>{opened.label}</b>: {opened.reasons.map(reason => `${reason.label} ${reason.count}`).join(', ')}
            <ul>{opened.leadIds.map(id => <li key={id}>{names.get(id) ?? id}</li>)}</ul></div>}
          <h4>Reasons</h4>{report.reasons.map(item => <div className="fun" key={item.key}><span>{item.label}</span><div><i style={{ width: item.count / report.reasons[0].count * 100 + '%' }} /></div><b>{item.count}</b></div>)}
          {report.competitors.length > 0 && <><h4>Top competitors</h4>{report.competitors.map(item => <div className="fun" key={item.key}><span>{item.label}</span><div><i style={{ width: item.count / report.competitors[0].count * 100 + '%' }} /></div><b>{item.count}</b></div>)}</>}
        </>}
      </div>
      <div className="panel"><h3>Sales forecast</h3>
        {!forecast.configured ? <p className="muted">Set a booking chance per status in Settings, Lead statuses, to see the forecast.</p> : <>
          <p className="muted">{forecast.openLeads} open leads{forecast.staleLeads > 0 ? ` · ${forecast.staleLeads} not contacted in ${leadViews.neglected.days} days left out` : ''} · about {forecast.total} expected bookings in 3 months</p>
          {forecast.months.map(month => <div className="fun" key={month.key}><span>{month.label}</span><div><i style={{ width: month.expected / peak * 100 + '%' }} /></div><b>{month.expected}</b></div>)}
        </>}
      </div>
    </div>
  )
}
