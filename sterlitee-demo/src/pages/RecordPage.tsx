import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, MoreHorizontal, X } from 'lucide-react'
import { canCreate, seesAllRecords } from '../auth/roles'
import { ScheduleModal } from '../crm/ScheduleModal'
import type { ScheduleKind } from '../crm/schedule'
import { useSubmit } from '../crm/useSubmit'
import { isPlaceholder } from './siteMapSvg'
import { AssigneeOptions, assigneePatch, assigneeValue, type Staff } from '../crm/staff'
import { quickCallEntry } from '../auth/leadActivities'
import { followUpDay } from '../crm/followUp'
import { Dialog } from '../ui/Dialog'
import { fmtDate, inr } from '../data/util'
import { initials } from '../ui'
import { CommitInput } from '../crm/fields'
import { checkCustom, CustomFieldInputs, customValuesOf } from '../crm/customFieldInputs'
import type { CustomValue } from '../../functions/src/crm/customFieldsLib'
import { useCrm } from '../crm/context'
import { DiscountPanel } from '../crm/DiscountPanel'
import { NegotiationPanel } from '../crm/NegotiationPanel'
import { reasonError } from '../../functions/src/crm/assignLib'
import { useCrmSettings } from '../crm/crmSettings'
import { fieldLabel, isFieldVisible, type FormModule } from '../crm/formSettings'
import { activeItems, type Lists } from '../../functions/src/crm/listsLib'
import { dateWindow, dateWindowProblem, digitsOnly, findDuplicateEmail, findDuplicatePhone, isBlank, lastContactProblem, phoneProblem, useRecordControls, type DetailField, type RecordConfig } from '../crm/recordConfig'
import { GreCheckinPanel } from '../gre/GreCheckinPanel'
import { RecordStatusChip, RecordStatusSelect } from '../crm/RecordStatus'
import { WhatsAppThread } from '../crm/WhatsAppThread'
import { CommButtons, ComposeModal, PhoneLink, useStartCall, RecordComposer, RecordTimeline, RecordingPrompt, useRecordActivity } from '../crm/RecordWorkspace'

type Row = Record<string, any>
type RecordPageProps = { record: Row; config: RecordConfig; canAssign: boolean; staff: Staff[]; onBack: () => void; convert?: { units: { id: string; unitNo: string; project: string; price: number }[]; onBook: (unitId: string) => void | Promise<void> }; onArchive?: () => void | Promise<void>; onRestore?: () => void | Promise<void>; leads?: Row[] }

function SelectField({ label, value, options, labels, disabled, onChange }: { label: string; value: string; options: readonly string[]; labels?: Record<string, string>; disabled: boolean; onChange: (value: string) => void }) {
  const list = options.includes(value) ? options : [isBlank(value) ? '' : value, ...options]
  return <label className="in"><span>{label}</span><select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{list.map(option => <option key={option} value={option}>{option === '' ? '–' : labels?.[option] ?? option}</option>)}</select></label>
}

// Detail fields whose choices are an admin-editable list.
const LIST_OF_FIELD: Record<string, keyof Pick<Lists, 'configs' | 'projects' | 'sources' | 'temperatures' | 'cities' | 'budgetRanges' | 'channelPartners'>> = { partner: 'channelPartners', config: 'configs', project: 'projects', source: 'sources', temperature: 'temperatures', city: 'cities', budgetRange: 'budgetRanges' }

