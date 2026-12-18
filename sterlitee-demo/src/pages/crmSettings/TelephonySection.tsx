import { useEffect, useState } from 'react'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { db } from '../../firebase'
import leadDefaults from '../../crm/leadSettingsDefaults.json'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { DEFAULT_TELEPHONY, sanitizeTelephony, type TelephonySettings } from '../../crm/crmSettings'
import { SectionFrame, useDraft, type SectionProps } from './section'

const ENDPOINT = 'https://asia-south1-regal-park-crm.cloudfunctions.net/mcubeEvent'
const STATUS_IDS = (leadDefaults as { statuses: { id: string }[] }).statuses.map(status => status.id)

export const webhookUrl = (key: string) => `${ENDPOINT}?key=${key || '<key>'}`

// Same prefix handling as the server (+91, 91 on 12 digits, 0 on 11), then a mobile number: 10 digits starting 6-9.
export function agentNumber(raw: string): { number: string } | { error: string } {
  let digits = raw.replace(/[\s-]/g, '')
  if (/^\+91\d{10}$/.test(digits)) digits = digits.slice(3)
  else if (/^91\d{10}$/.test(digits)) digits = digits.slice(2)
  else if (/^0\d{10}$/.test(digits)) digits = digits.slice(1)
  return /^[6-9]\d{9}$/.test(digits) ? { number: digits } : { error: 'Enter a 10-digit mobile number starting 6-9' }
}

export function problems(draft: TelephonySettings, people: { email: string; name: string }[]): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const person of people) {
    const raw = draft.agents[person.email] ?? ''
    if (!raw.trim()) continue
    const parsed = agentNumber(raw)
    if ('error' in parsed) errors.push(`${person.name}: ${parsed.error}`)
    else if (seen.has(parsed.number)) errors.push(`${person.name}: this number is already used by someone else`)
    else seen.add(parsed.number)
  }
  if (draft.enabled && !Object.keys(draft.agents).length) errors.push('Add at least one agent number before turning telephony on')
  if (!draft.inbound.project.trim()) errors.push('Choose a project for inbound leads')
  if (!draft.inbound.status.trim()) errors.push('Choose a status for inbound leads')
  if (!(draft.missedCallTask.dueInHours >= 1 && draft.missedCallTask.dueInHours <= 720)) errors.push('Follow-up hours must be between 1 and 720')
  return errors
}

const generateKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('')

// The webhook key lives in integrations/mcube (admin-only), not in the settings document, so it is saved on its own.
function WebhookKey({ notify }: { notify: (message: string) => void }) {
  const [saved, setSaved] = useState('')
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  useEffect(() => {
    getDoc(doc(db, 'integrations', 'mcube')).then(snap => {
      const key = typeof snap.data()?.webhookKey === 'string' ? snap.data()!.webhookKey : ''
      setSaved(key)
      setValue(key)
    }).catch(() => undefined)
  }, [])
  const save = async () => {
    try {
      await setDoc(doc(db, 'integrations', 'mcube'), { webhookKey: value.trim() }, { merge: true })
      setSaved(value.trim())
      notify('Webhook key saved')
    } catch {
      notify('Could not save the webhook key')
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl(saved))
      notify('Webhook URL copied')
    } catch {
      notify('Could not copy. Select the address and copy it.')
    }
  }
  return (
    <div>
      <h3>Webhook</h3>
      <p className="hr-muted">Set this as the On Call and On Hangup event URL in the MCube portal. Save the key first.</p>
      <input readOnly aria-label="MCube webhook URL" value={webhookUrl(saved)} onFocus={event => event.target.select()} style={{ width: '100%', maxWidth: 560 }} />
      <div className="cset-grid">
        <input aria-label="Webhook key" type={shown ? 'text' : 'password'} autoComplete="off" value={value} onChange={event => setValue(event.target.value)} />
        <label className="hr-check"><input type="checkbox" checked={shown} onChange={event => setShown(event.target.checked)} />Show</label>
        <button className="btn" type="button" onClick={() => setValue(generateKey())}>Generate random</button>
        <button className="btn" type="button" onClick={save} disabled={!value.trim() || value.trim() === saved}>Save key</button>
        <button className="btn" type="button" onClick={copy} disabled={!saved}>Copy URL</button>
      </div>
      <p className="hr-muted">The MCube token is stored in Google Cloud Secret Manager as MCUBE_TOKEN.</p>
    </div>
  )
}

