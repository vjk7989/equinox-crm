import { maskPhone, useMaskName, usePhoneMasked } from '../crm/mask'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, where, type Query } from 'firebase/firestore'
import { db } from '../firebase'
import { activeItems } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from '../crm/crmSettings'
import type { Template } from '../crm/templates'
import { EMPTY_FILTER, friendlyBulkError, previewBulk, retryFailed, sendBulk, type BulkFilter, type BulkPreview } from '../crm/waBulkClient'
import { countBy, groupConversations, leadDisplay, istDay, statusCountsToday, type WaMessage } from '../crm/waInbox'
import { fmtStamp } from '../data/util'
import { Pill, type Tone } from '../hr/hrUi'
import { Tabs } from '../ui/Tabs'
import { EmptyState, SkeletonRows, TopBar } from '../ui'
import '../styles/pages.css'
import { ConfirmDialog } from '../ui/Dialog'

type WhatsAppProps = {
  notify: (message: string) => void
  templates: Template[] // CRM templates (the `templates` document)
  statuses: { id: string; label: string }[] // lead statuses from lead_settings
  leadNames?: Record<string, string> // lead id -> name, from App
  canBulk: boolean // canOpenMarketing(role, permissions): shows the Bulk send tab
}
type TabId = 'conversations' | 'failed' | 'usage' | 'optouts' | 'bulk'
type Row = Record<string, unknown> & { id: string }

const BASE_TABS: { id: TabId; label: string }[] = [{ id: 'conversations', label: 'Conversations' }, { id: 'failed', label: 'Failed sends' }, { id: 'usage', label: 'Usage' }, { id: 'optouts', label: 'Opt-outs' }]
const TEMPLATE_TONE: Record<string, Tone> = { APPROVED: 'good', PENDING: 'warn', REJECTED: 'bad', PAUSED: 'warn', DISABLED: 'bad' }
const plural = (count: number) => `${count} ${count === 1 ? 'message' : 'messages'}`
const text = (value: unknown) => (typeof value === 'string' ? value : '')

function useRows(source: () => Query) {
  const [state, setState] = useState<{ rows: Row[]; loading: boolean; failed: boolean }>({ rows: [], loading: true, failed: false })
  useEffect(() => onSnapshot(source(), snap => setState({ rows: snap.docs.map(item => ({ id: item.id, ...item.data() })), loading: false, failed: false }), () => setState({ rows: [], loading: false, failed: true })), []) // eslint-disable-line react-hooks/exhaustive-deps
  return state
}

function Feedback({ loading, failed, empty, text: emptyText, what, action }: { loading: boolean; failed: boolean; empty: boolean; text: string; what: string; action?: { label: string; onClick: () => void } }) {
  if (loading) return <SkeletonRows label={`Loading ${what}`} rows={4} />
  if (failed) return <div className="note">Could not load {what}. Check the connection and your access, then try again.</div>
  return empty ? <EmptyState message={emptyText} action={action} /> : null
}

// Today's recipient list is kept by the sender in wa_stats/<IST date>; its size is what the daily cap counts.
function useDocRecipients(day: string): number {
  const [count, setCount] = useState(0)
  useEffect(() => onSnapshot(doc(db, 'wa_stats', day), snap => setCount(Object.keys((snap.data()?.recipients ?? {}) as Record<string, unknown>).length), () => setCount(0)), [day])
  return count
}

const useMessages = () => useRows(() => query(collection(db, 'wa_messages'), orderBy('at', 'desc'), limit(500)))

function LeadCell({ leadId, names }: { leadId: string; names: Record<string, string> }) {
  const name = useMaskName()
  if (!leadId) return <>—</>
  const lead = leadDisplay(leadId, names)
  return <a href={`#/leads/${encodeURIComponent(leadId)}`}>{name(lead.name)}<small className="hr-muted wa-sub">{lead.id}</small></a>
}

// On phones the table is replaced by cards (see mobile-admin.css .wa-table/.wa-cards).
const Cards = ({ children }: { children: ReactNode }) => <ul className="rc-list wa-cards">{children}</ul>