function usePhone() {
  const query = useMemo(() => typeof matchMedia === 'function' ? matchMedia('(max-width:600px)') : null, [])
  const [phone, setPhone] = useState(() => Boolean(query?.matches))
  useEffect(() => {
    if (!query) return
    const sync = () => setPhone(query.matches)
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [query])
  return phone
}

export function RecordPage({ record, config, canAssign, staff, onBack, convert, onArchive, onRestore, leads = [] }: RecordPageProps) {
  const archived = record.archived === 1
  const { notify, role, user, staffNames, schedule } = useCrm()
  const { lists, forms, validation, fields: customDefs, assignment, callOutcomes, followUpShortcuts } = useCrmSettings()
  const outcomes = callOutcomes.filter(item => item.active)
  const shortcuts = followUpShortcuts.filter(item => item.active)
  const [reassign, setReassign] = useState<{ email: string; reason: string; error: string } | null>(null)
  const [customErrors, setCustomErrors] = useState<Record<string, string>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const formModule = config.module as FormModule
  const [scheduling, setScheduling] = useState<ScheduleKind | null>(null)
  const [converting, setConverting] = useState(false)
  const [unitId, setUnitId] = useState('')
  const [deleting, setDeleting] = useState(false)
  const phoneView = usePhone()
  const [more, setMore] = useState(false)
  useEffect(() => {
    if (!more) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setMore(false) }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [more])
  const [logging, setLogging] = useState(false)
  const [outcome, setOutcome] = useState('')
  const [nextDay, setNextDay] = useState('')
  const loggedRef = useRef(false) // the call is already logged: a Retry after a failed follow-up write must not log it again
  const [callNote, setCallNote] = useState('')
  const convertSave = useSubmit()
  const deleteSave = useSubmit()
  const callSave = useSubmit()
  const canSchedule = config.module === 'leads' && (canCreate(role, 'tasks') || canCreate(role, 'visits'))
  // Phones start with Details collapsed so the timeline composer is reachable without scrolling.
  const [detailsOpen, setDetailsOpen] = useState(() => !(typeof matchMedia === 'function' && matchMedia('(max-width:600px)').matches))
  const controls = useRecordControls(config)
  const ctl = useRecordActivity(record, config)
  const startCall = useStartCall(record, ctl)
  const edit = controls.canWrite
  const deal = config.module === 'deals'
  const lead = config.module === 'leads'
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const title = String(record[config.titleKey])
  const patch = (changes: Row) => controls.patch(record.id, changes)
  const patchCustom = (id: string, value: CustomValue) => {
    const checked = checkCustom(customDefs, config.module, role.id, lists, { [id]: value }, true)
    setCustomErrors(checked.errors)
    if (checked.ok) patch({ custom: { ...customValuesOf(record), ...checked.values } })
  }
  const changeStatus = (statusId: string) => { void controls.changeStatus(record, statusId).then(() => ctl.reload()) }
  const renderField = (field: DetailField) => {
    if (field.kind === 'status') return <label key="status" className="in"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} disabled={!edit} onChange={changeStatus} /></label>
    if (field.kind === 'assignee') return canAssign ? <label key="exec" className="in"><span>Assigned to</span><select value={assigneeValue(record, staff)} disabled={!edit} onChange={event => { if (lead && assignment.requireReason && event.target.value !== assigneeValue(record, staff)) setReassign({ email: event.target.value, reason: '', error: '' }); else patch(assigneePatch(staff, event.target.value)) }}><AssigneeOptions record={record} staff={staff} /></select>{reassign && <><input aria-label="Reason for reassignment" placeholder="Reason for reassignment" maxLength={300} value={reassign.reason} onChange={event => setReassign({ ...reassign, reason: event.target.value, error: '' })} />{reassign.error && <em className="err">{reassign.error}</em>}<span className="acts"><button type="button" className="btn pri" onClick={() => { const problem = reasonError(assignment, reassign.reason); if (problem) return setReassign({ ...reassign, error: problem }); patch({ ...assigneePatch(staff, reassign.email), reassignReason: reassign.reason.trim().slice(0, 300) }); setReassign(null) }}>Reassign</button><button type="button" className="btn" onClick={() => setReassign(null)}>Cancel</button></span></>}</label> : null
    if (!isFieldVisible(forms, formModule, field.key)) return null
    const label = fieldLabel(forms, formModule, field.key, field.label)
    const value = record[field.key]
    if (field.key === 'budget' && field.kind === 'readonly') return Number(value) > 0 && isBlank(record.budgetRange) ? <label key={field.key} className="in"><span>{label}</span><div className="ro">{inr(Number(value))}</div></label> : null
    if (field.kind === 'readonly') return value ? <label key={field.key} className="in"><span>{label}</span><div className="ro">{String(value)}</div></label> : null
    if (field.kind === 'select') {
      const items = LIST_OF_FIELD[field.key] ? lists[LIST_OF_FIELD[field.key]] : null
      return <SelectField key={field.key} label={label} value={String(value ?? '')} options={items ? activeItems(items).map(item => item.id) : field.options} labels={items ? Object.fromEntries(items.map(item => [item.id, item.label])) : undefined} disabled={!edit} onChange={next => patch({ [field.key]: next })} />
    }
    if (field.kind === 'date') {
      const windowed = lead && (field.key === 'followUpDate' || field.key === 'revisitDate')
      return <CommitInput key={field.key + value} label={label} type="date" disabled={!edit} min={windowed ? dateWindow().min : undefined} max={windowed ? dateWindow().max : undefined} error={fieldErrors[field.key]} value={String(value ?? '')} onCommit={next => {
        const problem = windowed ? dateWindowProblem(next) : ''
        setFieldErrors(current => ({ ...current, [field.key]: problem }))
        if (!problem) patch({ [field.key]: next })
      }} />
    }
    if (field.kind === 'number') return <CommitInput key={field.key + value} label={label} type="number" disabled={!edit} placeholder="–" value={Number(value) > 0 ? String(value) : ''} onCommit={next => { const amount = Number(next); if (Number.isFinite(amount) && amount > 0) patch({ [field.key]: amount }) }} />
    const isPhone = field.key === 'phone' || field.key === 'altPhone'
    const duplicate = isPhone && lead ? findDuplicatePhone(String(value ?? '').replace(/\D/g, ''), leads, record.id) : undefined
    const duplicateEmail = field.key === 'email' && lead ? findDuplicateEmail(String(value ?? ''), leads, record.id) : undefined
    return <CommitInput key={field.key + value} label={label} maxLength={isPhone ? validation.phoneLength : field.maxLength ?? 120} disabled={!edit} placeholder="–" inputMode={isPhone ? 'numeric' : undefined} normalize={isPhone ? next => digitsOnly(next, validation.phoneLength) : undefined} error={fieldErrors[field.key]} warning={duplicate ? `Another lead (${duplicate.name}) has this number` : duplicateEmail ? `Another lead (${duplicateEmail.name}) has this email` : undefined} value={isBlank(value) ? '' : String(value)} onCommit={next => {
      const clean = next.trim()
      if (!clean && field.required) return
      const problem = (lead && (field.key === 'phone' || field.key === 'email') ? lastContactProblem(record, field.key, clean) : '') || (isPhone ? phoneProblem(clean, validation.phoneLength) : field.validate?.(clean))
      setFieldErrors(current => ({ ...current, [field.key]: problem ?? '' }))
      if (problem) return
      patch({ [field.key]: clean })
    }} />
  }
  return (
    <>
      <div className="lead-head">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} /><span className="back-l">Back to {config.plural.toLowerCase()}</span></button>
        <span className="av lg">{initials(title.replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span>
        <div className="lead-id"><div className="dr-t">{title}</div><small>{config.subtitle(record)}</small>{isPlaceholder(record) && <small className="muted">Placeholder — verify</small>}</div>
        {!edit && <RecordStatusChip config={config} value={record[config.statusKey]} />}
        {deal && canAssign && edit
          ? <label className="inline-sel"><span>Assigned to</span><select value={assigneeValue(record, staff)} onChange={event => patch(assigneePatch(staff, event.target.value))}><AssigneeOptions record={record} staff={staff} /></select></label>
          : <span className="muted">Assigned to <b>{String(record.exec)}</b></span>}
        {archived && <span className="chip">Archived</span>}
        {deal && <span className="muted">Value <b>{inr(Number(record.value) || 0)}</b></span>}
        <div className="spacer" />
        {phoneView && lead && <PhoneLink record={record} ctl={ctl} startCall={startCall} />}
        {phoneView && edit && <label className="inline-sel lead-status"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} onChange={changeStatus} /></label>}
        <div className="lead-actions">
          {edit && !phoneView && <label className="inline-sel"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} onChange={changeStatus} /></label>}
          {lead && <button className={phoneView ? 'btn log-call' : 'btn pri log-call'} disabled={!edit} onClick={() => { loggedRef.current = false; setOutcome(outcomes[0]?.label ?? ''); setNextDay(''); setCallNote(''); setLogging(true) }}>Log call</button>}
          {archived && onRestore && <button className="btn" onClick={() => void onRestore()}>Restore</button>}
          {!phoneView && canSchedule && <button className="btn" onClick={() => setScheduling('site_visit')}>Schedule visit</button>}
          <div className="more-wrap">
            <button className="btn" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(open => !open)}><MoreHorizontal size={14} />More</button>
            {more && <div className="more-bd" onClick={() => setMore(false)} />}
            {more && <div className="menu" role="menu">
              {phoneView && canSchedule && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); setScheduling('site_visit') }}>Schedule visit</button>}
              {canSchedule && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); setScheduling('task') }}>Add task</button>}
              {lead && edit && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); ctl.setCompose('whatsapp') }}>Send template</button>}
              {convert && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); setUnitId(convert.units[0]?.id ?? ''); setConverting(true) }}>Convert to deal</button>}
              {lead && edit && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); setDetailsOpen(true); detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }}>Edit</button>}
              {edit && String(record.email ?? '').trim() && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); ctl.setCompose('email') }}>Email</button>}
              {onArchive && <button type="button" role="menuitem" className="menu-i" onClick={() => { setMore(false); setDeleting(true) }}>Archive lead</button>}
            </div>}
          </div>
          <CommButtons record={record} ctl={ctl} onCall={startCall} />
        </div>
      </div>
      <div className="lead-grid">
        <div className="lead-col">
          <details ref={detailsRef} className="panel det" open={detailsOpen} onToggle={event => setDetailsOpen(event.currentTarget.open)}>
            <summary><h3>Details</h3></summary>
            {config.details.map(renderField)}
            <CustomFieldInputs entity={config.module} recordId={record.id} values={customValuesOf(record)} errors={customErrors} readOnly={!edit} onChange={patchCustom} />
            {lead && Array.isArray(record.registrations) && record.registrations.length > 0 && <div className="fr"><label>Registrations</label><div>{(record.registrations as { at: string; source: string; campaign: string }[]).map((item, index) => <div key={index}>{fmtDate(item.at)} · {item.source || 'Enquiry'}{item.campaign ? ` · ${item.campaign}` : ''}</div>)}</div></div>}
            <div className="fr"><label>Created</label><div>{record.created ? fmtDate(record.created) : '—'}</div></div>
          </details>
          {deal && <DiscountPanel deal={record} canRequest={edit && !archived} />}
          {deal && <NegotiationPanel dealId={String(record.id)} canAdd={edit && !archived} />}
          {(lead || (config.module as string) === 'visits') && <GreCheckinPanel field={lead ? 'leadId' : 'visitId'} id={String(record.id)} ownOnlyEmail={seesAllRecords(role, lead ? 'leads' : 'visits') ? undefined : user?.email} />}
        </div>
        <div className="lead-col">
          <RecordingPrompt record={record} ctl={ctl} />
          <div className="panel"><h3>Timeline</h3><RecordComposer record={record} ctl={ctl} /><RecordTimeline record={record} ctl={ctl} /></div>
          {lead && <WhatsAppThread lead={record} canSend={edit && !archived} />}
        </div>
      </div>
      {ctl.compose && <ComposeModal key={ctl.compose} record={record} ctl={ctl} />}
      {scheduling && <ScheduleModal initialKind={scheduling} lead={{ id: String(record.id), name: String(record.name), project: String(record.project ?? ''), exec: String(record.exec ?? '') }} staffNames={staffNames} lockExec={role.ownOnly ? user.name : undefined} onClose={() => setScheduling(null)} onSave={input => { setScheduling(null); schedule(input) }} />}
      {converting && convert && <div className="ov" onMouseDown={() => setConverting(false)}>
        <div className="modal" role="dialog" aria-label="Convert to deal" onMouseDown={event => event.stopPropagation()}>
          <div className="mo-h">Convert to deal<button className="ico" onClick={() => setConverting(false)}><X size={16} /></button></div>
          <div className="mo-b one">
            {convert.units.length ? <label className="in"><span>Villa</span><select value={unitId} onChange={event => setUnitId(event.target.value)}>{convert.units.map(item => <option key={item.id} value={item.id}>Villa {item.unitNo} · {item.project} · {inr(item.price)}</option>)}</select></label> : <p className="muted">No villas are available to book.</p>}
            {convertSave.error && <em className="err">{convertSave.error}</em>}
          </div>
          <div className="mo-f"><button className="btn" disabled={convertSave.busy} onClick={() => setConverting(false)}>Cancel</button><button className="btn pri" disabled={!unitId || convertSave.busy} onClick={() => { void convertSave.submit(() => convert.onBook(unitId)).then(ok => { if (ok) setConverting(false) }) }}>{convertSave.busy ? 'Saving…' : convertSave.error ? 'Retry' : 'Convert'}</button></div>
        </div>
      </div>}
      {logging && <Dialog title="Log call" onClose={() => setLogging(false)} busy={callSave.busy}
        footer={requestClose => <><button className="btn" disabled={callSave.busy} onClick={requestClose}>Cancel</button><button className="btn pri" disabled={callSave.busy || !outcome} onClick={() => { const entry = quickCallEntry(outcome, callNote); void callSave.submit(async () => { if (!loggedRef.current) { if (!(await ctl.log('call', entry.body, entry.meta))) throw new Error('log failed'); loggedRef.current = true } if (nextDay) await patch({ followUpDate: nextDay }) }).then(ok => { if (ok) { loggedRef.current = false; setLogging(false) } }) }}>{callSave.busy ? 'Saving…' : callSave.error ? 'Retry' : 'Save call'}</button></>}>
        <div className="in"><span>Outcome</span><div className="seg out-seg" role="group" aria-label="Outcome">{outcomes.map(item => <button type="button" key={item.id} aria-pressed={outcome === item.label} className={outcome === item.label ? 'on' : ''} onClick={() => setOutcome(item.label)}>{item.label}</button>)}</div></div>
        <label className="in"><span>Note (optional)</span><textarea rows={3} maxLength={1000} value={callNote} onChange={event => setCallNote(event.target.value)} /></label>
        <div className="in"><span>Next follow-up (optional)</span><div className="seg out-seg" role="group" aria-label="Next follow-up">{shortcuts.map(item => { const day = followUpDay(item.days); return <button type="button" key={item.id} aria-pressed={nextDay === day} className={nextDay === day ? 'on' : ''} onClick={() => setNextDay(nextDay === day ? '' : day)}>{item.label}</button> })}</div>
          <input type="date" aria-label="Follow-up date" min={dateWindow().min} max={dateWindow().max} value={nextDay} onChange={event => setNextDay(event.target.value)} /></div>
        {callSave.error && <em className="err">{callSave.error}</em>}
      </Dialog>}
      {deleting && onArchive && <div className="ov" onMouseDown={() => setDeleting(false)}>
        <div className="modal" role="dialog" aria-label="Archive lead" onMouseDown={event => event.stopPropagation()}>
          <div className="mo-h">Archive lead<button className="ico" onClick={() => setDeleting(false)}><X size={16} /></button></div>
          <div className="mo-b one"><p>Archive this lead? It will be hidden from lists but kept in the database; admin can restore it any time.</p>{deleteSave.error && <em className="err">{deleteSave.error}</em>}</div>
          <div className="mo-f"><button className="btn" disabled={deleteSave.busy} onClick={() => setDeleting(false)}>Cancel</button><button className="btn pri" disabled={deleteSave.busy} onClick={() => { void deleteSave.submit(onArchive).then(ok => { if (ok) setDeleting(false) }) }}>{deleteSave.busy ? 'Saving…' : deleteSave.error ? 'Retry' : 'Archive'}</button></div>
        </div>
      </div>}
    </>
  )
}
