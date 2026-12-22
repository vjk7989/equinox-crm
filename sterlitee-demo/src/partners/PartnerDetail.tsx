import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { ConfirmDialog } from '../ui/Dialog'
import { DataList, type DataColumn } from '../ui/DataList'
import { Panel } from '../ui/Panel'
import { maskName, usePhoneMasked } from '../crm/mask'
import { inrExact, fmtDT } from '../data/util'
import { AttributionDialog, PartnerFormDialog, ReasonDialog, UploadDialog } from './PartnerDialogs'
import {
  archivePartner, checkTax, disputeCommission, expiryState, fileUrl, KIND_LABEL, STATUS_BADGE, useAttributions, useCommissionRows, versionsOf,
  type Partner, type PartnerFile, type PartnerSettings, type TaxCheck,
} from './partnersClient'
import { PartnerRecords } from './PartnerRecords'

type Row = Record<string, any>
export type PartnerDetailProps = { partner: Partner; settings: PartnerSettings; leads: Row[]; notify: (message: string) => void; onBack: () => void }

type Open = { type: 'edit' | 'archive' | 'move' } | { type: 'upload'; kind: 'kyc' | 'agreement'; docType: string; label: string } | { type: 'dispute'; bookingId: string; disputed: boolean }

const Line = ({ label, value }: { label: string; value: string }) => <div className="dl-field"><span>{label}</span><span>{value || '–'}</span></div>

// The tab is opened on the click itself, or the browser blocks it as a popup.
function view(path: string, fail: (message: string) => void) {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  fileUrl(path).then(url => { if (tab) tab.location.href = url; else window.location.href = url }, () => { tab?.close(); fail("Couldn't open the file. Try again.") })
}

function FileRow({ file, version, alertDays, fail }: { file: PartnerFile; version: number; alertDays: number[]; fail: (message: string) => void }) {
  const expiry = expiryState(file.expiresOn, alertDays)
  return (
    <div className="dl-field">
      <span>v{version} · {file.name}<br /><small className="muted">{file.addedBy} · {fmtDT(file.at)}</small></span>
      <span>{expiry && <Badge tone={expiry.tone}>{expiry.label}</Badge>} <Button size="sm" onClick={() => view(file.path, fail)}>View</Button></span>
    </div>
  )
}

function Versions({ files, alertDays, fail }: { files: PartnerFile[]; alertDays: number[]; fail: (message: string) => void }) {
  if (!files.length) return <p className="muted">Nothing uploaded.</p>
  const [latest, ...older] = files
  return (
    <>
      <FileRow file={latest} version={files.length} alertDays={alertDays} fail={fail} />
      {older.length > 0 && <details><summary>Earlier versions ({older.length})</summary>{older.map((file, index) => <FileRow key={file.path} file={file} version={older.length - index} alertDays={alertDays} fail={fail} />)}</details>}
    </>
  )
}

const REQUEST_TONE: Record<string, 'good' | 'warn' | 'bad'> = { approved: 'good', requested: 'warn', rejected: 'bad' }

function Attributions({ partner, leads }: { partner: Partner; leads: Row[] }) {
  const requests = useAttributions(partner.id)
  const masked = usePhoneMasked()
  const columns: DataColumn<Row>[] = [
    { key: 'lead', header: 'Customer', render: row => maskName(masked, leads.find(lead => lead.id === row.leadId)?.name ?? row.leadId) },
    { key: 'change', header: 'Change', render: row => `${row.from || 'Company'} to ${row.to || 'Company'}` },
    { key: 'reason', header: 'Reason', render: row => String(row.reason ?? '') },
    { key: 'by', header: 'Asked by', render: row => `${row.requestedBy} · ${fmtDT(String(row.at))}` },
    { key: 'status', header: 'Status', render: row => <Badge tone={REQUEST_TONE[String(row.status)] ?? 'mute'}>{String(row.status)}</Badge> },
  ]
  return <DataList label="Attribution requests" columns={columns} rows={[...requests.rows].sort((a, b) => String(b.at).localeCompare(String(a.at)))} rowKey={row => row.id} loading={requests.loading}
    error={requests.failed ? { message: "Couldn't load the requests", onRetry: requests.retry } : undefined} empty={{ message: 'No attribution requests for this partner.' }} />
}