function ConversationsTab({ names }: { names: Record<string, string> }) {
  const name = useMaskName()
  const { rows, loading, failed } = useMessages()
  const conversations = useMemo(() => groupConversations(rows as WaMessage[], Date.now()), [rows])
  return (
    <div className="panel"><div className="ph"><h3>Conversations</h3></div>
      <Feedback loading={loading} failed={failed} empty={!conversations.length} text="No WhatsApp messages yet. Open a lead to send the first message." what="messages" action={{ label: 'Open leads', onClick: () => { location.hash = '#/leads' } }} />
      {conversations.length > 0 && (
        <><div className="wa-table"><table className="tbl">
          <thead><tr><th>Lead</th><th>Last inbound</th><th>Window</th><th>Last message</th></tr></thead>
          <tbody>{conversations.map(item => (
            <tr key={item.leadId}>
              <td><LeadCell leadId={item.leadId} names={names} /></td>
              <td>{item.lastInboundAt ? fmtStamp(item.lastInboundAt) : '—'}</td>
              <td>{item.windowOpen ? <Pill tone="good">Reply window open</Pill> : <Pill>Closed</Pill>}</td>
              <td>{name(item.preview).slice(0, 120) || '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <Cards>{conversations.map(item => (
          <li key={item.leadId} className="rc"><div className="rc-h"><b><LeadCell leadId={item.leadId} names={names} /></b>{item.windowOpen ? <Pill tone="good">Reply window open</Pill> : <Pill>Closed</Pill>}</div>
            <div className="rc-m"><span>{item.lastInboundAt ? fmtStamp(item.lastInboundAt) : '—'}</span></div><div>{name(item.preview).slice(0, 120) || '—'}</div></li>
        ))}</Cards></>
      )}
    </div>
  )
}

function FailedTab({ notify, canRetry, names }: { notify: (message: string) => void; canRetry: boolean; names: Record<string, string> }) {
  const { rows, loading, failed } = useRows(() => query(collection(db, 'wa_outbox'), where('status', 'in', ['failed', 'held']), limit(100)))
  const [confirmId, setConfirmId] = useState('')
  const [busy, setBusy] = useState(false)
  const retry = (id: string) => {
    setBusy(true)
    retryFailed(id).then(() => notify('Re-queued: it will be sent shortly')).catch(failure => notify(friendlyBulkError(failure))).finally(() => { setBusy(false); setConfirmId('') })
  }
  // Held items (opt-out, consent, caps) are intentional, so only failed ones can be retried.
  const retryControl = (row: Row) => canRetry && row.status === 'failed' && (text(row.retriedAs)
                ? <small className="hr-muted">Retried</small>
                : confirmId === row.id
                  ? <><button className="btn pri" disabled={busy} onClick={() => retry(row.id)}>Confirm retry</button>{' '}<button className="btn" disabled={busy} onClick={() => setConfirmId('')}>Cancel</button></>
                  : <button className="btn" disabled={busy} onClick={() => setConfirmId(row.id)}>Retry</button>)
  return (
    <div className="panel"><div className="ph"><h3>Failed and held sends</h3></div>
      <Feedback loading={loading} failed={failed} empty={!rows.length} text="Nothing failed or held." what="the send queue" />
      {rows.length > 0 && (
        <><div className="wa-table"><table className="tbl">
          <thead><tr><th>Lead</th><th>Status</th><th>Reason</th><th>Detail</th><th /></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.id}>
              <td><LeadCell leadId={text(row.leadId)} names={names} /></td>
              <td><Pill tone={row.status === 'failed' ? 'bad' : 'warn'}>{text(row.status)}</Pill></td>
              <td>{text(row.reason) || '—'}</td>
              <td>{text(row.error) || '—'}</td>
              <td>{retryControl(row)}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <Cards>{rows.map(row => (
          <li key={row.id} className="rc"><div className="rc-h"><b><LeadCell leadId={text(row.leadId)} names={names} /></b><Pill tone={row.status === 'failed' ? 'bad' : 'warn'}>{text(row.status)}</Pill></div>
            <div>{text(row.reason) || '—'}</div>{text(row.error) && <small className="hr-muted">{text(row.error)}</small>}<div>{retryControl(row)}</div></li>
        ))}</Cards></>
      )}
    </div>
  )
}

