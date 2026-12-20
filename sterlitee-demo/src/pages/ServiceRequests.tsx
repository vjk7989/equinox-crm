import { useState } from 'react'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { bySla, slaRank, serviceUpdate, slaState, SLA_LABEL, useServiceRequests, type ServiceRow, type SlaState } from '../crm/serviceClient'
import { useAction } from '../crm/booking/documentsClient'
import { fmtDT } from '../data/util'
import { Badge, type BadgeTone } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { Select } from '../ui/Select'
import { TopBar } from '../ui/TopBar'

const SLA_TONE: Record<SlaState, BadgeTone> = { 'on-time': 'good', 'due-soon': 'warn', overdue: 'bad', closed: 'mute', none: 'mute' }

export const SlaChip = ({ state }: { state: SlaState }) => <Badge tone={SLA_TONE[state]}>{SLA_LABEL[state]}</Badge>

type DetailProps = { row: ServiceRow; closedStatuses: Set<string>; statuses: { id: string; label: string }[]; categoryLabel: string; onClose: () => void }

function Detail({ row, closedStatuses, statuses, categoryLabel, onClose }: DetailProps) {
  const [status, setStatus] = useState(row.status)
  const [note, setNote] = useState('')
  const [owner, setOwner] = useState(row.ownerEmail)
  const { busy, error, run } = useAction()
  const changed = status !== row.status || !!note.trim() || owner.trim().toLowerCase() !== row.ownerEmail
  const save = async () => {
    const done = await run(() => serviceUpdate({ id: row.id, ...(status !== row.status && { status }), ...(note.trim() && { note }), ...(owner.trim().toLowerCase() !== row.ownerEmail && { ownerEmail: owner }) }))
    if (done) onClose()
  }
  return (
    <Dialog title={`${row.number} · ${categoryLabel}`} onClose={onClose} busy={busy}
      footer={requestClose => (<><Button onClick={requestClose}>Close</Button><Button variant="primary" busy={busy} disabled={!changed} onClick={() => void save()}>Save</Button></>)}>
      {error && <Banner tone="bad">{error}</Banner>}
      <p>{row.description}</p>
      <p><SlaChip state={slaState(row.targetAt, closedStatuses.has(row.status))} /> Due {fmtDT(row.targetAt)}{row.underDlp && <> <Badge tone="info">Under DLP</Badge></>}{row.escalatedAt && <> <Badge tone="bad">Escalated</Badge></>}</p>
      <Select label="Status" options={statuses.map(item => ({ value: item.id, label: item.label }))} value={status} onChange={setStatus} />
      <Field label="Owner email"><input type="email" value={owner} onChange={event => setOwner(event.target.value)} /></Field>
      <Field label="Note"><textarea value={note} maxLength={1000} onChange={event => setNote(event.target.value)} /></Field>
      <h4>History</h4>
      <ul>{[...row.history].reverse().map((entry, index) => <li key={index}>{fmtDT(entry.at)} · {entry.by} · {entry.action}{entry.status && ` → ${entry.status}`}{entry.note && `: ${entry.note}`}</li>)}</ul>
    </Dialog>
  )
}

export function ServiceRequests() {
  const { user, role } = useCrm()
  const { lists } = useCrmSettings()
  const { rows, loading, failed } = useServiceRequests(user.email, role.ownOnly === true)
  const [openId, setOpenId] = useState('')
  const closedStatuses = new Set(lists.serviceStatuses.filter(item => item.closed).map(item => item.id))
  const labelOf = (id: string) => lists.serviceCategories.find(item => item.id === id)?.label ?? id
  const stateOf = (row: ServiceRow) => slaState(row.targetAt, closedStatuses.has(row.status))
  const shown = rows.filter(row => !row.archived).sort((a, b) => slaRank(stateOf(a)) - slaRank(stateOf(b)) || bySla(a, b) || 0)
  const open = shown.find(row => row.id === openId)
  const columns: DataColumn<ServiceRow>[] = [
    { key: 'number', header: 'Request', render: row => row.number },
    { key: 'category', header: 'Category', render: row => labelOf(row.category) },
    { key: 'description', header: 'Problem', render: row => row.description },
    { key: 'status', header: 'Status', render: row => <Badge tone="info">{lists.serviceStatuses.find(item => item.id === row.status)?.label ?? row.status}</Badge> },
    { key: 'sla', header: 'SLA', render: row => <><SlaChip state={slaState(row.targetAt, closedStatuses.has(row.status))} />{row.underDlp && <Badge tone="info" dot={false}>Under DLP</Badge>}</> },
    { key: 'owner', header: 'Owner', render: row => row.ownerEmail || '—' },
  ]
  return (
    <>
      <TopBar title="Service requests" />
      <div className="pad">
        <DataList rows={shown} columns={columns} rowKey={row => row.id} loading={loading} label="Service requests" onOpen={row => setOpenId(row.id)}
          error={failed ? { message: 'Could not load service requests.', onRetry: () => window.location.reload() } : undefined}
          empty={{ message: 'No service requests yet.' }} />
      </div>
      {open && <Detail key={open.id} row={open} closedStatuses={closedStatuses} statuses={lists.serviceStatuses.filter(item => item.active || item.id === open.status)} categoryLabel={labelOf(open.category)} onClose={() => setOpenId('')} />}
    </>
  )
}

export default ServiceRequests