function Disputes({ listItemId, onDispute }: { listItemId: string; onDispute: (bookingId: string, disputed: boolean) => void }) {
  const commissions = useCommissionRows(listItemId)
  const bookings = new Map<string, Row[]>()
  for (const row of commissions.rows as Row[]) {
    if (row.kind === 'clawback' || !row.bookingId) continue
    bookings.set(String(row.bookingId), [...(bookings.get(String(row.bookingId)) ?? []), row])
  }
  const columns: DataColumn<[string, Row[]]>[] = [
    { key: 'booking', header: 'Booking', render: ([id]) => id },
    { key: 'amount', header: 'Commission', render: ([, rows]) => <span className="num">{inrExact(rows.reduce((sum, row) => sum + (Number(row.accruedPaise) || 0), 0) / 100)}</span> },
    { key: 'state', header: 'Dispute', render: ([, rows]) => (rows.some(row => row.disputed) ? <><Badge tone="bad">Disputed</Badge> {String(rows.find(row => row.disputed)?.disputeReason ?? '')}</> : <Badge tone="good">None</Badge>) },
    { key: 'act', header: 'Action', render: ([id, rows]) => { const disputed = rows.some(row => row.disputed); return <Button size="sm" onClick={() => onDispute(id, !disputed)}>{disputed ? 'Lift dispute' : 'Dispute'}</Button> } },
  ]
  return <DataList label="Commission disputes" columns={columns} rows={[...bookings]} rowKey={([id]) => id} loading={commissions.loading}
    error={commissions.failed ? { message: "Couldn't load commissions", onRetry: commissions.retry } : undefined} empty={{ message: 'No commission for this partner yet.' }} />
}

