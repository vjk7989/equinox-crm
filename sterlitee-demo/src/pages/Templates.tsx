import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, ExternalLink, FileText, MapPin, Pencil, Phone, Reply, Plus, RefreshCw, Trash2, X, Zap } from 'lucide-react'
import * as D from '../data'
import { fmtDT } from '../data/util'
import { EmptyState } from '../ui/EmptyState'
import { Chip, TopBar } from '../ui'
import { listAutomaticSends, type LeadActivity } from '../auth/leadActivities'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { activeItems, labelOf } from '../../functions/src/crm/listsLib'
import { statusName, type DealStageRules, type LeadStatus } from '../crm/leadStatuses'
import { recordHash } from '../crm/recordConfig'
import { unknownPlaceholders, MAX_FOOTER, MAX_HEADER_TEXT, MAX_LINK_BUTTONS, MAX_QUICK_REPLIES, type TemplateButton, type TemplateHeader, API_CATEGORIES, approvedBodyEdited, metaApproval, NEEDS_RESUBMIT, triggerBlocked, WILL_NOT_SEND, type MetaApproval, API_LANGUAGE_LABELS, apiBody, apiVariables, BLANK_API, CHANNEL_LABELS, formatIndianPhone, isValidIndianPhone, MAX_API_NAME, MAX_PAYMENT_DAYS, MAX_REMINDER_HOURS, MAX_TEMPLATE_BODY, MAX_TEMPLATE_NAME, MAX_TEMPLATE_SUBJECT, MAX_TRIGGERS_PER_TEMPLATE, MIN_PAYMENT_DAYS, MIN_REMINDER_HOURS, newTemplateId, normalizeIndianPhone, PLACEHOLDERS, PROVIDER_LABELS, removeTemplate, renderTemplate, SAMPLE_CONTEXT, triggerProblem, updateWhatsAppConfig, upsertTemplate, validateTemplate, type ApiCategory, type ApiLanguage, type Template, type TemplateApi, type TemplateChannel, type TemplateInput, type TemplatesDoc, type TemplateTrigger, type WhatsAppProvider } from '../crm/templates'
import { assignTemplateTriggers, clearTemplateTriggers, type LeadSettingsDoc } from '../crm/leadStatuses'
import { canOpenMarketing } from '../auth/roles'
import { ConfirmDialog, Dialog } from '../ui/Dialog'
import { Tabs } from '../ui/Tabs'
import { Button, IconButton } from '../ui/Button'
import { SkeletonRows } from '../ui/Skeleton'
import { TemplateKitDialog } from './TemplateKitDialog'
import { WhatsAppExtras } from './WhatsAppExtras'
import { deleteAtMeta, friendlyWaError, submitTemplate, syncTemplates, useWaTemplates, waTemplateKey } from '../crm/waTemplatesClient'
import { TRIGGER_LOG_LIMIT, templateTriggerLabels } from '../crm/whatsappTriggers'

type TemplatesProps = { onChange: (mutation: (doc: TemplatesDoc) => TemplatesDoc) => void; onSettingsChange: (mutation: (doc: LeadSettingsDoc) => LeadSettingsDoc) => void }
type Editing = { id: string; isNew: boolean; input: TemplateInput }
type Draft = { id: string; kind: 'status'; statusId: string } | { id: string; kind: 'stage'; stage: string } | TemplateTrigger
type DraftKind = Draft['kind']

const KIND_OPTIONS: { kind: DraftKind; label: string }[] = [
  { kind: 'status', label: 'Lead status becomes…' },
  { kind: 'stage', label: 'Deal stage becomes…' },
  { kind: 'new_lead', label: 'New lead created' },
  { kind: 'site_visit', label: 'Site visit scheduled' },
  { kind: 'payment_due', label: 'Payment due reminder' },
  { kind: 'cp_registration', label: 'Channel partner lead registered' },
  { kind: 'missed_call', label: 'Missed inbound call' },
]
const CHOOSE_EVENT = 'Choose when to send…'
const NO_EVENT = 'Choose when this trigger sends'
const DEFAULT_REMINDER_HOURS = 24
const DEFAULT_PAYMENT_DAYS = 3
const newTriggerId = () => 'trg-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return <input className="mini num-in" type="number" aria-label={label} min={min} max={max} step={1} value={Number.isNaN(value) ? '' : value} onChange={event => onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))} />
}

type TriggerEditorProps = {
  drafts: Draft[]
  readOnly: boolean
  channel: TemplateChannel
  owners: { statuses: Map<string, string>; stages: Map<string, string> }
  onChange: (drafts: Draft[]) => void
}