const withCurrent = (items: { id: string; label: string }[], current: string) => (items.some(item => item.id === current) ? items : [{ id: current, label: current }, ...items])

export function TelephonySection({ settings, save, notify, leadStatuses, people = [] }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.telephony)
  const set = (changes: Partial<TelephonySettings>) => setDraft({ ...draft, ...changes })
  const setInbound = (changes: Partial<TelephonySettings['inbound']>) => set({ inbound: { ...draft.inbound, ...changes } })
  const setAgent = (email: string, value: string) => {
    const { [email]: _removed, ...rest } = draft.agents
    set({ agents: value.trim() ? { ...rest, [email]: value.slice(0, 16) } : rest })
  }
  const agentError = (email: string) => { const raw = draft.agents[email] ?? ''; if (!raw.trim()) return ''; const parsed = agentNumber(raw); return 'error' in parsed ? parsed.error : '' }
  const commit = () => {
    const agents = Object.fromEntries(Object.entries(draft.agents).flatMap(([email, raw]) => { const parsed = agentNumber(raw); return 'number' in parsed ? [[email, parsed.number]] : [] }))
    save(current => ({ ...current, telephony: sanitizeTelephony({ ...draft, agents }) }))
    notify('Saved')
  }
  const projects = withCurrent(activeItems(settings.lists.projects).map(item => ({ id: item.id, label: item.label })), draft.inbound.project)
  const sources = withCurrent(activeItems(settings.lists.sources).map(item => ({ id: item.id, label: item.label })), draft.inbound.source)
  const statuses = withCurrent(leadStatuses ?? STATUS_IDS.map(id => ({ id, label: id })), draft.inbound.status)
  return (
    <SectionFrame title="Telephony (MCube)" hint="Click-to-call from the lead page, inbound call logging and call recordings." dirty={dirty} errors={problems(draft, people)} onSave={commit} onReset={() => setDraft(DEFAULT_TELEPHONY)}>
      <WebhookKey notify={notify} />
      <div className="cset-grid">
        <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Use MCube for calls</label>
      </div>
      <div>
        <h3>Agent numbers</h3>
        <p className="hr-muted">The phone MCube rings first when that person taps Call. People without a number keep the normal phone dialer.</p>
        <div className="cset-grid">
          {people.map(person => (
            <label key={person.email}>{person.name} ({person.email})
              <input inputMode="tel" maxLength={16} placeholder="10-digit mobile" aria-invalid={agentError(person.email) !== ''} value={draft.agents[person.email] ?? ''} onChange={event => setAgent(person.email, event.target.value)} />
              {agentError(person.email) && <small className="cset-error">{agentError(person.email)}</small>}
            </label>
          ))}
        </div>
      </div>
      <div>
        <h3>Inbound calls</h3>
        <div className="cset-grid">
          <label className="hr-check"><input type="checkbox" checked={draft.inbound.createLeads} onChange={event => setInbound({ createLeads: event.target.checked })} />Create a lead for unknown callers</label>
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
      <div>
        <h3>Missed calls and recordings</h3>
        <div className="cset-grid">
          <label className="hr-check"><input type="checkbox" checked={draft.missedCallTask.enabled} onChange={event => set({ missedCallTask: { ...draft.missedCallTask, enabled: event.target.checked } })} />Add a follow-up task for missed inbound calls</label>
          <label>Task due in (hours)
            <input type="number" inputMode="numeric" min={1} max={720} value={draft.missedCallTask.dueInHours} onChange={event => set({ missedCallTask: { ...draft.missedCallTask, dueInHours: Math.round(Number(event.target.value)) || 0 } })} />
          </label>
          <label>Who can play recordings
            <select value={draft.recordingsVisibleTo} onChange={event => set({ recordingsVisibleTo: event.target.value === 'managers' ? 'managers' : 'team' })}>
              <option value="team">Everyone who can see the lead</option>
              <option value="managers">Managers and admins only</option>
            </select>
          </label>
        </div>
      </div>
    </SectionFrame>
  )
}
