import { useEffect, useState } from 'react'
import { doc, getDoc } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../../firebase'
import { friendlyWaError } from '../../crm/waTemplatesClient'
import leadDefaults from '../../crm/leadSettingsDefaults.json'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { DEFAULT_WHATSAPP, sanitizeWhatsApp, type WhatsAppSettings } from '../../../functions/src/waSettings'
import { ConfirmDialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Select } from '../../ui/Select'
import { SectionFrame, useDraft, type SectionProps } from './section'

const WEBHOOK_URL = 'https://asia-south1-regal-park-crm.cloudfunctions.net/waWebhook'
const STATUS_IDS = (leadDefaults as { statuses: { id: string }[] }).statuses.map(status => status.id)

export const keywordList = (text: string) => [...new Set(text.split(/[,\n]/).map(item => item.trim().toUpperCase().slice(0, 40)).filter(Boolean))].slice(0, 20)

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

const CP_RULES: { value: WhatsAppSettings['cpRule']; label: string; help: string }[] = [
  { value: 'allow', label: 'Allow', help: 'Channel partner leads get every automatic message, marketing included.' },
  { value: 'utility_only', label: 'Utility only (default)', help: 'Channel partner leads get service messages only, never marketing.' },
  { value: 'block', label: 'Block', help: 'Channel partner leads get no automatic messages.' },
]

export function problems(draft: WhatsAppSettings): string[] {
  const errors: string[] = []
  const { dailyRecipientCap, perLeadMarketingPerWeek, minGapSeconds } = draft.limits
  if (!Number.isFinite(dailyRecipientCap) || dailyRecipientCap < 0 || dailyRecipientCap > 100000) errors.push('Daily cap must be between 0 and 100000.')
  if (!Number.isFinite(perLeadMarketingPerWeek) || perLeadMarketingPerWeek < 0 || perLeadMarketingPerWeek > 14) errors.push('Marketing messages per lead per week must be between 0 and 14.')
  if (!Number.isFinite(minGapSeconds) || minGapSeconds < 6 || minGapSeconds > 3600) errors.push('Gap between messages must be between 6 and 3600 seconds.')
  if (draft.optOutKeywords.length === 0) errors.push('Add at least one opt-out keyword.')
  if (draft.quietHours.enabled) {
    if (!HHMM.test(draft.quietHours.start) || !HHMM.test(draft.quietHours.end)) errors.push('Set both quiet hour times.')
    else if (draft.quietHours.start === draft.quietHours.end) errors.push('Quiet hours start and end must be different.')
  }
  const optIn = new Set(draft.optInKeywords.map(word => word.toUpperCase()))
  if (draft.optOutKeywords.some(word => optIn.has(word.toUpperCase()))) errors.push('A word cannot be both an opt-out and an opt-in keyword.')
  return errors
}

function KeywordInput({ label, value, onChange, disabled }: { label: string; value: string[]; onChange: (next: string[]) => void; disabled: boolean }) {
  const [text, setText] = useState(value.join(', '))
  const joined = value.join(', ')
  // Follow outside changes (Reset) without eating the comma the admin just typed.
  useEffect(() => { if (keywordList(text).join(', ') !== joined) setText(joined) }, [joined]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label>{label}
      <input disabled={disabled} value={text} placeholder="Comma separated" onChange={event => { setText(event.target.value); onChange(keywordList(event.target.value)) }} />
    </label>
  )
}

const withCurrent = (items: { id: string; label: string }[], current: string) => (items.some(item => item.id === current) ? items : [{ id: current, label: current }, ...items])

const generateToken = () => httpsCallable<Record<string, unknown>, { verifyToken: string }>(functions, 'waSetup')({ action: 'generateVerifyToken' }).then(result => result.data.verifyToken)

