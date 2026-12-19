import { useMemo, useState } from 'react'
import type { Lists } from '../../../functions/src/crm/listsLib'
import type { UnitEvent } from '../../../functions/src/crm/unitControlsLib'
import type { VillaType } from '../../../functions/src/crm/villaTypesLib'
import { csvFilename, toCsv, unitColumns } from '../../crm/csvExport'
import { grandTotalOf, movement, unsoldValue, velocity, type ReportUnit, type ValueGroup } from '../../crm/inventoryReports'
import type { Rates } from '../../crm/pricing'

export type InventoryReportLabels = {
  movement: string; period: string; blocked: string; booked: string; released: string; velocity: string; target: string; perMonth: string; noTarget: string
  unsold: string; byOwner: string; byType: string; villas: string; value: string; unpriced: string; exportUnits: string; none: string; noEvents: string
}
export const DEFAULT_REPORT_LABELS: InventoryReportLabels = {
  movement: 'Movement', period: 'Period', blocked: 'Blocked', booked: 'Booked', released: 'Released', velocity: 'Sales velocity', target: 'Target', perMonth: 'this month', noTarget: 'No target set',
  unsold: 'Unsold value', byOwner: 'By owner', byType: 'By villa type', villas: 'Villas', value: 'Value', unpriced: 'Unpriced', exportUnits: 'Export units (CSV)', none: '—', noEvents: 'No activity yet',
}
const tap = { minHeight: 44, minWidth: 44 } as const
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

function Groups({ title, rows, text }: { title: string; rows: ValueGroup[]; text: InventoryReportLabels }) {
  return (
    <div style={{ minWidth: 0, marginBottom: 12 }}>
      <b>{title}</b>
      <table className="tbl" style={{ width: '100%', tableLayout: 'fixed' }}>
        <tbody>
          {rows.map(row => (
            <tr key={row.key}>
              <td style={{ whiteSpace: 'normal' }}>{row.label}</td>
              <td className="num" style={{ width: '18%' }}>{row.count}</td>
              <td className="num" style={{ width: '34%', whiteSpace: 'normal' }}>{inr(row.value)}{row.unpriced > 0 && <small className="muted"> · {row.unpriced} {text.unpriced}</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// bookedStatuses / unsoldStatuses are the admin's status names; velocityPerMonth is inventoryControls.velocityPerMonth.
export function InventoryReports({ units, events, lists, rates, types, bookedStatuses, unsoldStatuses, velocityPerMonth, now, labels }: {
  units: ReportUnit[]
  events: UnitEvent[]
  lists: Lists
  rates: Rates | null
  types: VillaType[]
  bookedStatuses: string[]
  unsoldStatuses: string[]
  velocityPerMonth: number
  now?: number
  labels?: Partial<InventoryReportLabels>
}) {
  const text = { ...DEFAULT_REPORT_LABELS, ...labels }
  const [by, setBy] = useState<'day' | 'month'>('month')
  const at = now ?? Date.now()
  const ctx = useMemo(() => ({ rates, types }), [rates, types])
  const hasTarget = Number.isFinite(velocityPerMonth) && velocityPerMonth > 0
  const rows = movement(events, bookedStatuses, 0, Infinity, by)
  const pace = velocity(events, bookedStatuses, hasTarget ? velocityPerMonth : 0, at)
  const unsold = unsoldValue(units, unsoldStatuses, lists, ctx, text.none)
  const download = () => {
    const csv = toCsv(unitColumns({ lists, types, grandTotal: unit => grandTotalOf(unit, ctx) }), units)
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: csvFilename('units') })
    link.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="inventory-reports" style={{ maxWidth: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <b>{text.velocity}</b>
        {hasTarget
          ? <span>{pace.booked} / {pace.target} {text.perMonth}{pace.ratio !== null ? ` (${Math.round(pace.ratio * 100)}%)` : ''}</span>
          : <span>{pace.booked} {text.perMonth} · {text.noTarget}</span>}
        <button className="btn" style={{ ...tap, marginLeft: 'auto' }} onClick={download}>{text.exportUnits}</button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <b>{text.movement}</b>
        <div className="seg">
          {(['month', 'day'] as const).map(option => <button key={option} className={by === option ? 'on' : ''} style={tap} onClick={() => setBy(option)}>{option === 'month' ? 'Month' : 'Day'}</button>)}
        </div>
      </div>
      {rows.length === 0 ? <div className="empty" style={{ padding: 16 }}>{text.noEvents}</div> : (
        <table className="tbl" style={{ width: '100%', tableLayout: 'fixed', marginBottom: 12 }}>
          <thead><tr><th>{text.period}</th><th>{text.blocked}</th><th>{text.booked}</th><th>{text.released}</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.period}><td>{row.period}</td><td className="num">{row.block}</td><td className="num">{row.book}</td><td className="num">{row.release}</td></tr>)}</tbody>
        </table>
      )}
      <b>{text.unsold}: {inr(unsold.total.value)} ({unsold.total.count} {text.villas})</b>
      <Groups title={text.byOwner} rows={unsold.byOwner} text={text} />
      <Groups title={text.byType} rows={unsold.byType} text={text} />
    </div>
  )
}