function TriggerEditor({ drafts, readOnly, channel, owners, onChange }: TriggerEditorProps) {
  const { groups, statuses, notify } = useCrm()
  const { lists } = useCrmSettings()
  const stageIds = activeItems(lists.dealStages).map(stage => stage.id)
  // Status and stage mappings belong to WhatsApp sending; email gets the event triggers only.
  const kindOptions = channel === 'email' ? KIND_OPTIONS.filter(option => option.kind !== 'status' && option.kind !== 'stage') : KIND_OPTIONS
  const [kind, setKind] = useState<DraftKind>(kindOptions[0].kind)
  const chosenStatuses = drafts.flatMap(draft => (draft.kind === 'status' ? [draft.statusId] : []))
  const chosenStages = drafts.flatMap(draft => (draft.kind === 'stage' ? [draft.stage] : []))
  const replace = (id: string, next: Draft) => onChange(drafts.map(draft => (draft.id === id ? next : draft)))
  const add = () => {
    if (drafts.length >= MAX_TRIGGERS_PER_TEMPLATE) return notify(`A template can have at most ${MAX_TRIGGERS_PER_TEMPLATE} triggers`)
    const id = newTriggerId()
    if (kind === 'status') return onChange([...drafts, { id, kind, statusId: '' }])
    if (kind === 'stage') return onChange([...drafts, { id, kind, stage: '' }])
    if (kind === 'new_lead') return onChange([...drafts, { id, kind, source: '' }])
    if (kind === 'site_visit') return onChange([...drafts, { id, kind, onScheduled: true, reminderHours: null }])
    if (kind === 'payment_due') return onChange([...drafts, { id, kind, daysBefore: DEFAULT_PAYMENT_DAYS, onOverdue: true }])
    if (kind === 'missed_call') {
      if (drafts.some(draft => draft.kind === 'missed_call')) return notify('This template already has the missed call trigger')
      return onChange([...drafts, { id, kind: 'missed_call' }])
    }
    if (drafts.some(draft => draft.kind === 'cp_registration')) return notify('This template already has the channel partner trigger')
    onChange([...drafts, { id, kind: 'cp_registration' }])
  }
  const remove = (id: string) => onChange(drafts.filter(draft => draft.id !== id))
  return (
    <div className="trg-list">
      {!drafts.length && <p className="muted trg-empty">No triggers yet. This template is only sent manually.</p>}
      {drafts.map((draft, position) => {
        const title = `trigger ${position + 1}`
        const problem = draft.kind === 'status' ? (draft.statusId ? '' : NO_EVENT) : draft.kind === 'stage' ? (draft.stage ? '' : NO_EVENT) : triggerProblem(draft)
        return (
          <div className="trg-row" key={draft.id}>
            <div className="trg-main">
              {draft.kind === 'status' && <label className="trg-field"><span>Lead status becomes</span>
                <select aria-label={`Lead status for ${title}`} disabled={readOnly} value={draft.statusId} onChange={event => replace(draft.id, { ...draft, statusId: event.target.value })}>
                  <option value="">{CHOOSE_EVENT}</option>
                  {groups.map(group => <optgroup key={group.name} label={group.name}>{group.statuses.map(status => {
                    const owner = owners.statuses.get(status.id)
                    return <option key={status.id} value={status.id} disabled={status.id !== draft.statusId && (Boolean(owner) || chosenStatuses.includes(status.id))}>{statusName(status, statuses)}{owner ? ` (sends ${owner})` : ''}</option>
                  })}</optgroup>)}
                </select></label>}
              {draft.kind === 'stage' && <label className="trg-field"><span>Deal stage becomes</span>
                <select aria-label={`Deal stage for ${title}`} disabled={readOnly} value={draft.stage} onChange={event => replace(draft.id, { ...draft, stage: event.target.value })}>
                  <option value="">{CHOOSE_EVENT}</option>
                  {stageIds.map(stage => {
                    const owner = owners.stages.get(stage)
                    return <option key={stage} value={stage} disabled={stage !== draft.stage && (Boolean(owner) || chosenStages.includes(stage))}>{labelOf(lists.dealStages, stage)}{owner ? ` (sends ${owner})` : ''}</option>
                  })}
                </select></label>}
              {draft.kind === 'new_lead' && <label className="trg-field"><span>New lead created, source</span>
                <select aria-label={`Lead source for ${title}`} disabled={readOnly} value={draft.source} onChange={event => replace(draft.id, { ...draft, source: event.target.value })}>
                  <option value="">Any source</option>{activeItems(lists.sources).map(source => <option key={source.id} value={source.id}>{source.label}</option>)}
                </select></label>}
              {draft.kind === 'site_visit' && <div className="trg-field"><span>Site visit</span>
                <div className="trg-opts">
                  <label className="chk-inline"><input type="checkbox" disabled={readOnly} checked={draft.onScheduled} onChange={event => replace(draft.id, { ...draft, onScheduled: event.target.checked })} />Send on scheduling</label>
                  <label className="chk-inline"><input type="checkbox" disabled={readOnly} checked={draft.reminderHours !== null} onChange={event => replace(draft.id, { ...draft, reminderHours: event.target.checked ? DEFAULT_REMINDER_HOURS : null })} />Send a reminder</label>
                  {draft.reminderHours !== null && <span className="trg-num"><NumberField label={`Reminder hours before visit for ${title}`} value={draft.reminderHours} min={MIN_REMINDER_HOURS} max={MAX_REMINDER_HOURS} onChange={value => replace(draft.id, { ...draft, reminderHours: value })} />hours before</span>}
                </div></div>}
              {draft.kind === 'payment_due' && <div className="trg-field"><span>Payment</span>
                <div className="trg-opts">
                  <label className="chk-inline"><input type="checkbox" disabled={readOnly} checked={draft.daysBefore !== null} onChange={event => replace(draft.id, { ...draft, daysBefore: event.target.checked ? DEFAULT_PAYMENT_DAYS : null })} />Remind before due date</label>
                  {draft.daysBefore !== null && <span className="trg-num"><NumberField label={`Days before due date for ${title}`} value={draft.daysBefore} min={MIN_PAYMENT_DAYS} max={MAX_PAYMENT_DAYS} onChange={value => replace(draft.id, { ...draft, daysBefore: value })} />days before</span>}
                  <label className="chk-inline"><input type="checkbox" disabled={readOnly} checked={draft.onOverdue} onChange={event => replace(draft.id, { ...draft, onOverdue: event.target.checked })} />Send when overdue</label>
                </div></div>}
              {draft.kind === 'cp_registration' && <div className="trg-field"><span>Channel partner lead registered</span><small className="muted">Event name cp_registration. Fires when the partner registration flow calls it.</small></div>}
              {draft.kind === 'missed_call' && <div className="trg-field"><span>Missed inbound call</span><small className="muted">Sends when a call to the Sterlitee number is missed.</small></div>}
              {!readOnly && <IconButton label={`Remove ${title}`} icon={<Trash2 size={14} />} onClick={() => remove(draft.id)} />}
            </div>
            {problem && <em className="err">{problem}</em>}
          </div>
        )
      })}
      {!readOnly && <div className="add-row">
        <select aria-label="Trigger type" value={kind} onChange={event => setKind(event.target.value as DraftKind)}>{kindOptions.map(option => <option key={option.kind} value={option.kind}>{option.label}</option>)}</select>
        <Button icon={<Plus size={14} />} onClick={add}>Add trigger</Button>
      </div>}
    </div>
  )
}

