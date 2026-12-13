import { useState } from 'react'
import { BadgeCheck, Plus, Search, Filter, X } from 'lucide-react'
import * as D from '../data'
import { Chip, TopBar, initials } from '../ui'
import { canCreate } from '../auth/roles'
import { useCrm } from '../crm/context'
import { useChannelPartners } from '../crm/channelPartnerContext'
import { BLANK_EMPANELMENT_FORM, EMPANELMENT_STATUSES, MAX_COMMISSION, MAX_NOTE, NOTE_REQUIRED, REVIEW_TRANSITIONS, STATUS_COLORS, findPartnerFor, isActiveRegistration, reviewNoteError, transitionLabel, validateEmpanelment, type Empanelment, type EmpanelmentForm, type EmpanelmentStatus } from '../crm/channelPartners'
import { Detail, Field, formatStamp } from './CpFields'

const statusChip = (status: EmpanelmentStatus) => <Chip v={status} color={STATUS_COLORS[status]} />

function ApplicationModal({ onClose }: { onClose: () => void }) {
  const { applications, submitApplication } = useChannelPartners()
  const [form, setForm] = useState<EmpanelmentForm>(BLANK_EMPANELMENT_FORM)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const set = (key: keyof EmpanelmentForm) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value })
  const toggleProject = (project: string) => setForm({ ...form, projects: form.projects.includes(project) ? form.projects.filter(item => item !== project) : [...form.projects, project] })
  const submit = () => {
    const found = validateEmpanelment(form, applications)
    setErrors(found)
    if (Object.keys(found).length) return
    submitApplication(form)
    onClose()
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal wide" role="dialog" aria-label="New empanelment application" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">New empanelment application<button className="ico" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b cp-form">
          <Field label="Firm name" error={errors.firm}><input value={form.firm} maxLength={120} onChange={set('firm')} autoFocus /></Field>
          <Field label="Contact person" error={errors.contact}><input value={form.contact} maxLength={100} onChange={set('contact')} /></Field>
          <Field label="Phone" error={errors.phone}><input type="tel" value={form.phone} maxLength={20} onChange={set('phone')} /></Field>
          <Field label="Email" error={errors.email}><input type="email" value={form.email} maxLength={120} onChange={set('email')} /></Field>
          <Field label="City" error={errors.city}><input value={form.city} maxLength={60} onChange={set('city')} /></Field>
          <Field label="RERA agent registration no." error={errors.rera}><input value={form.rera} maxLength={20} placeholder="A51800012345" onChange={set('rera')} /></Field>
          <Field label="PAN" error={errors.pan}><input value={form.pan} maxLength={10} placeholder="ABCDE1234F" onChange={set('pan')} /></Field>
          <Field label="GST number (optional)" error={errors.gst}><input value={form.gst} maxLength={15} onChange={set('gst')} /></Field>
          <Field label="Office address" error={errors.address} wide><input value={form.address} maxLength={250} onChange={set('address')} /></Field>
          <Field label="Bank account holder (optional)" error={errors.bankHolder}><input value={form.bankHolder} maxLength={100} onChange={set('bankHolder')} /></Field>
          <Field label="IFSC (optional)" error={errors.ifsc}><input value={form.ifsc} maxLength={11} placeholder="HDFC0001234" onChange={set('ifsc')} /></Field>
          <Field label="Commission slab (%)" error={errors.commission}><input type="number" min={0} max={MAX_COMMISSION} step={0.1} value={form.commission} onChange={set('commission')} /></Field>
          <fieldset className="in span2 proj-pick"><legend>Projects authorised</legend>
            <div className="chk-row">{D.PROJECTS.map(project => <label key={project} className="chk-inline"><input type="checkbox" checked={form.projects.includes(project)} onChange={() => toggleProject(project)} />{project}</label>)}</div>
            {errors.projects && <em className="err">{errors.projects}</em>}
          </fieldset>
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={submit}>Submit application</button></div>
      </div>
    </div>
  )
}

function ReviewModal({ application, to, onClose, onConfirm }: { application: Empanelment; to: EmpanelmentStatus; onClose: () => void; onConfirm: (note: string) => boolean }) {
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const required = NOTE_REQUIRED.includes(to)
  const confirm = () => {
    const problem = reviewNoteError(to, note)
    if (problem) return setError(problem)
    if (!onConfirm(note)) setError('This change is no longer possible. The application may have been updated by someone else.')
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-label={`${transitionLabel(application.status, to)} ${application.firm}`} onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">{transitionLabel(application.status, to)}: {application.firm}<button className="ico" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <div className="tl-move">{statusChip(application.status)}<span aria-hidden>→</span>{statusChip(to)}</div>
          <label className="in"><span>Review note{required ? ' (required)' : ' (optional)'}</span><textarea rows={4} maxLength={MAX_NOTE} value={note} onChange={event => setNote(event.target.value)} autoFocus />{error && <em className="err">{error}</em>}</label>
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={confirm}>{transitionLabel(application.status, to)}</button></div>
      </div>
    </div>
  )
}

