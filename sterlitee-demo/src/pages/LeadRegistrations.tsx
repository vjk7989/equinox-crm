import { useState } from 'react'
import { ClipboardCheck, Filter, Plus, Search, X } from 'lucide-react'
import * as D from '../data'
import { inrShort, toInputDate } from '../data/util'
import { Chip, TopBar, initials } from '../ui'
import { canCreate, canView } from '../auth/roles'
import { useCrm } from '../crm/context'
import { useChannelPartners } from '../crm/channelPartnerContext'
import { BLANK_REGISTRATION_FORM, MAX_NOTE, REGISTRATION_VALIDITY_DAYS, STATUS_COLORS, canRegister, daysLeft, ownerLabel, registrationState, validateRegistration, type Registration, type RegistrationForm, type RegistrationState } from '../crm/channelPartners'
import { Detail, Field, formatStamp } from './CpFields'

const STATE_FILTERS: RegistrationState[] = ['Accepted', 'Duplicate', 'Expired']

const stateChip = (registration: Registration, now: number) => {
  const state = registrationState(registration, now)
  return <Chip v={state} color={STATUS_COLORS[state]} />
}

const validity = (registration: Registration, now: number) => {
  if (registration.status === 'Duplicate') return '—'
  const state = registrationState(registration, now)
  return state === 'Expired' ? `Expired ${formatStamp(registration.expiresAt)}` : `${formatStamp(registration.expiresAt)} · ${daysLeft(registration, now)} d left`
}

export function RegistrationModal({ onClose }: { onClose: () => void }) {
  const { applications, ownFirm, leads, registerClient } = useChannelPartners()
  const eligible = applications.filter(canRegister)
  const [partnerId, setPartnerId] = useState(eligible[0]?.partnerId ?? '')
  const [form, setForm] = useState<RegistrationForm>(BLANK_REGISTRATION_FORM)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [result, setResult] = useState<Registration | null>(null)
  const set = (key: keyof RegistrationForm) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value })
  const own = applications[0]
  const selected = eligible.find(item => item.partnerId === partnerId) ?? eligible[0]
  const submit = () => {
    const found = validateRegistration(form, toInputDate(new Date().toISOString()))
    setErrors(found)
    if (Object.keys(found).length || !selected) return
    setResult(registerClient(form, { id: selected.partnerId, firm: selected.firm, city: selected.city }))
  }
  const lead = result?.leadId ? leads.find(item => item.id === result.leadId) : undefined
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal wide" role="dialog" aria-label="Register client" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">Register client<button className="ico" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
        {result ? (
          <div className="mo-b one">
            <div className={'cp-result ' + (result.status === 'Accepted' ? 'ok' : 'dup')} role="status">
              <b>{result.status === 'Accepted' ? 'Registration accepted' : 'Duplicate registration'}</b>
              {result.status === 'Accepted'
                ? <p>{result.customerName} is registered to {result.firm} until {formatStamp(result.expiresAt)} ({REGISTRATION_VALIDITY_DAYS} days). A lead was created in Fresh status{lead?.exec ? ` and assigned to ${lead.exec}` : ''}.</p>
                : <p>{result.customerName} cannot be registered. Matched on {result.matchField}: {ownerLabel(result, ownFirm)}. No lead was created.</p>}
            </div>
          </div>
        ) : !selected ? (
          <div className="mo-b one"><p className="note">{ownFirm !== null ? `${own ? `Your empanelment is ${own.status.toLowerCase()}. ` : ''}Only empanelled partners can register clients.` : 'There are no empanelled partners yet. Empanel a partner first.'}</p></div>
        ) : (
          <div className="mo-b cp-form">
            {ownFirm === null
              ? <Field label="Channel partner" wide><select value={selected.partnerId} onChange={event => setPartnerId(event.target.value)}>{eligible.map(item => <option key={item.id} value={item.partnerId}>{item.firm}</option>)}</select></Field>
              : <Field label="Channel partner" wide><input value={selected.firm} readOnly /></Field>}
            <Field label="Customer name" error={errors.customerName}><input value={form.customerName} maxLength={100} onChange={set('customerName')} autoFocus /></Field>
            <Field label="Phone" error={errors.phone}><input type="tel" value={form.phone} maxLength={20} onChange={set('phone')} /></Field>
            <Field label="Email (optional)" error={errors.email}><input type="email" value={form.email} maxLength={120} onChange={set('email')} /></Field>
            <Field label="Project" error={errors.project}><select value={form.project} onChange={set('project')}>{D.PROJECTS.map(project => <option key={project}>{project}</option>)}</select></Field>
            <Field label="Configuration" error={errors.config}><select value={form.config} onChange={set('config')}>{D.CONFIGS.map(config => <option key={config}>{config}</option>)}</select></Field>
            <Field label="Budget (₹)" error={errors.budget}><input type="number" min={0} value={form.budget} onChange={set('budget')} /></Field>
            <Field label="Expected visit date (optional)" error={errors.visitDate}><input type="date" value={form.visitDate} onChange={set('visitDate')} /></Field>
            <Field label="Remarks (optional)" wide><textarea rows={3} maxLength={500} value={form.remarks} onChange={set('remarks')} /></Field>
          </div>
        )}
        <div className="mo-f">
          {result || !selected ? <button className="btn pri" onClick={onClose}>Close</button> : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={submit}>Check and register</button></>}
        </div>
      </div>
    </div>
  )
}

