import { useEffect, useMemo, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, where, type Query } from 'firebase/firestore'
import { db } from '../firebase'
import { activeItems } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from '../crm/crmSettings'
import type { Template } from '../crm/templates'
import { EMPTY_FILTER, friendlyBulkError, previewBulk, retryFailed, sendBulk, type BulkFilter, type BulkPreview } from '../crm/waBulkClient'
import { countBy, groupConversations, istDay, statusCountsToday, type WaMessage } from '../crm/waInbox'
import { fmtStamp } from '../data/util'
import { Empty, Pill, Tabs, type Tone } from '../hr/hrUi'

type WhatsAppProps = {
  notify: (message: string) => void
  templates: Template[] // CRM templates (the `templates` document)
  statuses: { id: string; label: string }[] // lead statuses from lead_settings
  canBulk: boolean // canOpenMarketing(role, permissions): shows the Bulk send tab
}
type TabId = 'conversations' | 'failed' | 'usage' | 'optouts' | 'bulk'
type Row = Record<string, unknown> & { id: string }

const BASE_TABS: { id: TabId; label: string }[] = [{ id: 'conversations', label: 'Conversations' }, { id: 'failed', label: 'Failed sends' }, { id: 'usage', label: 'Usage' }, { id: 'optouts', label: 'Opt-outs' }]
const TEMPLATE_TONE: Record<string, Tone> = { APPROVED: 'good', PENDING: 'warn', REJECTED: 'bad', PAUSED: 'warn', DISABLED: 'bad' }
const text = (value: unknown) => (typeof value === 'string' ? value : '')

function useRows(source: () => Query) {
  const [state, setState] = useState<{ rows: Row[]; loading: boolean; failed: boolean }>({ rows: [], loading: true, failed: false })
  useEffect(() => onSnapshot(source(), snap => setState({ rows: snap.docs.map(item => ({ id: item.id, ...item.data() })), loading: false, failed: false }), () => setState({ rows: [], loading: false, failed: true })), []) // eslint-disable-line react-hooks/exhaustive-deps
  return state
}

function Feedback({ loading, failed, empty, text: emptyText, what }: { loading: boolean; failed: boolean; empty: boolean; text: string; what: string }) {
  if (loading) return <Empty>Loading…</Empty>
  if (failed) return <div className="note">Could not load {what}. Check the connection and your access, then try again.</div>
  return empty ? <Empty>{emptyText}</Empty> : null
}

// Today's recipient list is kept by the sender in wa_stats/<IST date>; its size is what the daily cap counts.
function useDocRecipients(day: string): number {
  const [count, setCount] = useState(0)
  useEffect(() => onSnapshot(doc(db, 'wa_stats', day), snap => setCount(Object.keys((snap.data()?.recipients ?? {}) as Record<string, unknown>).length), () => setCount(0)), [day])
  return count
}

const useMessages = () => useRows(() => query(collection(db, 'wa_messages'), orderBy('at', 'desc'), limit(500)))