function ApplicationDrawer({ application, canManage, onClose, onReview }: { application: Empanelment; canManage: boolean; onClose: () => void; onReview: (to: EmpanelmentStatus) => void }) {
  const { partners, registrations, ownFirm } = useChannelPartners()
  const partner = findPartnerFor(application, partners)
  const mine = registrations.filter(item => item.partnerId === application.partnerId && application.partnerId)
  const now = Date.now()
  return (
    <div className="drawer" role="complementary" aria-label={`Application ${application.firm}`}>
      <div className="dr-h"><span className="av lg">{initials(application.firm)}</span><div><div className="dr-t">{application.firm}</div><small>Application · {application.id}</small></div><button className="ico" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
      <div className="dr-b">
        <div className="sec">Status</div>
        <div className="fr"><label>Status</label><div>{statusChip(application.status)}</div></div>
        {ownFirm !== null && application.status === 'Suspended' && <p className="note">Your empanelment is suspended, so new clients cannot be registered. {application.note}</p>}
        {canManage && REVIEW_TRANSITIONS[application.status].length > 0 && <div className="comm">{REVIEW_TRANSITIONS[application.status].map(to => <button key={to} className={'btn' + (to === 'Empanelled' ? ' pri' : '')} onClick={() => onReview(to)}>{transitionLabel(application.status, to)}</button>)}</div>}
        <Detail label="Reviewed by">{application.reviewedBy}</Detail>
        <Detail label="Reviewed on">{application.reviewedAt ? formatStamp(application.reviewedAt) : ''}</Detail>
        <Detail label="Review note">{application.note}</Detail>
        <div className="sec">Firm</div>
        <Detail label="Contact">{application.contact}</Detail>
        <Detail label="Phone">{application.phone}</Detail>
        <Detail label="Email">{application.email}</Detail>
        <Detail label="City">{application.city}</Detail>
        <Detail label="Office address">{application.address}</Detail>
        <div className="sec">Compliance</div>
        <Detail label="RERA agent no.">{application.rera}</Detail>
        <Detail label="PAN">{application.pan}</Detail>
        <Detail label="GST">{application.gst}</Detail>
        <div className="sec">Commercials</div>
        <Detail label="Commission">{application.commission}%</Detail>
        <Detail label="Account holder">{application.bankHolder}</Detail>
        <Detail label="IFSC">{application.ifsc}</Detail>
        <div className="fr"><label>Projects</label><div className="chips">{application.projects.map(project => <Chip key={project} v={project} />)}</div></div>
        <div className="sec">Linked records</div>
        <Detail label="Channel partner">{partner ? `${partner.firm} · ${partner.id}` : ''}</Detail>
        <Detail label="Registrations">{application.partnerId ? `${mine.length} total · ${mine.filter(item => isActiveRegistration(item, now)).length} active` : ''}</Detail>
        <Detail label="Applied">{`${formatStamp(application.appliedAt)}${application.appliedBy ? ' · ' + application.appliedBy : ''}`}</Detail>
      </div>
    </div>
  )
}

export function CpEmpanelment() {
  const { role } = useCrm()
  const { applications, ownFirm, reviewApplication } = useChannelPartners()
  const canManage = canCreate(role, 'cp-empanelment')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [reviewing, setReviewing] = useState<{ id: string; to: EmpanelmentStatus } | null>(null)
  const needle = query.trim().toLowerCase()
  const list = [...applications]
    .filter(item => (!status || item.status === status) && (!needle || [item.firm, item.contact, item.city, item.rera, item.pan, item.id].some(value => value.toLowerCase().includes(needle))))
    .sort((a, b) => b.appliedAt - a.appliedAt)
  const open = applications.find(item => item.id === openId)
  const reviewTarget = reviewing ? applications.find(item => item.id === reviewing.id) : undefined
  return (
    <>
      <TopBar title="CP Empanelment" icon={<BadgeCheck size={16} />}>
        <span className="count">{list.length}</span>
        <div className="search"><Search size={14} /><input aria-label="Search applications" placeholder="Search…" value={query} onChange={event => setQuery(event.target.value)} /></div>
        <label className="sel"><Filter size={14} /><select aria-label="Status" value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{EMPANELMENT_STATUSES.map(item => <option key={item}>{item}</option>)}</select></label>
        {canManage && <button className="btn pri" onClick={() => setCreating(true)}><Plus size={14} />New application</button>}
      </TopBar>
      {ownFirm !== null && <p className="muted pad-x">Showing the empanelment of {ownFirm}.</p>}
      <div className="tbl-wrap">
        <table className="tbl small">
          <thead><tr><th style={{ minWidth: 220 }}>Firm</th><th>Contact</th><th>City</th><th>RERA agent no.</th><th>Commission</th><th>Projects</th><th>Status</th><th>Applied</th><th>Reviewed by</th></tr></thead>
          <tbody>{list.map(item => (
            <tr key={item.id} className={openId === item.id ? 'sel-row' : ''} onClick={() => setOpenId(item.id)}>
              <td><button className="link-btn" onClick={() => setOpenId(item.id)}>{item.firm}</button></td>
              <td>{item.contact}</td><td>{item.city}</td><td>{item.rera}</td>
              <td className="num">{item.commission}%</td><td className="num">{item.projects.length}</td>
              <td>{statusChip(item.status)}</td><td>{formatStamp(item.appliedAt)}</td><td>{item.reviewedBy || '—'}</td>
            </tr>))}</tbody>
        </table>
        {!list.length && <div className="empty">No applications match.</div>}
      </div>
      {open && <ApplicationDrawer key={open.id} application={open} canManage={canManage} onClose={() => setOpenId(null)} onReview={to => setReviewing({ id: open.id, to })} />}
      {creating && <ApplicationModal onClose={() => setCreating(false)} />}
      {reviewing && reviewTarget && <ReviewModal application={reviewTarget} to={reviewing.to} onClose={() => setReviewing(null)} onConfirm={note => { const done = reviewApplication(reviewTarget, reviewing.to, note); if (done) setReviewing(null); return done }} />}
    </>
  )
}