export function PartnerDetail({ partner, settings, leads, notify, onBack }: PartnerDetailProps) {
  const [open, setOpen] = useState<Open | null>(null)
  const [tax, setTax] = useState<TaxCheck | null>(null)
  const [taxError, setTaxError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    setTaxError('')
    void checkTax(partner.id).then(result => {
      if (!live) return
      if (result.ok) setTax(result.data)
      else setTaxError(result.error)
    })
    return () => { live = false }
  }, [partner.id, partner.version, attempt])

  const close = () => setOpen(null)
  const saved = (message: string) => { close(); notify(message) }
  const upload = (kind: 'kyc' | 'agreement', docType: string, label: string) => () => setOpen({ type: 'upload', kind, docType, label })
  const archive = async () => {
    setBusy(true)
    const result = await archivePartner(partner.id, partner.version, !partner.archived)
    setBusy(false)
    close()
    notify(result.ok ? (partner.archived ? 'Partner restored. Switch its logins on again if it had any.' : 'Partner archived') : result.error)
  }
  const rera = expiryState(partner.reraExpiry, settings.alertDays)
  const badge = STATUS_BADGE[partner.status]
  const writable = !partner.archived
  // Document types removed from the settings still have files that must stay visible.
  const retired = [...new Set((partner.kyc ?? []).map(file => file.docType))].filter(docType => !settings.kycDocs.some(doc => doc.id === docType))

  return (
    <div>
      <Button icon={<ArrowLeft size={14} />} onClick={onBack}>Back to partners</Button>
      <h2>{partner.name}</h2>
      <p>{KIND_LABEL[partner.kind]} <Badge tone={badge.tone}>{badge.label}</Badge> {partner.archived && <Badge tone="mute">Archived</Badge>}</p>
      {writable && partner.status === 'pending' && <Banner tone="warn" action={{ label: 'Open Approvals', onClick: () => { window.location.hash = '#/approvals' } }}>Not active until the admin approves it.</Banner>}
      {writable && partner.status === 'rejected' && <Banner tone="bad" action={{ label: 'Edit and send again', onClick: () => setOpen({ type: 'edit' }) }}>The request was rejected.</Banner>}
      {tax && tax.mismatch.length > 0 && tax.commission && <Banner tone="warn">The commission desk has a different {tax.mismatch.map(field => `${field.toUpperCase()} (${tax.commission![field] || 'empty'}, here ${tax.registry[field] || 'empty'})`).join(' and ')}. Payouts use the commission desk's value.</Banner>}
      {taxError && <Banner tone="warn" action={{ label: 'Retry', onClick: () => setAttempt(count => count + 1) }}>PAN and GSTIN could not be compared with the commission desk. {taxError}</Banner>}
      <p>
        {writable && <Button onClick={() => setOpen({ type: 'edit' })}>Edit partner</Button>}{' '}
        <Button onClick={() => setOpen({ type: 'archive' })}>{partner.archived ? 'Restore partner' : 'Archive partner'}</Button>
      </p>

      <Panel title="Details">
        <Line label="PAN" value={partner.pan} />
        <Line label="GSTIN" value={partner.gstin} />
        <Line label="State" value={partner.state} />
        <Line label="RERA number" value={partner.reraNo} />
        <div className="dl-field"><span>RERA expiry</span><span>{rera ? <Badge tone={rera.tone}>{rera.label}</Badge> : '–'}</span></div>
      </Panel>

      <Panel title="KYC documents">
        {[...settings.kycDocs, ...retired.map(id => ({ id, label: versionsOf(partner.kyc, id)[0].name, mandatory: false }))].map(doc => {
          const files = versionsOf(partner.kyc, doc.id)
          return (
            <Panel key={doc.id} title={doc.label} actions={writable && !retired.includes(doc.id) && <Button size="sm" onClick={upload('kyc', doc.id, doc.label)}>Upload</Button>}>
              {!files.length && doc.mandatory && <Badge tone="warn">Required, missing</Badge>}
              <Versions files={files} alertDays={settings.alertDays} fail={notify} />
            </Panel>
          )
        })}
      </Panel>

      <Panel title="Agreements" actions={writable && <Button size="sm" onClick={upload('agreement', '', 'Agreement')}>Upload agreement</Button>}>
        <Versions files={versionsOf(partner.agreements)} alertDays={settings.alertDays} fail={notify} />
      </Panel>

      {partner.kind === 'cp' && <>
        <Panel title="Customer attribution" actions={writable && partner.status === 'active' && <Button size="sm" onClick={() => setOpen({ type: 'move' })}>Change a customer's partner</Button>}>
          <Attributions partner={partner} leads={leads} />
        </Panel>
        {partner.listItemId && <Panel title="Commission disputes"><Disputes listItemId={partner.listItemId} onDispute={(bookingId, disputed) => setOpen({ type: 'dispute', bookingId, disputed })} /></Panel>}
      </>}

      <PartnerRecords partner={partner} notify={notify} />
      <Panel title="History">
        <Line label="Added by" value={partner.createdBy ?? ''} />
        <Line label="Approved by" value={partner.approvedBy ?? ''} />
        <Line label="Last changed by" value={partner.updatedBy ?? ''} />
        {partner.archived && <Line label="Archived by" value={partner.archivedBy ?? ''} />}
        {(partner.taxHistory ?? []).map((change, index) => <Line key={index} label={`${change.field.toUpperCase()} changed`} value={`${change.old || 'empty'} to ${change.new || 'empty'} · ${change.by} · ${fmtDT(change.at)}`} />)}
      </Panel>

      {open?.type === 'edit' && <PartnerFormDialog partner={partner} unlisted={[]} onClose={close} onSaved={saved} />}
      {open?.type === 'upload' && <UploadDialog partnerId={partner.id} kind={open.kind} docType={open.docType} label={open.label} onClose={close} onSaved={saved} />}
      {open?.type === 'move' && <AttributionDialog partner={partner} leads={leads} onClose={close} onSaved={saved} />}
      {open?.type === 'dispute' && <ReasonDialog title={open.disputed ? `Dispute commission for ${open.bookingId}` : `Lift the dispute on ${open.bookingId}`} save={open.disputed ? 'Dispute' : 'Lift dispute'}
        send={reason => disputeCommission(open.bookingId, open.disputed, reason)} onClose={close} onSaved={() => saved(open.disputed ? 'Commission frozen' : 'Dispute lifted')} />}
      {open?.type === 'archive' && <ConfirmDialog title={`${partner.archived ? 'Restore' : 'Archive'} ${partner.name}?`} confirmLabel={partner.archived ? 'Restore' : 'Archive'} busy={busy}
        body={partner.archived ? 'The partner can be used again. Portal logins stay off until switched on.' : 'It is taken off the lead form and its portal logins are closed. Past leads and commissions keep it.'}
        onConfirm={() => void archive()} onCancel={close} />}
    </div>
  )
}
