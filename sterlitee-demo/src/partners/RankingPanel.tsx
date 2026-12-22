import { useEffect, useState } from 'react'
import { useCrmSettings } from '../crm/crmSettings'
import { inrExact } from '../data/util'
import { Banner } from '../ui/Banner'
import { DataList } from '../ui/DataList'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { Panel } from '../ui/Panel'
import { StatTile } from '../ui/StatTile'
import { partnerRanking, todayIst, type Figures, type Ranking } from './partnersClient'

const paise = (value: number) => inrExact(value / 100)
const figureColumns = <TRow extends Figures>() => [
  { key: 'leads', header: 'Leads', render: (row: TRow) => row.leads },
  { key: 'visits', header: 'Visits', render: (row: TRow) => row.visits },
  { key: 'bookings', header: 'Bookings', render: (row: TRow) => row.bookings },
  { key: 'commission', header: 'Commission', render: (row: TRow) => paise(row.commissionPaise) },
]
const monthsBefore = (month: string, back: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 7)

export function RankingPanel() {
  const { lists } = useCrmSettings()
  const [to, setTo] = useState(() => todayIst().slice(0, 7))
  const [from, setFrom] = useState(() => monthsBefore(todayIst().slice(0, 7), 2))
  const [projectId, setProjectId] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ report: Ranking | null; error: string; loading: boolean }>({ report: null, error: '', loading: true })
  useEffect(() => {
    if (!from || !to) return setState({ report: null, error: '', loading: false })
    let current = true
    setState({ report: null, error: '', loading: true })
    void partnerRanking({ from, to, projectId }).then(result => {
      if (current) setState(result.ok ? { report: result.data, error: '', loading: false } : { report: null, error: result.error, loading: false })
    })
    return () => { current = false }
  }, [from, to, projectId, attempt])
  const { report, error, loading } = state
  return (
    <div>
      <FilterBar label="Ranking period">
        <Field label="From month"><input type="month" value={from} max={to} onChange={event => setFrom(event.target.value)} /></Field>
        <Field label="To month"><input type="month" value={to} min={from} onChange={event => setTo(event.target.value)} /></Field>
        <Field label="Project"><select value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">All projects</option>{lists.projects.map(project => <option key={project.id} value={project.id}>{project.label}</option>)}</select></Field>
      </FilterBar>
      {error && <Banner tone="bad" action={{ label: 'Retry', onClick: () => setAttempt(count => count + 1) }}>{error}</Banner>}
      {report && <div className="stat-grid">
        <StatTile label="Leads" value={String(report.totals.leads)} />
        <StatTile label="Visits" value={String(report.totals.visits)} />
        <StatTile label="Bookings" value={String(report.totals.bookings)} />
        <StatTile label="Commission" value={paise(report.totals.commissionPaise)} />
      </div>}
      {!error && <>
        <Panel title="Ranking">
          <DataList label="Partner ranking" loading={loading} rows={report?.partners ?? []} rowKey={row => row.partnerId} empty={{ message: from && to ? 'No partner business in this period.' : 'Choose both months.' }}
            columns={[{ key: 'name', header: 'Partner', render: row => row.name }, ...figureColumns<Ranking['partners'][number]>()]} />
        </Panel>
        {report && <Panel title="By month">
          <DataList label="By month" rows={report.months} rowKey={row => row.month} empty={{ message: 'No months in this period.' }}
            columns={[{ key: 'month', header: 'Month', render: row => row.month }, ...figureColumns<Ranking['months'][number]>()]} />
        </Panel>}
      </>}
    </div>
  )
}