// integrations/whatsapp is read-only for browsers (rules); admins generate the token through the waSetup function. The value is shown once, never stored here.
function VerifyToken({ notify, isAdmin }: { notify: (message: string) => void; isAdmin: boolean }) {
  const [state, setState] = useState<'checking' | 'set' | 'missing' | 'unknown'>('checking')
  const [fresh, setFresh] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    getDoc(doc(db, 'integrations', 'whatsapp')).then(snap => setState(typeof snap.data()?.verifyToken === 'string' && snap.data()!.verifyToken ? 'set' : 'missing')).catch(() => setState('unknown'))
  }, [])
  const copy = async (value: string, done: string) => {
    try { await navigator.clipboard.writeText(value); notify(done) } catch { notify('Could not copy. Select the text and copy it.') }
  }
  const generate = async () => {
    if (busy) return
    if (state === 'set' && !confirming) return setConfirming(true)
    setConfirming(false)
    setBusy(true)
    try { setFresh(await generateToken()); setState('set') } catch (error) { notify(friendlyWaError(error)) } finally { setBusy(false) }
  }
  return (
    <div>
      {confirming && <ConfirmDialog title="Generate a new verify token?" body="The current Meta webhook stops working until you enter the new token in Meta." confirmLabel="Generate new token" destructive onCancel={() => setConfirming(false)} onConfirm={() => void generate()} />}
      <h3>Webhook</h3>
      <p className="hr-muted">Set this as the Callback URL in the Meta app WhatsApp configuration, with the verify token below.</p>
      <input readOnly aria-label="WhatsApp webhook URL" value={WEBHOOK_URL} onFocus={event => event.target.select()} style={{ width: '100%', maxWidth: 560 }} />
      <div className="cset-grid">
        <button className="btn" type="button" onClick={() => copy(WEBHOOK_URL, 'Webhook URL copied')}>Copy URL</button>
        {isAdmin && <button className="btn" type="button" disabled={busy} onClick={() => void generate()}>{busy ? 'Generating…' : 'Generate verify token'}</button>}
      </div>
      {fresh && (
        <div>
          <input readOnly aria-label="New verify token" value={fresh} onFocus={event => event.target.select()} style={{ width: '100%', maxWidth: 560 }} />
          <div className="cset-grid"><button className="btn" type="button" onClick={() => copy(fresh, 'Verify token copied')}>Copy token</button><button className="btn" type="button" onClick={() => setFresh('')}>Done</button></div>
          <p className="hr-muted">Copy it into Meta → WhatsApp → Configuration now; it will not be shown again.</p>
        </div>
      )}
      <p className="hr-muted">
        Verify token: {state === 'set' ? 'set' : state === 'missing' ? 'not set' : state === 'checking' ? 'checking' : 'status not visible to your role'}.{isAdmin ? '' : ' Only an admin can generate it.'}
        {' '}The access token and phone number ID are stored in Google Cloud Secret Manager as WA_TOKEN and WA_PHONE_NUMBER_ID.
      </p>
    </div>
  )
}