function UsageTab() {
  const { whatsapp } = useCrmSettings()
  const messages = useMessages()
  const templates = useRows(() => query(collection(db, 'wa_templates'), limit(200)))
  const now = Date.now()
  const stats = useDocRecipients(istDay(now))
  const recipients = stats
  const counts = statusCountsToday(messages.rows as WaMessage[], now)
  const cap = whatsapp.limits.dailyRecipientCap
  const byStatus = countBy(templates.rows, row => text(row.status).toUpperCase())
  return (
    <div className="panel"><div className="ph"><h3>Usage today</h3></div>
      <Feedback loading={messages.loading} failed={messages.failed} empty={false} text="" what="usage" />
      <p><b>{recipients}</b> of <b>{cap}</b> daily recipients used ({Math.max(cap - recipients, 0)} left)</p>
      <p>Sent <b>{counts.sent}</b> · Delivered <b>{counts.delivered}</b> · Read <b>{counts.read}</b> · Failed <b>{counts.failed}</b></p>
      <p className="hr-muted">Message counts are from the latest 500 messages.</p>
      <h4>Templates at Meta</h4>
      <Feedback loading={templates.loading} failed={templates.failed} empty={!templates.rows.length} text="No templates submitted yet." what="template status" />
      <p>{Object.entries(byStatus).map(([status, count]) => <span key={status}><Pill tone={TEMPLATE_TONE[status] ?? 'mute'}>{status} {count}</Pill>{' '}</span>)}</p>
    </div>
  )
}

function OptOutsTab({ names }: { names: Record<string, string> }) {
  const masked = usePhoneMasked()
  const phoneOf = (row: Row) => { const phone = text(row.phoneKey) || row.id; return masked ? maskPhone(phone) : phone }
  const { rows, loading, failed } = useRows(() => query(collection(db, 'wa_optouts'), limit(500)))
  return (
    <div className="panel"><div className="ph"><h3>Opted out</h3></div>
      <p className="hr-muted">Customer can send START to opt back in.</p>
      <Feedback loading={loading} failed={failed} empty={!rows.length} text="Nobody has opted out." what="the opt-out list" />
      {rows.length > 0 && (
        <><div className="wa-table"><table className="tbl">
          <thead><tr><th>Phone</th><th>Lead</th><th>Since</th><th>Source</th></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.id}>
              <td>{phoneOf(row)}</td>
              <td><LeadCell leadId={text(row.leadId)} names={names} /></td>
              <td>{text(row.at) ? fmtStamp(text(row.at)) : '—'}</td>
              <td>{text(row.source) || '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <Cards>{rows.map(row => (
          <li key={row.id} className="rc"><div className="rc-h"><b>{phoneOf(row)}</b></div>
            <div><LeadCell leadId={text(row.leadId)} names={names} /></div><div className="rc-m"><span>{text(row.at) ? fmtStamp(text(row.at)) : '—'}</span><span>{text(row.source) || '—'}</span></div></li>
        ))}</Cards></>
      )}
    </div>
  )
}

