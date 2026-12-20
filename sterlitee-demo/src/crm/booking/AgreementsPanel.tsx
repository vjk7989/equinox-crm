import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { Panel } from '../../ui/Panel'
import { agreementStep, agreementView, can, useAction, type AgreementTrack, type PanelProps } from './documentsClient'

const TRACKS: { id: AgreementTrack; label: string }[] = [{ id: 'ats', label: 'Agreement to Sell (ATS)' }, { id: 'atb', label: 'Agreement to Build (ATB)' }]

export function AgreementsPanel({ booking, settings, role }: PanelProps) {
  const statuses = settings.lists.agreementStatuses
  const { busy, error, run } = useAction()
  const mayStep = can(role, settings, 'issueDocument') && booking.status !== 'cancelled'
  const labelOf = (id: string) => statuses.find(item => item.id === id)?.label ?? id
  return (
    <Panel title="Agreements">
      {error && <Banner tone="bad">{error}</Banner>}
      {TRACKS.map(track => {
        const view = agreementView(statuses, booking[track.id])
        return (
          <div key={track.id}>
            <h4>{track.label}</h4>
            <p>{view.current ? <Badge tone="info">{labelOf(view.current)}</Badge> : <Badge tone="mute">Not started</Badge>}{view.version > 0 && <> Version {view.version}</>}</p>
            {mayStep && (
              <>
                {view.next && <Button variant="primary" busy={busy} onClick={() => void run(() => agreementStep(String(booking.id), track.id, view.next!.id))}>Move to {view.next.label}</Button>}
                {view.canReissue && <Button busy={busy} onClick={() => void run(() => agreementStep(String(booking.id), track.id, view.current))}>Re-issue {labelOf(view.current)}</Button>}
              </>
            )}
            <Button disabled title="E-sign is not connected yet">E-sign (not set up)</Button>
          </div>
        )
      })}
    </Panel>
  )
}