export function RegisterClientButton({ label = 'Register client' }: { label?: string }) {
  const { role } = useCrm()
  const [open, setOpen] = useState(false)
  if (!canCreate(role, 'lead-registrations')) return null
  return <><button className="btn pri" onClick={() => setOpen(true)}><Plus size={14} />{label}</button>{open && <RegistrationModal onClose={() => setOpen(false)} />}</>
}

function OverrideModal({ registration, onClose, onConfirm }: { registration: Registration; onClose: () => void; onConfirm: (note: string) => boolean }) {
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const confirm = () => {
    if (!note.trim()) return setError('A note is required to accept a duplicate')
    if (!onConfirm(note)) setError('This registration can no longer be accepted.')
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-label={`Accept duplicate ${registration.customerName}`} onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">Accept duplicate: {registration.customerName}<button className="ico" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <p className="muted">{ownerLabel(registration, null)}. Accepting creates a lead and starts the {REGISTRATION_VALIDITY_DAYS} day validity window.</p>
          <label className="in"><span>Override note (required)</span><textarea rows={4} maxLength={MAX_NOTE} value={note} onChange={event => setNote(event.target.value)} autoFocus />{error && <em className="err">{error}</em>}</label>
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={confirm}>Accept anyway</button></div>
      </div>
    </div>
  )
}

function RegistrationDrawer({ registration, onClose, onOverride }: { registration: Registration; onClose: () => void; onOverride: () => void }) {
  const { role } = useCrm()
  const { leads, ownFirm } = useChannelPartners()
  const now = Date.now()
  const lead = registration.leadId ? leads.find(item => item.id === registration.leadId) : undefined
  const canOverride = ownFirm === null && registration.status === 'Duplicate' && canCreate(role, 'lead-registrations')
  return (
    <div className="drawer" role="complementary" aria-label={`Registration ${registration.customerName}`}>
      <div className="dr-h"><span className="av lg">{initials(registration.customerName)}</span><div><div className="dr-t">{registration.customerName}</div><small>Registration · {registration.id}</small></div><button className="ico" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
      <div className="dr-b">
        <div className="sec">Result</div>
        <div className="fr"><label>Status</label><div>{stateChip(registration, now)}</div></div>
        <Detail label="Valid until">{validity(registration, now) === '—' ? '' : validity(registration, now)}</Detail>
        {registration.status === 'Duplicate' && <p className="note">{ownerLabel(registration, ownFirm)}. Matched on {registration.matchField}.</p>}
        {canOverride && <div className="comm"><button className="btn pri" onClick={onOverride}>Accept anyway</button></div>}
        {registration.overrideNote && <Detail label="Override note">{`${registration.overrideNote} (${registration.overriddenBy})`}</Detail>}
        <Detail label="Lead">{registration.leadId ? (lead && canView(role, 'leads') ? <a href={'#/leads/' + encodeURIComponent(lead.id)}>{lead.id} · {lead.name}</a> : registration.leadId) : ''}</Detail>
        <div className="sec">Client</div>
        <Detail label="Phone">{registration.phone}</Detail>
        <Detail label="Email">{registration.email}</Detail>
        <Detail label="Project">{registration.project}</Detail>
        <Detail label="Configuration">{registration.config}</Detail>
        <Detail label="Budget">{registration.budget ? inrShort(registration.budget) : ''}</Detail>
        <Detail label="Expected visit">{registration.visitDate}</Detail>
        <Detail label="Remarks">{registration.remarks}</Detail>
        <div className="sec">Partner</div>
        <Detail label="Firm">{registration.firm}</Detail>
        <Detail label="Registered by">{`${registration.registeredBy}${registration.onBehalf ? ' (on behalf)' : ''}`}</Detail>
        <Detail label="Registered on">{formatStamp(registration.registeredAt)}</Detail>
      </div>
    </div>
  )
}