export function WhatsAppSection({ settings, save, notify, leadStatuses, canManageMarketing = false, isAdmin = false }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.whatsapp)
  const set = (changes: Partial<WhatsAppSettings>) => setDraft({ ...draft, ...changes })
  const setQuiet = (changes: Partial<WhatsAppSettings['quietHours']>) => set({ quietHours: { ...draft.quietHours, ...changes } })
  const setLimits = (changes: Partial<WhatsAppSettings['limits']>) => set({ limits: { ...draft.limits, ...changes } })
  const setInbound = (changes: Partial<WhatsAppSettings['inbound']>) => set({ inbound: { ...draft.inbound, ...changes } })
  const readOnly = !canManageMarketing
  const commit = () => {
    if (readOnly) return
    save(current => ({ ...current, whatsapp: sanitizeWhatsApp({ ...draft, wabaId: current.whatsapp.wabaId }) }))
    notify('Saved')
  }
  const num = (value: string) => (value === '' ? NaN : Math.round(Number(value)))
  const projects = withCurrent(activeItems(settings.lists.projects).map(item => ({ id: item.id, label: item.label })), draft.inbound.project)
  const sources = withCurrent(activeItems(settings.lists.sources).map(item => ({ id: item.id, label: item.label })), draft.inbound.source)
  const statuses = withCurrent(leadStatuses ?? STATUS_IDS.map(id => ({ id, label: id })), draft.inbound.status)
  return (
    <SectionFrame title="WhatsApp" hint={readOnly ? 'Read only. Only admins and Meta & WhatsApp managers can change these.' : 'Sending limits, quiet hours, opt-in rules and inbound handling.'} dirty={dirty && !readOnly} errors={problems(draft)} onSave={commit} onReset={() => { if (!readOnly) setDraft(DEFAULT_WHATSAPP) }}>
      <VerifyToken notify={notify} isAdmin={isAdmin} />
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div className="cset-grid">
          <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Send WhatsApp messages</label>
          <label>Business account ID (WABA)
            <input readOnly value={draft.wabaId || 'Not connected'} aria-label="WhatsApp business account ID" />
          </label>
          <Field label="Meta App ID" hint="Digits only. Needed to submit templates with an image or document header.">
            <input inputMode="numeric" maxLength={30} value={draft.appId} onChange={event => set({ appId: event.target.value.replace(/\D/g, '') })} />
          </Field>
          <Select label="Channel partner leads" value={draft.cpRule} options={CP_RULES.map(rule => ({ value: rule.value, label: rule.label }))} onChange={value => set({ cpRule: value as WhatsAppSettings['cpRule'] })} />
          <small className="hr-muted">{CP_RULES.find(rule => rule.value === draft.cpRule)?.help}</small>
        </div>
        <div>
          <h3>Quiet hours (IST)</h3>
          <div className="cset-grid">
            <label className="hr-check"><input type="checkbox" checked={draft.quietHours.enabled} onChange={event => setQuiet({ enabled: event.target.checked })} />Do not send during quiet hours</label>
            <label>From
              <input type="time" value={draft.quietHours.start} onChange={event => setQuiet({ start: event.target.value })} />
            </label>
            <label>Until
              <input type="time" value={draft.quietHours.end} onChange={event => setQuiet({ end: event.target.value })} />
            </label>
            <label>Applies to
              <select value={draft.quietHours.appliesTo} onChange={event => setQuiet({ appliesTo: event.target.value === 'all' ? 'all' : 'automated' })}>
                <option value="automated">Automated and bulk messages</option>
                <option value="all">All messages</option>
              </select>
            </label>
          </div>
        </div>
        <div>
          <h3>Limits</h3>
          <div className="cset-grid">
            <label>Daily cap (people per day)
              <input type="number" inputMode="numeric" min={0} max={100000} value={Number.isFinite(draft.limits.dailyRecipientCap) ? draft.limits.dailyRecipientCap : ''} onChange={event => setLimits({ dailyRecipientCap: num(event.target.value) })} />
            </label>
            {draft.limits.dailyRecipientCap === 0 && <p className="hr-muted">0 pauses all automatic and bulk WhatsApp sends (replies typed by staff still go out).</p>}
            <label>Marketing messages per lead per week
              <input type="number" inputMode="numeric" min={0} max={14} value={Number.isFinite(draft.limits.perLeadMarketingPerWeek) ? draft.limits.perLeadMarketingPerWeek : ''} onChange={event => setLimits({ perLeadMarketingPerWeek: num(event.target.value) })} />
            </label>
            <label>Gap between messages (seconds)
              <input type="number" inputMode="numeric" min={6} max={3600} value={Number.isFinite(draft.limits.minGapSeconds) ? draft.limits.minGapSeconds : ''} onChange={event => setLimits({ minGapSeconds: num(event.target.value) })} />
            </label>
          </div>
        </div>
        <div>
          <h3>Consent</h3>
          <div className="cset-grid">
            <label className="hr-check"><input type="checkbox" checked={draft.optInRequiredForMarketing} onChange={event => set({ optInRequiredForMarketing: event.target.checked })} />Marketing only to leads who opted in</label>
            <KeywordInput label="Opt-out keywords" value={draft.optOutKeywords} onChange={optOutKeywords => set({ optOutKeywords })} disabled={readOnly} />
            <KeywordInput label="Opt-in keywords" value={draft.optInKeywords} onChange={optInKeywords => set({ optInKeywords })} disabled={readOnly} />
            <label>Reply after opt-out
              <textarea rows={3} maxLength={300} value={draft.optOutReply} onChange={event => set({ optOutReply: event.target.value })} />
            </label>
          </div>
        </div>
        <div>
          <h3>Inbound messages</h3>
          <div className="cset-grid">
            <label className="hr-check"><input type="checkbox" checked={draft.inbound.createLeadsFromUnknown} onChange={event => setInbound({ createLeadsFromUnknown: event.target.checked })} />Create a lead for unknown numbers</label>
            <label>Source
              <select value={draft.inbound.source} onChange={event => setInbound({ source: event.target.value })}>{sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
            </label>
            <label>Project
              <select value={draft.inbound.project} onChange={event => setInbound({ project: event.target.value })}>{projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
            </label>
            <label>Starting status
              <select value={draft.inbound.status} onChange={event => setInbound({ status: event.target.value })}>{statuses.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
            </label>
          </div>
        </div>
      </fieldset>
    </SectionFrame>
  )
}
