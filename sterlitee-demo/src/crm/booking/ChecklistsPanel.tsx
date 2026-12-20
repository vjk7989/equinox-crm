import { useContext } from 'react'
import { fmtDT, istDate } from '../../data/util'
import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataList, type DataColumn } from '../../ui/DataList'
import { Panel } from '../../ui/Panel'
import { CrmContext } from '../context'
import { can, progressOf, setChecklistStep, stepViews, useAction, type PanelProps, type StepTrack, type StepView } from './documentsClient'

const TRACKS: { id: StepTrack; title: string; list: 'loanSteps' | 'registrationSteps' }[] = [
  { id: 'loan', title: 'Home loan', list: 'loanSteps' },
  { id: 'registration', title: 'Registration', list: 'registrationSteps' },
]

// Tomorrow 10:00 IST, as the start of the follow-up task.
const tomorrowTen = (now = new Date()) => `${istDate(new Date(now.getTime() + 86_400_000).toISOString())}T10:00:00+05:30`

export function ChecklistsPanel({ booking, customer, settings, role }: PanelProps) {
  const crm = useContext(CrmContext)
  const { busy, error, run } = useAction()
  const mayEdit = can(role, settings, 'handover') && booking.status !== 'cancelled'
  const customerName = String(customer?.applicants?.[0]?.name ?? booking.customerName ?? '')
  const createTask = (title: string) => crm?.schedule({
    kind: 'task', leadId: String(customer?.leadId ?? ''), leadName: customerName, project: String(booking.project ?? ''), start: tomorrowTen(), minutes: 30, exec: crm.user.name, notes: `${booking.number ?? booking.id}: ${title}`,
  })
  const columns = (track: StepTrack): DataColumn<StepView>[] => [
    { key: 'step', header: 'Step', render: row => row.label },
    { key: 'state', header: 'Status', render: row => (row.done ? <Badge tone="good">Done</Badge> : <Badge tone="mute">Pending</Badge>) },
    { key: 'who', header: 'Who and when', render: row => (row.by ? `${row.by} · ${fmtDT(row.at)}` : '—') },
    {
      key: 'act', header: 'Actions',
      render: row => (
        <>
          {mayEdit && <Button size="sm" busy={busy} onClick={() => void run(() => setChecklistStep(String(booking.id), track, row.id, !row.done))}>{row.done ? 'Undo' : 'Mark done'}</Button>}
          {crm && !row.done && <Button size="sm" onClick={() => createTask(row.label)}>Create task</Button>}
        </>
      ),
    },
  ]
  return (
    <>
      {error && <Banner tone="bad">{error}</Banner>}
      {TRACKS.map(track => {
        const rows = stepViews(settings.lists[track.list], booking[track.id])
        const { done, total } = progressOf(rows)
        return (
          <Panel key={track.id} title={`${track.title} (${done} of ${total})`}>
            <DataList rows={rows} columns={columns(track.id)} rowKey={row => row.id} label={track.title} empty={{ message: 'No steps are set up. An admin can add them in CRM Settings.' }} />
          </Panel>
        )
      })}
    </>
  )
}
