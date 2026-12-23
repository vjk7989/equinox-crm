import { logAudit } from '../../auth/activityLog'
import { csvFilename, dealColumns, downloadPermitted, leadColumns, paymentColumns, toCsv, type ExportLabels } from '../../crm/csvExport'
import { OneAtATime } from '../../crm/OneAtATime'
import type { Deal, Lead, Payment } from '../../data'
import { LeadImportPanel, type LeadImportProps } from './LeadImportPanel'

type Kind = 'leads' | 'deals' | 'payments'
export type DataSectionProps = ExportLabels & { isAdmin: boolean; leads: Lead[]; deals: Deal[]; payments: Payment[]; notify: (message: string) => void; leadImport?: Omit<LeadImportProps, 'leads' | 'notify'> }

export function DataSection({ isAdmin, leads, deals, payments, lists, statuses, finance, bookings, notify, leadImport }: DataSectionProps) {
  if (!isAdmin) return null
  const labels = { lists, statuses, finance, bookings }
  // exportPermit logs the export and supplies the watermark line; without it there is no file.
  const run = (kind: Kind) => {
    const csv = kind === 'leads' ? toCsv(leadColumns(labels), leads) : kind === 'deals' ? toCsv(dealColumns(labels), deals) : toCsv(paymentColumns(labels), payments)
    const count = kind === 'leads' ? leads.length : kind === 'deals' ? deals.length : payments.length
    return downloadPermitted(kind, csvFilename(kind), csv, count).then(refusal => {
      if (refusal) return notify(refusal)
      logAudit('export', `${kind} ${count} rows`)
      notify(`Exported ${count} ${kind}`)
    })
  }
  const buttons: [Kind, string, number][] = [['leads', 'Leads', leads.length], ['deals', 'Deals', deals.length], ['payments', 'Payments', payments.length]]
  return (<>
    <section className="panel">
      <div className="ph"><h3>Data export</h3></div>
      <p className="hr-muted">Download CSV files of the records currently loaded. Admins only; every export is recorded in the activity log.</p>
      <div className="acts">{buttons.map(([kind, label, count]) => <OneAtATime key={kind}><button className="btn" onClick={() => run(kind)}>Export {label} ({count})</button></OneAtATime>)}</div>
    </section>
    {leadImport && <LeadImportPanel {...leadImport} leads={leads} notify={notify} />}
  </>)
}
