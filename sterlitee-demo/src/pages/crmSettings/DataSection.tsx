import { logAudit } from '../../auth/activityLog'
import { csvFilename, dealColumns, leadColumns, paymentColumns, toCsv, type ExportKind, type ExportLabels } from '../../crm/csvExport'
import type { Deal, Lead, Payment } from '../../data'
import { LeadImportPanel, type LeadImportProps } from './LeadImportPanel'

export type DataSectionProps = ExportLabels & { isAdmin: boolean; leads: Lead[]; deals: Deal[]; payments: Payment[]; notify: (message: string) => void; leadImport?: Omit<LeadImportProps, 'leads' | 'notify'> }

function download(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

export function DataSection({ isAdmin, leads, deals, payments, lists, statuses, notify, leadImport }: DataSectionProps) {
  if (!isAdmin) return null
  const labels = { lists, statuses }
  const run = (kind: ExportKind) => {
    const csv = kind === 'leads' ? toCsv(leadColumns(labels), leads) : kind === 'deals' ? toCsv(dealColumns(labels), deals) : toCsv(paymentColumns(labels), payments)
    const count = kind === 'leads' ? leads.length : kind === 'deals' ? deals.length : payments.length
    download(csvFilename(kind), csv)
    logAudit('export', `${kind} ${count} rows`)
    notify(`Exported ${count} ${kind}`)
  }
  const buttons: [ExportKind, string, number][] = [['leads', 'Leads', leads.length], ['deals', 'Deals', deals.length], ['payments', 'Payments', payments.length]]
  return (<>
    <section className="panel">
      <div className="ph"><h3>Data export</h3></div>
      <p className="hr-muted">Download CSV files of the records currently loaded. Admins only; every export is recorded in the activity log.</p>
      <div className="acts">{buttons.map(([kind, label, count]) => <button key={kind} className="btn" onClick={() => run(kind)}>Export {label} ({count})</button>)}</div>
    </section>
    {leadImport && <LeadImportPanel {...leadImport} leads={leads} notify={notify} />}
  </>)
}
