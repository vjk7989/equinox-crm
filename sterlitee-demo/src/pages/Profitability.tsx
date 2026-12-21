import { useState } from 'react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { EmptyState } from '../ui/EmptyState'
import { Panel } from '../ui/Panel'
import { Segmented } from '../ui/Segmented'
import { SkeletonRows } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'
import { useCrmSettings } from '../crm/crmSettings'
import { inr } from '../data/util'
import type { VillaInput, VillaProfit } from '../../functions/src/crm/profitLib'
import {
  ALLOCATION_LABEL, LEVELS, REVENUE_LABEL, allocationNote, computeProfit, hasProfitData, nameOf, rollupsOf, useProfitData,
  type Level, type ProfitInputs, type ProfitResult, type ProfitSettings, type Rollup,
} from '../finance/profitClient'

const rupees = (paise: number) => inr(paise / 100)
const profitCell = (paise: number) => (paise < 0 ? <Badge tone="bad">{rupees(paise)} (loss)</Badge> : <span className="num">{rupees(paise)}</span>)
const money = (paise: number) => <span className="num">{rupees(paise)}</span>

export type ProfitViewProps = {
  result: ProfitResult; villas: VillaInput[]; settings: ProfitSettings; names: { project: (id: string) => string; entity: (id: string) => string; unit: (id: string) => string }
  levels?: Level[]; loading?: boolean; failed?: boolean; retry?: () => void; onOpenSettings?: () => void
}

export function ProfitView({ result, villas, settings, names, levels = ['project', 'villaType', 'entity'], loading, failed, retry, onOpenSettings }: ProfitViewProps) {
  const [level, setLevel] = useState<Level>(levels[0] ?? 'project')
  const [project, setProject] = useState('')
  if (loading) return <SkeletonRows />
  if (failed && retry) return <DataList label="Profitability" rows={[]} columns={[]} rowKey={() => ''} error={{ message: 'Could not load profitability data', onRetry: retry }} empty={{ message: '' }} />
  if (!hasProfitData(result)) {
    return <EmptyState message="No confirmed bookings or project bills yet, so there is nothing to work out. Profit appears once villas are booked and bills are recorded." />
  }
  const keyName = (key: string) => (level === 'project' ? names.project(key) : level === 'entity' ? names.entity(key) : key || 'No type')
  const columns: DataColumn<Rollup>[] = [
    { key: 'key', header: LEVELS.find(item => item.id === level)?.label.replace('By ', '') ?? '', render: row => keyName(row.key) },
    { key: 'rev', header: 'Revenue', render: row => money(row.revenuePaise) },
    { key: 'direct', header: 'Direct bills', render: row => money(row.directPaise) },
    { key: 'comm', header: 'Commission', render: row => money(row.commissionPaise) },
    { key: 'shared', header: 'Shared costs', render: row => money(row.sharedPaise) },
    ...(level === 'project' ? [{ key: 'un', header: 'Unallocated', render: (row: Rollup) => money(row.unallocatedPaise) }] : []),
    { key: 'profit', header: 'Profit', render: row => profitCell(row.profitPaise) },
  ]
  const villaColumns: DataColumn<VillaProfit>[] = [
    { key: 'unit', header: 'Villa', render: row => names.unit(row.unitId) },
    { key: 'type', header: 'Type', render: row => row.villaType },
    { key: 'rev', header: 'Revenue', render: row => money(row.revenuePaise) },
    { key: 'direct', header: 'Direct bills', render: row => money(row.directPaise) },
    { key: 'comm', header: 'Commission', render: row => money(row.commissionPaise) },
    { key: 'shared', header: 'Shared share', render: row => money(row.sharedPaise) },
    { key: 'profit', header: 'Profit', render: row => profitCell(row.profitPaise) },
  ]
  const total = (pick: (row: Rollup) => number) => result.byProject.reduce((sum, row) => sum + pick(row), 0)
  const projectRow = result.byProject.find(row => row.key === project)
  const projectVillas = result.villas.filter(villa => villa.projectId === project)
  const sharedOfProject = (projectRow?.sharedPaise ?? 0) + (projectRow?.unallocatedPaise ?? 0)
  return (
    <div>
      <h2>Profitability</h2>
      <div className="stat-grid">
        <StatTile label="Revenue" value={rupees(total(row => row.revenuePaise))} />
        <StatTile label="Costs" value={rupees(total(row => row.directPaise + row.commissionPaise + row.sharedPaise + row.unallocatedPaise))} />
        <StatTile label="Profit" value={rupees(total(row => row.profitPaise))} tone={total(row => row.profitPaise) < 0 ? 'bad' : undefined} />
      </div>
      <Banner tone="info" action={onOpenSettings ? { label: 'Open Settings', onClick: onOpenSettings } : undefined}>
        Revenue basis: {REVENUE_LABEL[settings.revenueBasis]}. Shared project bills: {ALLOCATION_LABEL[settings.costAlloc]}.
      </Banner>
      {project ? (
        <Panel title={`${names.project(project)}: villas`} actions={<Button size="sm" onClick={() => setProject('')}>Back to projects</Button>}>
          <p>{allocationNote(settings.costAlloc, villas.filter(villa => villa.projectId === project), sharedOfProject)}</p>
          {projectRow && projectRow.unallocatedPaise !== 0 && <Banner tone="warn">{rupees(projectRow.unallocatedPaise)} of shared bills is not pushed to any villa and is counted against the project.</Banner>}
          <DataList label="Villas" rows={projectVillas} columns={villaColumns} rowKey={row => row.unitId} empty={{ message: 'No booked villas in this project yet.' }} />
        </Panel>
      ) : (
        <>
          {levels.length > 1 && <Segmented label="Level" value={level} onChange={setLevel} options={LEVELS.filter(item => levels.includes(item.id))} />}
          {level !== 'project' && <Banner tone="info">Shared costs held at project level are shown under By project only. These totals cover costs pushed to villas.</Banner>}
          <DataList label="Profitability" rows={rollupsOf(result, level)} columns={columns} rowKey={row => row.key} onOpen={level === 'project' ? row => setProject(row.key) : undefined} empty={{ message: 'No data at this level.' }} />
        </>
      )}
    </div>
  )
}

/** Standalone page; the route is registered separately. */
export function Profitability({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { finance, lists, entities, villaTypes } = useCrmSettings()
  const data = useProfitData()
  const inputs: ProfitInputs = { ...data.rows, villaTypes }
  const { result, villas } = computeProfit(inputs, finance.profit)
  const unitNames = new Map(data.rows.units.map(unit => [unit.id, String(unit.unitNo ?? unit.id)]))
  return (
    <ProfitView result={result} villas={villas} settings={finance.profit} loading={data.loading} failed={data.failed} retry={data.retry} onOpenSettings={onOpenSettings}
      names={{ project: id => nameOf(id, lists.projects), entity: id => nameOf(id, entities), unit: id => unitNames.get(id) ?? id }} />
  )
}