function ConversationsTab() {
  const { rows, loading, failed } = useMessages()
  const conversations = useMemo(() => groupConversations(rows as WaMessage[], Date.now()), [rows])
  return (
    <div className="panel"><div className="ph"><h3>Conversations</h3></div>
      <Feedback loading={loading} failed={failed} empty={!conversations.length} text="No WhatsApp messages yet." what="messages" />
      {conversations.length > 0 && (
        <table className="tbl">
          <thead><tr><th>Lead</th><th>Last inbound</th><th>Window</th><th>Last message</th></tr></thead>
          <tbody>{conversations.map(item => (
            <tr key={item.leadId}>
              <td><a href={`#/leads/${encodeURIComponent(item.leadId)}`}>{item.leadId}</a></td>
              <td>{item.lastInboundAt ? fmtStamp(item.lastInboundAt) : '—'}</td>
              <td>{item.windowOpen ? <Pill tone="good">Reply window open</Pill> : <Pill>Closed</Pill>}</td>
              <td>{item.preview.slice(0, 120) || '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  )
}

function FailedTab({ notify, canRetry }: { notify: (message: string) => void; canRetry: boolean }) {
  const { rows, loading, failed } = useRows(() => query(collection(db, 'wa_outbox'), where('status', 'in', ['failed', 'held']), limit(100)))
  const [confirmId, setConfirmId] = useState('')
  const [busy, setBusy] = useState(false)
  const retry = (id: string) => {
    setBusy(true)
    retryFailed(id).then(() => notify('Re-queued: it will be sent shortly')).catch(failure => notify(friendlyBulkError(failure))).finally(() => { setBusy(false); setConfirmId('') })
  }
  // Held items (opt-out, consent, caps) are intentional, so only failed ones can be retried.
  return (
    <div className="panel"><div className="ph"><h3>Failed and held sends</h3></div>
      <Feedback loading={loading} failed={failed} empty={!rows.length} text="Nothing failed or held." what="the send queue" />
      {rows.length > 0 && (
        <table className="tbl">
          <thead><tr><th>Lead</th><th>Status</th><th>Reason</th><th>Detail</th><th /></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.id}>
              <td>{text(row.leadId) ? <a href={`#/leads/${encodeURIComponent(text(row.leadId))}`}>{text(row.leadId)}</a> : '—'}</td>
              <td><Pill tone={row.status === 'failed' ? 'bad' : 'warn'}>{text(row.status)}</Pill></td>
              <td>{text(row.reason) || '—'}</td>
              <td>{text(row.error) || '—'}</td>
              <td>{canRetry && row.status === 'failed' && (text(row.retriedAs)
                ? <small className="hr-muted">Retried</small>
                : confirmId === row.id
                  ? <><button className="btn pri" disabled={busy} onClick={() => retry(row.id)}>Confirm retry</button>{' '}<button className="btn" disabled={busy} onClick={() => setConfirmId('')}>Cancel</button></>
                  : <button className="btn" disabled={busy} onClick={() => setConfirmId(row.id)}>Retry</button>)}</td>
            </tr>
          ))}</tbody>
        </table>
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

function OptOutsTab() {
  const { rows, loading, failed } = useRows(() => query(collection(db, 'wa_optouts'), limit(500)))
  return (
    <div className="panel"><div className="ph"><h3>Opted out</h3></div>
      <p className="hr-muted">Customer can send START to opt back in.</p>
      <Feedback loading={loading} failed={failed} empty={!rows.length} text="Nobody has opted out." what="the opt-out list" />
      {rows.length > 0 && (
        <table className="tbl">
          <thead><tr><th>Phone</th><th>Lead</th><th>Since</th><th>Source</th></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.id}>
              <td>{text(row.phoneKey) || row.id}</td>
              <td>{text(row.leadId) ? <a href={`#/leads/${encodeURIComponent(text(row.leadId))}`}>{text(row.leadId)}</a> : '—'}</td>
              <td>{text(row.at) ? fmtStamp(text(row.at)) : '—'}</td>
              <td>{text(row.source) || '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  )
}

function Multi({ label, options, value, onChange }: { label: string; options: { id: string; label: string }[]; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <fieldset><legend>{label}</legend>
      {options.map(option => (
        <label key={option.id} style={{ display: 'inline-block', marginRight: 12 }}>
          <input type="checkbox" checked={value.includes(option.id)} onChange={event => onChange(event.target.checked ? [...value, option.id] : value.filter(item => item !== option.id))} /> {option.label}
        </label>
      ))}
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
  const doSend = () => { setConfirming(false); run(async () => { const sent = await sendBulk(filter, templateId); setPreview(null); notify(`Campaign queued: ${sent.enqueued} messages enqueued, ${sent.skipped} skipped (job ${sent.jobId})`) }) }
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
      {!approved.loading && !choices.length && <Empty>No approved WhatsApp templates yet. Submit one on the Templates page.</Empty>}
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
        <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-label="Confirm bulk send">
          <h3>Send to {preview.eligible} leads?</h3>
          <p>Meta charges for every message sent. Messages go out over time within your daily cap and quiet hours.</p>
          <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>{' '}
          <button className="btn pri" onClick={doSend}>Send {preview.eligible} messages</button>
        </div></div>
      )}
    </div>
  )
}

export function WhatsApp({ notify, templates, statuses, canBulk }: WhatsAppProps) {
  const tabs = canBulk ? [...BASE_TABS, { id: 'bulk' as TabId, label: 'Bulk send' }] : BASE_TABS
  const [tab, setTab] = useState<TabId>('conversations')
  return (
    <div className="pad">
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'conversations' && <ConversationsTab />}
      {tab === 'failed' && <FailedTab notify={notify} canRetry={canBulk} />}
      {tab === 'usage' && <UsageTab />}
      {tab === 'optouts' && <OptOutsTab />}
      {tab === 'bulk' && canBulk && <BulkTab notify={notify} templates={templates} statuses={statuses} />}
    </div>
  )
}