type ModalSave = (input: TemplateInput, statusIds: string[], stages: string[]) => void
type Tab = 'message' | 'api'

function TemplateModal({ editing, readOnly, approval, onClose, onSave }: { editing: Editing; readOnly: boolean; approval: MetaApproval; onClose: () => void; onSave: ModalSave }) {
  const { templates, statuses, dealStageRules } = useCrm()
  const { waBot } = useCrmSettings()
  const botSteps = useMemo(() => Object.values(waBot.nodes).filter(node => node.kind !== 'optin').map(node => ({ id: node.id, title: node.title })), [waBot])
  const [input, setInput] = useState(editing.input)
  const [tab, setTab] = useState<Tab>('message')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [drafts, setDrafts] = useState<Draft[]>(() => [
    ...statuses.filter(status => status.autoTemplateId === editing.id).map((status): Draft => ({ id: 'st-' + status.id, kind: 'status', statusId: status.id })),
    ...Object.entries(dealStageRules).filter(([, rule]) => rule.autoTemplateId === editing.id).map(([stage]): Draft => ({ id: 'stg-' + stage, kind: 'stage', stage })),
    ...editing.input.triggers,
  ].filter(draft => editing.input.channel === 'whatsapp' || (draft.kind !== 'status' && draft.kind !== 'stage')))
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const isWhatsApp = input.channel === 'whatsapp'
  const unknownFields = unknownPlaceholders(input.body, isWhatsApp ? '' : input.subject)
  const owners = useMemo(() => {
    const nameOf = (templateId: string) => templates.find(template => template.id === templateId)?.name ?? 'another template'
    const statusOwners = new Map<string, string>()
    for (const status of statuses) if (status.autoTemplateId && status.autoTemplateId !== editing.id) statusOwners.set(status.id, nameOf(status.autoTemplateId))
    const stageOwners = new Map<string, string>()
    for (const [stage, rule] of Object.entries(dealStageRules)) if (rule.autoTemplateId && rule.autoTemplateId !== editing.id) stageOwners.set(stage, nameOf(rule.autoTemplateId))
    return { statuses: statusOwners, stages: stageOwners }
  }, [templates, statuses, dealStageRules, editing.id])
  const variables = apiVariables(input.body)
  const setApi = (changes: Partial<TemplateApi>) => setInput({ ...input, api: { ...input.api, ...changes } })
  const insert = (placeholder: string) => {
    const token = `{{${placeholder}}}`
    const element = bodyRef.current
    const start = element?.selectionStart ?? input.body.length
    const end = element?.selectionEnd ?? input.body.length
    const body = input.body.slice(0, start) + token + input.body.slice(end)
    setInput({ ...input, body })
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(start + token.length, start + token.length)
    })
  }
  const submit = () => {
    const ownTriggers = drafts.filter((draft): draft is TemplateTrigger => draft.kind !== 'status' && draft.kind !== 'stage')
    const next: TemplateInput = { ...input, triggers: ownTriggers }
    const found = validateTemplate(next, templates, editing.isNew ? undefined : editing.id)
    if (drafts.some(draft => (draft.kind === 'status' && !draft.statusId) || (draft.kind === 'stage' && !draft.stage))) found.triggers = found.triggers ?? NO_EVENT
    setErrors(found)
    if (Object.keys(found).length) return setTab(found.apiName || found.triggers ? 'api' : 'message')
    onSave(next, drafts.flatMap(draft => (draft.kind === 'status' ? [draft.statusId] : [])), drafts.flatMap(draft => (draft.kind === 'stage' ? [draft.stage] : [])))
  }
  const apiProblem = Boolean(errors.apiName || errors.triggers)
  return (
    <Dialog title={readOnly ? 'Template' : editing.isNew ? 'New template' : 'Edit template'} size="xl" bodyClass="tpl-edit" dirty={false} onClose={onClose} footer={<><Button onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</Button>{!readOnly && <Button variant="primary" onClick={submit}>{editing.isNew ? 'Create template' : 'Save template'}</Button>}</>}>
      <Tabs label="Template sections" active={tab} onChange={setTab} tabs={[{ id: 'message', label: 'Message' }, { id: 'api', label: isWhatsApp ? 'API & triggers' : 'Triggers', count: drafts.length || undefined, alert: apiProblem }]} />
          {tab === 'message' ? <>
            <div className="tpl-form">
              <label className="in"><span>Channel</span><select value={input.channel} disabled={readOnly || !editing.isNew} onChange={event => setInput({ ...input, channel: event.target.value as TemplateChannel })}><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select></label>
              <label className="in"><span>Name</span><input value={input.name} maxLength={MAX_TEMPLATE_NAME} disabled={readOnly} onChange={event => setInput({ ...input, name: event.target.value })} autoFocus />{errors.name && <em className="err">{errors.name}</em>}</label>
              {input.channel === 'email' && <label className="in"><span>Subject</span><input value={input.subject} maxLength={MAX_TEMPLATE_SUBJECT} disabled={readOnly} onChange={event => setInput({ ...input, subject: event.target.value })} />{errors.subject && <em className="err">{errors.subject}</em>}</label>}
              <label className="in"><span>Body ({input.body.length}/{MAX_TEMPLATE_BODY})</span><textarea ref={bodyRef} rows={10} value={input.body} disabled={readOnly} onChange={event => setInput({ ...input, body: event.target.value })} />{errors.body && <em className="err">{errors.body}</em>}{isWhatsApp && approvedBodyEdited(approval, editing.input.body, input.body) && <p className="note-inline" role="alert">{NEEDS_RESUBMIT}</p>}</label>
              {!readOnly && <div className="in"><span>Insert placeholder</span><div className="ph-btns">{PLACEHOLDERS.map(name => <Button key={name} onClick={() => insert(name)}>{`{{${name}}}`}</Button>)}</div></div>}
              {isWhatsApp && <WhatsAppExtras input={input} errors={errors} readOnly={readOnly} botSteps={botSteps} onChange={changes => setInput({ ...input, ...changes })} />}
              {unknownFields.length > 0 && <p className="note-inline" role="alert">Unknown merge field{unknownFields.length > 1 ? 's' : ''}: {unknownFields.map(name => `{{${name}}}`).join(', ')}. {unknownFields.length > 1 ? 'They' : 'It'} will be sent as written.</p>}
            </div>
            <div className="tpl-preview">
              <span className="muted">Preview with a sample lead</span>
              <div className={'preview ' + input.channel}>
                {input.channel === 'email' && <b>{renderTemplate(input.subject, SAMPLE_CONTEXT) || 'No subject'}</b>}
                {isWhatsApp && input.header?.type === 'text' && <b>{renderTemplate(input.header.text ?? '', SAMPLE_CONTEXT)}</b>}
                {isWhatsApp && input.header && input.header.type !== 'text' && <div className="tpl-hdr">{input.header.type === 'location' ? <MapPin size={16} /> : <FileText size={16} />}<span>{input.header.type === 'location' ? 'Experience centre location' : input.header.type.charAt(0).toUpperCase() + input.header.type.slice(1)}</span></div>}
                <p>{renderTemplate(input.body, SAMPLE_CONTEXT) || 'Nothing to preview yet.'}</p>
                {isWhatsApp && input.footer && <small className="muted">{input.footer}</small>}
                {isWhatsApp && (input.buttons ?? []).length > 0 && <div className="tpl-btns">{(input.buttons ?? []).map((button, index) => <span key={index} className="tpl-btn">{button.type === 'quick_reply' ? <Reply size={14} /> : button.type === 'url' ? <ExternalLink size={14} /> : <Phone size={14} />}{button.label || 'Button'}</span>)}</div>}
              </div>
            </div>
          </> : <>
            <div className="tpl-form">
              {isWhatsApp && <div className="wa-section">
                <h4>WhatsApp API</h4>
                <label className="chk-inline"><input type="checkbox" disabled={readOnly} checked={input.api.enabled} onChange={event => setApi({ enabled: event.target.checked })} />Enabled for API</label>
                <label className="in"><span>Provider template name</span><input className="mono" value={input.api.name} maxLength={MAX_API_NAME} placeholder="sterlitee_project_info" disabled={readOnly} onChange={event => setApi({ name: event.target.value.toLowerCase().replace(/\s+/g, '_') })} />{errors.apiName ? <em className="err">{errors.apiName}</em> : <small className="muted">The name registered at Meta. Lowercase letters, numbers and underscores, starting with a letter, up to {MAX_API_NAME} characters. Required to enable API sending.</small>}</label>
                <div className="two-col">
                  <label className="in"><span>Language</span><select disabled={readOnly} value={input.api.language} onChange={event => setApi({ language: event.target.value as ApiLanguage })}>{Object.entries(API_LANGUAGE_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
                  <label className="in"><span>Category</span><select disabled={readOnly} value={input.api.category} onChange={event => setApi({ category: event.target.value as ApiCategory })}>{API_CATEGORIES.map(category => <option key={category}>{category}</option>)}</select></label>
                </div>
                {!input.api.enabled && drafts.length > 0 && <p className="note-inline">Triggers will not send until API is enabled.</p>}
                {triggerBlocked(drafts.length, approval) && <p className="note-inline">{WILL_NOT_SEND}.</p>}
              </div>}
              <div className="wa-section">
                <h4>Triggers</h4>
                <TriggerEditor drafts={drafts} readOnly={readOnly} channel={input.channel} owners={owners} onChange={setDrafts} />
                {errors.triggers && <em className="err">{errors.triggers}</em>}
              </div>
            </div>
            {isWhatsApp ? <div className="tpl-preview">
              <span className="muted">API variables, in body order</span>
              {variables.length ? <div className="scroll"><table className="tbl small var-map"><thead><tr><th>API variable</th><th>CRM placeholder</th><th>Sample</th></tr></thead><tbody>{variables.map(variable => <tr key={variable.index}><td className="mono">{`{{${variable.index}}}`}</td><td className="mono">{`{{${variable.placeholder}}}`}</td><td>{renderTemplate(`{{${variable.placeholder}}}`, SAMPLE_CONTEXT) || '—'}</td></tr>)}</tbody></table></div> : <p className="muted">This body has no placeholders, so the provider template takes no variables.</p>}
              <span className="muted">Body as registered with the provider</span>
              <div className="preview whatsapp mono"><p>{apiBody(input.body)}</p></div>
            </div> : <div className="tpl-preview"><span className="muted">Email triggers send from the CRM sender address.</span></div>}
          </>}
    </Dialog>
  )
}

function ApiSettings({ canEdit, onChange }: { canEdit: boolean; onChange: TemplatesProps['onChange'] }) {
  const { whatsappConfig } = useCrm()
  const [phone, setPhone] = useState(formatIndianPhone(whatsappConfig.senderPhone))
  const [error, setError] = useState('')
  const commitPhone = () => {
    const digits = normalizeIndianPhone(phone)
    if (digits && !isValidIndianPhone(digits)) return setError('Enter a 10-digit Indian mobile number starting with 6 to 9')
    setError('')
    setPhone(formatIndianPhone(digits))
    if (digits !== whatsappConfig.senderPhone) onChange(doc => updateWhatsAppConfig(doc, { senderPhone: digits }))
  }
  return (
    <div className="panel wa-api">
      <div className="ph"><h3>WhatsApp Business API</h3><Chip v="Demo mode" color="yellow" /></div>
      <div className="wa-api-grid">
        <label className="in"><span>Provider</span><select disabled={!canEdit} value={whatsappConfig.provider} onChange={event => onChange(doc => updateWhatsAppConfig(doc, { provider: event.target.value as WhatsAppProvider }))}>{Object.entries(PROVIDER_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="in"><span>Sender phone number</span><input inputMode="tel" disabled={!canEdit} placeholder="+91 98765 43210" value={phone} onChange={event => setPhone(event.target.value)} onBlur={commitPhone} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />{error && <em className="err">{error}</em>}</label>
        <div className="in"><span>Connection status</span><p className="wa-status"><Chip v="Cloud API" color="green" /><small className="muted">Messages are sent from the server and logged on the lead timeline. API credentials are never stored in this app.</small></p></div>
      </div>
    </div>
  )
}

const TRIGGER_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'All triggers' },
  { value: 'lead_status', label: 'Lead status' },
  { value: 'deal_stage', label: 'Deal stage' },
  { value: 'new_lead', label: 'New lead' },
  { value: 'site_visit', label: 'Site visit' },
  { value: 'payment', label: 'Payment' },
  { value: 'cp_registration', label: 'Channel partner' },
]

const matchesFilter = (kind: unknown, filter: string) => !filter || (typeof kind === 'string' && (filter === 'payment' ? kind.startsWith('payment') : filter === 'site_visit' ? kind.startsWith('site_visit') : kind === filter))

function recipientLink(entry: LeadActivity, name: string) {
  const module = entry.lead_id.startsWith('L-') ? 'leads' : entry.lead_id.startsWith('D-') ? 'deals' : null
  return module ? <a href={recordHash(module, entry.lead_id)}>{name || entry.lead_id}</a> : <span>{name || entry.lead_id}</span>
}

function AutomationLog() {
  const [entries, setEntries] = useState<LeadActivity[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [message, setMessage] = useState('')
  const [filter, setFilter] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let alive = true
    void listAutomaticSends(TRIGGER_LOG_LIMIT).then(result => {
      if (!alive) return
      if (result.ok) { setEntries(result.data); setState('ready') } else { setMessage(result.error); setState('error') }
    })
    return () => { alive = false }
  }, [reload])
  const shown = entries.filter(entry => matchesFilter(entry.meta?.triggerKind, filter))
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  return (
    <div className="pad">
      <div className="log-bar">
        <label className="sel"><select aria-label="Trigger filter" value={filter} onChange={event => setFilter(event.target.value)}>{TRIGGER_FILTERS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <Button icon={<RefreshCw size={14} />} onClick={() => { setState('loading'); setReload(value => value + 1) }}>Refresh</Button>
        <small className="muted">Automatic WhatsApp sends, newest first. This log is read from lead timelines.</small>
      </div>
      {state === 'error' && <div className="note">Couldn't load the automation log: {message}</div>}
      {state === 'loading' && <SkeletonRows rows={4} label="Loading automation log" />}
      {state === 'ready' && !shown.length && <EmptyState message="No automatic sends yet." />}
      {state === 'ready' && shown.length > 0 && <div className="tbl-wrap">
        <table className="tbl small">
          <thead><tr><th>Sent</th><th>Recipient</th><th className="tpl-w200">Template</th><th className="tpl-w200">Trigger</th><th>Status</th></tr></thead>
          <tbody>{shown.map(entry => (
            <tr key={entry.id}>
              <td>{fmtDT(entry.at)}</td>
              <td>{recipientLink(entry, text(entry.meta?.recipient))}</td>
              <td>{text(entry.meta?.template)}<small className="muted block mono">{[text(entry.meta?.apiTemplate), text(entry.meta?.language)].filter(Boolean).join(' · ')}</small></td>
              <td>{text(entry.meta?.trigger) || '—'}</td>
              <td><Chip v={text(entry.meta?.status) || 'Sent'} color={text(entry.meta?.status).startsWith('Logged') ? 'gray' : 'green'} /></td>
            </tr>))}</tbody>
        </table>
      </div>}
    </div>
  )
}

function TriggerSummary({ template, statuses, rules, approval }: { template: Template; statuses: LeadStatus[]; rules: DealStageRules; approval: MetaApproval }) {
  if (template.channel !== 'whatsapp') return <span className="muted">—</span>
  const labels = templateTriggerLabels(template, statuses, rules)
  if (!labels.length) return <span className="muted">None</span>
  return <span className="trg-sum" title={labels.join('\n')}><span className="chip c-blue trg-badge"><Zap size={11} />{labels.length} {labels.length === 1 ? 'trigger' : 'triggers'}</span><small className="muted">{labels.slice(0, 2).join(' · ')}{labels.length > 2 ? ` · +${labels.length - 2} more` : ''}</small>{triggerBlocked(labels.length, approval) && <small className="err block">{WILL_NOT_SEND}</small>}</span>
}

const syncedText = (stamp: number | null) => (stamp ? new Date(stamp).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')

function MetaCell({ approval, syncedAt }: { approval: MetaApproval; syncedAt: number | null }) {
  return (
    <>
      <Chip v={approval.label} color={approval.color} />
      {approval.reason && <small className="err block">{approval.reason}</small>}
      {syncedAt && <small className="muted block">Synced {syncedText(syncedAt)}</small>}
    </>
  )
}

export function Templates({ onChange, onSettingsChange }: TemplatesProps) {
  const { templates, statuses, dealStageRules, role, user, notify } = useCrm()
  const { permissions, security } = useCrmSettings()
  // Same list the security rules check.
  const canEdit = role.id === 'admin' || security.settingsRoles.templates.includes(role.id)
  const canMeta = canOpenMarketing(role, permissions)
  const waDocs = useWaTemplates(canMeta)
  const [busy, setBusy] = useState('')
  const approvalOf = (template: Template) => {
    const meta = template.api?.name ? waDocs[waTemplateKey(template.api.name, template.api.language)] : undefined
    return { approval: metaApproval(meta), syncedAt: meta?.syncedAt ?? null }
  }
  const approvalOfInput = (editing: Editing) => metaApproval(editing.input.api.name ? waDocs[waTemplateKey(editing.input.api.name, editing.input.api.language)] : undefined)
  const run = async (key: string, work: () => Promise<string>) => {
    if (busy) return
    setBusy(key)
    try { notify(await work()) } catch (error) { notify(friendlyWaError(error)) } finally { setBusy('') }
  }
  const syncAll = () => run('sync', async () => { const { synced } = await syncTemplates(); return `Synced ${synced} ${synced === 1 ? 'template' : 'templates'} from Meta` })
  const submitToMeta = (template: Template) => run(template.id, async () => { const { status } = await submitTemplate(template.id); return `Submitted "${template.name}" to Meta: ${metaApproval({ status, reason: '' }).label}` })
  const [ask, setAsk] = useState<{ kind: 'delete' | 'meta'; template: Template } | null>(null)
  const [kitOpen, setKitOpen] = useState(false)
  const deleteFromMeta = (template: Template) => {
    const name = template.api?.name ?? ''
    if (!name) return
    void run(template.id, async () => { const { deleted, removed } = await deleteAtMeta(name); return deleted ? `Deleted ${name} at Meta (${removed} removed)` : `${name} was not found at Meta` })
  }
  const [view, setView] = useState<'templates' | 'automations'>('templates')
  const [channel, setChannel] = useState<'' | TemplateChannel>('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const list = templates.filter(template => !channel || template.channel === channel)
  const blank = (kind: TemplateChannel): Editing => ({ id: newTemplateId(), isNew: true, input: { name: '', channel: kind, subject: '', body: '', api: BLANK_API, triggers: [] } })
  const open = (template: Template): Editing => ({ id: template.id, isNew: false, input: { name: template.name, channel: template.channel, subject: template.subject ?? '', body: template.body, api: template.api ?? BLANK_API, triggers: template.triggers ?? [], header: template.header, footer: template.footer, buttons: template.buttons, samples: template.samples } })
  const duplicate = (template: Template) => {
    const names = new Set(templates.filter(item => item.channel === template.channel).map(item => item.name.toLowerCase()))
    let name = `${template.name} (copy)`.slice(0, MAX_TEMPLATE_NAME)
    for (let index = 2; names.has(name.toLowerCase()); index += 1) name = `${template.name} (copy ${index})`.slice(0, MAX_TEMPLATE_NAME)
    // A copy starts without triggers and API name: the provider name must be unique and triggers would send twice.
    const input: TemplateInput = { name, channel: template.channel, subject: template.subject ?? '', body: template.body, api: { ...(template.api ?? BLANK_API), enabled: false, name: '' }, triggers: [], header: template.header, footer: template.footer, buttons: template.buttons, samples: template.samples }
    const id = newTemplateId()
    onChange(doc => upsertTemplate(doc, id, input, user.name))
  }
  const remove = (template: Template) => {
    onChange(doc => removeTemplate(doc, template.id))
    onSettingsChange(doc => clearTemplateTriggers(doc, template.id))
  }
  const save = (input: TemplateInput, statusIds: string[], stages: string[]) => {
    const id = editing?.id ?? ''
    onChange(doc => upsertTemplate(doc, id, input, user.name))
    if (input.channel === 'whatsapp') {
      const sameStatuses = sameSet(statusIds, statuses.filter(status => status.autoTemplateId === id).map(status => status.id))
      const sameStages = sameSet(stages, Object.entries(dealStageRules).filter(([, rule]) => rule.autoTemplateId === id).map(([stage]) => stage))
      if (!sameStatuses || !sameStages) onSettingsChange(doc => assignTemplateTriggers(doc, id, statusIds, stages))
    }
    setEditing(null)
  }
  const actionsOf = (template: Template) => {
    const label = `${template.name} (${CHANNEL_LABELS[template.channel]})`
    const meta = canMeta && template.channel === 'whatsapp' && !!template.api?.name
    return <>
      <IconButton label={`${canEdit ? 'Edit' : 'View'} ${label}`} icon={<Pencil size={14} />} onClick={() => setEditing(open(template))} />
      {canEdit && <IconButton label={`Duplicate ${label}`} icon={<Copy size={14} />} onClick={() => duplicate(template)} />}
      {canEdit && <IconButton label={`Delete ${label}`} icon={<Trash2 size={14} />} onClick={() => setAsk({ kind: 'delete', template })} />}
      {meta && <Button disabled={busy !== ''} onClick={() => void submitToMeta(template)}>{busy === template.id ? 'Working…' : 'Submit for approval'}</Button>}
      {meta && approvalOf(template).approval.status !== '' && <Button disabled={busy !== ''} onClick={() => setAsk({ kind: 'meta', template })}>Delete at Meta</Button>}
    </>
  }
  const formatDate = (stamp: number) => (stamp ? new Date(stamp).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
  return (
    <>
      <TopBar title="Templates" icon={<FileText size={16} />}>
        <span className="tpl-mark" />
        <Tabs label="View" active={view} onChange={setView} tabs={[{ id: 'templates', label: 'Templates' }, { id: 'automations', label: 'Automations' }]} />
        {view === 'templates' && <>
          <span className="count">{list.length}</span>
          <label className="sel tpl-chan"><select aria-label="Channel" value={channel} onChange={event => setChannel(event.target.value as '' | TemplateChannel)}><option value="">All channels</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select></label>
          {canEdit && <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing(blank(channel || 'whatsapp'))}>New</Button>}
          {canMeta && canEdit && <Button onClick={() => setKitOpen(true)}>Import kit</Button>}
          {canMeta && <Button disabled={busy !== ''} icon={<RefreshCw size={14} />} onClick={() => void syncAll()}>{busy === 'sync' ? 'Syncing…' : 'Sync all'}</Button>}
        </>}
      </TopBar>
      {view === 'automations' ? <AutomationLog /> : <div className="tpl-page">
        <ApiSettings canEdit={canEdit} onChange={onChange} />
        <div className="tpl-wide"><div className="tbl-wrap">
          <table className="tbl small">
            <thead><tr><th className="tpl-w200">Name</th><th>Channel</th><th>API</th><th className="tpl-w150">Meta approval</th><th className="tpl-w220">Triggers</th><th className="tpl-w320 tpl-prev">Preview</th><th>Updated by</th><th>Updated</th><th>Actions</th></tr></thead>
            <tbody>{list.map(template => (
              <tr key={template.id}>
                <td>{template.name}</td>
                <td><Chip v={CHANNEL_LABELS[template.channel]} color={template.channel === 'whatsapp' ? 'green' : 'blue'} /></td>
                <td>{template.channel === 'whatsapp' ? <><Chip v={template.api?.enabled ? 'API on' : 'API off'} color={template.api?.enabled ? 'green' : 'gray'} />{template.api?.name && <small className="muted block mono">{template.api.name}</small>}</> : <span className="muted">—</span>}</td>
                <td>{template.channel === 'whatsapp' ? <MetaCell approval={approvalOf(template).approval} syncedAt={approvalOf(template).syncedAt} /> : <span className="muted">—</span>}</td>
                <td><TriggerSummary template={template} statuses={statuses} rules={dealStageRules} approval={approvalOf(template).approval} /></td>
                <td className="muted tpl-prev">{template.channel === 'email' && template.subject ? template.subject + ' · ' : ''}{template.body.replace(/\s+/g, ' ')}</td>
                <td>{template.updatedBy || '—'}</td>
                <td>{formatDate(template.updatedAt)}</td>
                <td><span className="acts">{actionsOf(template)}</span></td>
              </tr>))}</tbody>
          </table>
        </div></div>
        <div className="tpl-cards">{list.map(template => {
          const wa = template.channel === 'whatsapp'
          const triggers = wa ? templateTriggerLabels(template, statuses, dealStageRules).length : 0
          return (
            <div key={template.id} className="tpl-card" onClick={() => setEditing(open(template))}>
              <Button variant="link" className="tpl-card-name" onClick={event => { event.stopPropagation(); setEditing(open(template)) }}>{template.name}</Button>
              <div className="tpl-card-badges">
                <Chip v={CHANNEL_LABELS[template.channel]} color={wa ? 'green' : 'blue'} />
                {wa && <Chip v={template.api?.enabled ? 'API on' : 'API off'} color={template.api?.enabled ? 'green' : 'gray'} />}
                {wa && <MetaCell approval={approvalOf(template).approval} syncedAt={approvalOf(template).syncedAt} />}
                {wa && <span className="muted">{triggers} {triggers === 1 ? 'trigger' : 'triggers'}</span>}
              </div>
              <div className="acts" onClick={event => event.stopPropagation()}>{actionsOf(template)}</div>
            </div>)
        })}</div>
        {!list.length && <EmptyState message="No templates yet." />}
      </div>}
      {ask && (() => {
        const { kind, template } = ask
        const labels = kind === 'delete' ? templateTriggerLabels(template, statuses, dealStageRules) : []
        return <ConfirmDialog
          title={kind === 'delete' ? 'Delete template?' : 'Delete at Meta?'}
          body={kind === 'delete'
            ? <><p>Delete template "{template.name}"?</p>{labels.length > 0 && <><p>Its triggers will be removed too:</p><ul>{labels.map(label => <li key={label}>{label}</li>)}</ul></>}</>
            : <p>Delete "{template.api?.name}" at Meta? This removes it for every language at Meta. The template stays in the CRM, but it cannot send until it is submitted and approved again.</p>}
          confirmLabel={kind === 'delete' ? 'Delete template' : 'Delete at Meta'}
          destructive
          onConfirm={() => { setAsk(null); if (kind === 'delete') remove(template); else deleteFromMeta(template) }}
          onCancel={() => setAsk(null)} />
      })()}
      {kitOpen && canMeta && canEdit && <TemplateKitDialog templates={templates} updatedBy={user.name} statusOf={template => approvalOf(template).approval.status} onImport={onChange} submit={async template => (await submitTemplate(template.id)).status} onClose={() => setKitOpen(false)} />}
      {editing && <TemplateModal key={editing.id} editing={editing} readOnly={!canEdit} approval={approvalOfInput(editing)} onClose={() => setEditing(null)} onSave={save} />}
    </>
  )
}

const sameSet = (left: string[], right: string[]) => left.length === right.length && left.every(item => right.includes(item))