function Multi({ label, options, value, onChange }: { label: string; options: { id: string; label: string }[]; value: string[]; onChange: (next: string[]) => void }) {
  if (!options.length) return null
  return (
    <fieldset className="wa-grp"><legend>{label}</legend>
      <div className="wa-opts">
        {options.map(option => (
          <label key={option.id} className="wa-opt">
            <input type="checkbox" checked={value.includes(option.id)} onChange={event => onChange(event.target.checked ? [...value, option.id] : value.filter(item => item !== option.id))} />{option.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function BulkTab({ notify, templates, statuses }: Pick<WhatsAppProps, 'notify' | 'templates' | 'statuses'>) {
  const { lists } = useCrmSettings()
  const approved = useRows(() => query(collection(db, 'wa_templates'), where('status', '==', 'APPROVED'), limit(200)))
  const approvedKeys = new Set(approved.rows.map(row => row.id))
  const choices = templates.filter(item => item.channel === 'whatsapp' && item.api?.enabled && item.api.name && approvedKeys.has(`${item.api.name}_${item.api.language}`))
  const [filter, setFilter] = useState<BulkFilter>(EMPTY_FILTER)
  const [templateId, setTemplateId] = useState('')
  const [preview, setPreview] = useState<BulkPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const change = (patch: Partial<BulkFilter>) => { setFilter(current => ({ ...current, ...patch })); setPreview(null); setError('') }
  const run = (action: () => Promise<void>) => { setBusy(true); setError(''); action().catch(failure => setError(friendlyBulkError(failure))).finally(() => setBusy(false)) }
  const doPreview = () => run(async () => { setPreview(await previewBulk(filter, templateId)) })
  const doSend = () => { setConfirming(false); run(async () => { const sent = await sendBulk(filter, templateId); setPreview(null); notify(`${plural(sent.enqueued)} queued, ${sent.skipped} skipped (job ${sent.jobId})`) }) }
  const items = (list: Parameters<typeof activeItems>[0]) => activeItems(list).map(item => ({ id: item.id, label: item.label }))
  return (
    <div className="panel"><div className="ph"><h3>Bulk send</h3></div>
      <p className="hr-muted">Only opted-in leads are messaged. Preview first to see who will receive it.</p>
      <Multi label="Status" options={statuses} value={filter.statuses} onChange={statusIds => change({ statuses: statusIds })} />
      <Multi label="Source" options={items(lists.sources)} value={filter.sources} onChange={sources => change({ sources })} />
      <Multi label="Project" options={items(lists.projects)} value={filter.projects} onChange={projects => change({ projects })} />
      <Multi label="Tags" options={items(lists.leadTags)} value={filter.tags} onChange={tags => change({ tags })} />
      <div className="cset-grid">
        <label>Created from<input type="date" value={filter.createdFrom} onChange={event => change({ createdFrom: event.target.value })} /></label>
        <label>Created to<input type="date" value={filter.createdTo} onChange={event => change({ createdTo: event.target.value })} /></label>
        <label>Template
          <select value={templateId} onChange={event => { setTemplateId(event.target.value); setPreview(null) }}>
            <option value="">Choose an approved template</option>
            {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <button className="btn" disabled={!templateId || busy} onClick={doPreview}>Preview</button>
      </div>
      {!approved.loading && !choices.length && <EmptyState message="No approved WhatsApp templates yet. Submit one on the Templates page." action={{ label: 'Open Templates', onClick: () => { location.hash = '#/templates' } }} />}
      {error && <div className="note" role="alert">{error}</div>}
      {preview && (
        <div role="status">
          <p>
            <b>{preview.matched}</b> matched · <b>{preview.eligible}</b> will receive it · {preview.optedOut} opted out · {preview.noConsent} no consent · {preview.noPhone} no phone
          </p>
          <p>Daily cap remaining: <b>{preview.capRemaining}</b></p>
          <button className="btn pri" disabled={busy || preview.eligible < 1} onClick={() => setConfirming(true)}>Send to {preview.eligible}</button>
        </div>
      )}
      {confirming && preview && (
        <ConfirmDialog
          title={`Send ${plural(preview.eligible)}?`}
          body={<>
            <p>Template: <b>{choices.find(item => item.id === templateId)?.name ?? templateId}</b></p>
            <p><b>{preview.eligible}</b> recipients. Daily cap remaining: <b>{preview.capRemaining}</b>.</p>
            <p>Meta charges for every message sent. Messages go out over time within your daily cap and quiet hours.</p>
          </>}
          confirmLabel={`Send ${plural(preview.eligible)}`}
          onConfirm={doSend}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  )
}

export function WhatsApp({ notify, templates, statuses, canBulk, leadNames = {} }: WhatsAppProps) {
  const tabs = canBulk ? [...BASE_TABS, { id: 'bulk' as TabId, label: 'Bulk send' }] : BASE_TABS
  const [tab, setTab] = useState<TabId>('conversations')
  return (<>
    <TopBar title="WhatsApp" />
    <div className="pad">
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="WhatsApp sections" />
      {tab === 'conversations' && <ConversationsTab names={leadNames} />}
      {tab === 'failed' && <FailedTab notify={notify} canRetry={canBulk} names={leadNames} />}
      {tab === 'usage' && <UsageTab />}
      {tab === 'optouts' && <OptOutsTab names={leadNames} />}
      {tab === 'bulk' && canBulk && <BulkTab notify={notify} templates={templates} statuses={statuses} />}
    </div>
  </>)
}
