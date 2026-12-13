import { Chip } from '../ui'
import { canView } from '../auth/roles'
import { useCrm } from '../crm/context'
import { useChannelPartners } from '../crm/channelPartnerContext'
import { STATUS_COLORS, isActiveRegistration, isPartnerApplication, registrationState } from '../crm/channelPartners'
import { RegisterClientButton } from './LeadRegistrations'
import { formatStamp } from './CpFields'

type Row = Record<string, any>

// Shown inside a Channel Partner record drawer.
export function PartnerLinks({ partner }: { partner: Row }) {
  const { role } = useCrm()
  const { applications, registrations } = useChannelPartners()
  const application = applications.find(item => isPartnerApplication(item, partner))
  const mine = registrations.filter(item => item.partnerId === partner.id || item.firm === partner.firm)
  const now = Date.now()
  const showEmpanelment = canView(role, 'cp-empanelment')
  const showRegistrations = canView(role, 'lead-registrations')
  if (!showEmpanelment && !showRegistrations) return null
  return (<>
    {showEmpanelment && <>
      <div className="sec">Empanelment</div>
      <div className="fr"><label>Status</label><div>{application ? <Chip v={application.status} color={STATUS_COLORS[application.status]} /> : <span className="muted">No application on file</span>}</div></div>
      {application && <div className="fr"><label>Reviewed</label><div>{application.reviewedBy ? `${formatStamp(application.reviewedAt)} · ${application.reviewedBy}` : 'Not reviewed yet'}</div></div>}
      <div className="fr"><label />{<a href="#/cp-empanelment">Open CP Empanelment</a>}</div>
    </>}
    {showRegistrations && <>
      <div className="sec">Lead registrations</div>
      <div className="fr"><label>Registrations</label><div>{mine.length} total · {mine.filter(item => isActiveRegistration(item, now)).length} active</div></div>
      {mine.slice(0, 3).map(item => <div className="fr" key={item.id}><label>{formatStamp(item.registeredAt)}</label><div>{item.customerName} <Chip v={registrationState(item, now)} color={STATUS_COLORS[registrationState(item, now)]} /></div></div>)}
      <div className="fr"><label /><a href="#/lead-registrations">Open Lead Registrations</a></div>
    </>}
  </>)
}

// Shown on the Partner Portal home.
export function PartnerPortalChannel() {
  const { applications, registrations } = useChannelPartners()
  const application = applications[0]
  const now = Date.now()
  const recent = [...registrations].sort((a, b) => b.registeredAt - a.registeredAt).slice(0, 5)
  return (
    <div className="panel">
      <div className="ph"><h3>Lead registration</h3><RegisterClientButton /></div>
      <div className="fr"><label>Empanelment</label><div>{application ? <Chip v={application.status} color={STATUS_COLORS[application.status]} /> : <span className="muted">No application on file</span>}</div></div>
      {application && application.status !== 'Empanelled' && <p className="note">{application.status === 'Suspended' ? 'Your empanelment is suspended, so new clients cannot be registered.' : 'Client registration opens once your empanelment is approved.'}</p>}
      {recent.length > 0
        ? <table className="tbl small"><thead><tr><th>Customer</th><th>Project</th><th>Result</th><th>Valid until</th></tr></thead>
          <tbody>{recent.map(item => <tr key={item.id}><td>{item.customerName}</td><td>{item.project}</td><td><Chip v={registrationState(item, now)} color={STATUS_COLORS[registrationState(item, now)]} /></td><td>{item.status === 'Accepted' ? formatStamp(item.expiresAt) : '—'}</td></tr>)}</tbody></table>
        : <div className="muted">No registrations yet.</div>}
    </div>
  )
}