export function LeadRegistrations() {
  const { role } = useCrm()
  const { registrations, ownFirm, overrideRegistration } = useChannelPartners()
  const [query, setQuery] = useState('')
  const [state, setState] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [overriding, setOverriding] = useState<string | null>(null)
  const now = Date.now()
  const needle = query.trim().toLowerCase()
  const list = [...registrations]
    .filter(item => (!state || registrationState(item, now) === state) && (!needle || [item.customerName, item.phone, item.email, item.firm, item.project, item.id].some(value => value.toLowerCase().includes(needle))))
    .sort((a, b) => b.registeredAt - a.registeredAt)
  const open = registrations.find(item => item.id === openId)
  const overrideTarget = registrations.find(item => item.id === overriding)
  return (
    <>
      <TopBar title="Lead Registrations" icon={<ClipboardCheck size={16} />}>
        <span className="count">{list.length}</span>
        <div className="search"><Search size={14} /><input aria-label="Search registrations" placeholder="Search…" value={query} onChange={event => setQuery(event.target.value)} /></div>
        <label className="sel"><Filter size={14} /><select aria-label="Result" value={state} onChange={event => setState(event.target.value)}><option value="">All results</option>{STATE_FILTERS.map(item => <option key={item}>{item}</option>)}</select></label>
        {canCreate(role, 'lead-registrations') && <RegisterClientButton />}
      </TopBar>
      {ownFirm !== null && <p className="muted pad-x">Showing registrations of {ownFirm}.</p>}
      <div className="tbl-wrap">
        <table className="tbl small">
          <thead><tr><th>Registered</th><th style={{ minWidth: 160 }}>Customer</th><th>Phone</th><th>Project</th><th>Config</th>{ownFirm === null && <th style={{ minWidth: 180 }}>Partner</th>}<th>Result</th><th>Valid until</th><th>Lead</th></tr></thead>
          <tbody>{list.map(item => (
            <tr key={item.id} className={openId === item.id ? 'sel-row' : ''} onClick={() => setOpenId(item.id)}>
              <td>{formatStamp(item.registeredAt)}</td>
              <td><button className="link-btn" onClick={() => setOpenId(item.id)}>{item.customerName}</button></td>
              <td>{item.phone}</td><td>{item.project}</td><td><Chip v={item.config} /></td>
              {ownFirm === null && <td>{item.firm}</td>}
              <td>{stateChip(item, now)}</td><td>{validity(item, now)}</td><td>{item.leadId || '—'}</td>
            </tr>))}</tbody>
        </table>
        {!list.length && <div className="empty">No registrations match.</div>}
      </div>
      {open && <RegistrationDrawer key={open.id} registration={open} onClose={() => setOpenId(null)} onOverride={() => setOverriding(open.id)} />}
      {overriding && overrideTarget && <OverrideModal registration={overrideTarget} onClose={() => setOverriding(null)} onConfirm={note => { const done = overrideRegistration(overrideTarget, note); if (done) setOverriding(null); return done }} />}
    </>
  )
}
