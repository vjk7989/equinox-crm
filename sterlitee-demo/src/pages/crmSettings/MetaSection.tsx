import { useEffect, useState } from 'react'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { db } from '../../firebase'
import leadDefaults from '../../crm/leadSettingsDefaults.json'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { DEFAULT_META, FIELD_TARGETS, sanitizeMeta, type FieldTarget, type MetaSettings } from '../../../functions/src/metaSettings'
import { SectionFrame, useDraft, type SectionProps } from './section'

const ENDPOINT = 'https://asia-south1-regal-park-crm.cloudfunctions.net/metaLead'
const STATUS_IDS = (leadDefaults as { statuses: { id: string }[] }).statuses.map(status => status.id)
const TARGET_LABELS: Record<FieldTarget, string> = { name: 'Name', phone: 'Phone', email: 'Email', city: 'City', note: 'Note', waOptIn: 'WhatsApp opt-in' }

function problems(draft: MetaSettings): string[] {
  const errors: string[] = []
  if (!draft.defaultProject.trim()) errors.push('Choose a default project')
  if (!draft.defaultStatus.trim()) errors.push('Enter the status new leads start in')
  if (draft.assignees && !draft.assignees.length) errors.push('Pick at least one person to assign leads to, or use the Google Ads list')
  return errors
}

const generateToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('')

// The verify token lives in integrations/meta (admin-only), not in the settings document, so it is saved on its own.
function VerifyToken({ notify }: { notify: (message: string) => void }) {
  const [saved, setSaved] = useState('')
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  useEffect(() => {
    getDoc(doc(db, 'integrations', 'meta')).then(snap => {
      const token = typeof snap.data()?.verifyToken === 'string' ? snap.data()!.verifyToken : ''
      setSaved(token)
      setValue(token)
    }).catch(() => undefined)
  }, [])
  const save = async () => {
    try {
      await setDoc(doc(db, 'integrations', 'meta'), { verifyToken: value.trim() }, { merge: true })
      setSaved(value.trim())
      notify('Verify token saved')
    } catch {
      notify('Could not save the verify token')
    }
  }
  return (
    <div>
      <h3>Verify token</h3>
      <p className="hr-muted">Paste this into the webhook setup in Meta. It is saved separately from the other settings.</p>
      <div className="cset-grid">
        <input aria-label="Verify token" type={shown ? 'text' : 'password'} autoComplete="off" value={value} onChange={event => setValue(event.target.value)} />
        <label className="hr-check"><input type="checkbox" checked={shown} onChange={event => setShown(event.target.checked)} />Show</label>
        <button type="button" onClick={() => setValue(generateToken())}>Generate random</button>
        <button type="button" onClick={save} disabled={!value.trim() || value.trim() === saved}>Save token</button>
      </div>
    </div>
  )
}

export function MetaSection({ settings, save, notify, leadStatuses }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.meta)
  const projects = activeItems(settings.lists.projects)
  const [form, setForm] = useState({ id: '', project: '' })
  const [field, setField] = useState<{ name: string; target: FieldTarget }>({ name: '', target: 'note' })
  const set = (changes: Partial<MetaSettings>) => setDraft({ ...draft, ...changes })
  const commit = () => {
    save(current => ({ ...current, meta: sanitizeMeta(draft) }))
    notify('Saved')
  }
  const addForm = () => {
    if (!form.id.trim() || !form.project) return
    set({ formProjects: { ...draft.formProjects, [form.id.trim()]: form.project } })
    setForm({ id: '', project: '' })
  }
  const addField = () => {
    const name = field.name.trim().toLowerCase()
    if (!name) return
    set({ fieldMap: { ...draft.fieldMap, [name]: field.target } })
    setField({ name: '', target: field.target })
  }
  const without = <TValue,>(record: Record<string, TValue>, key: string) => Object.fromEntries(Object.entries(record).filter(([item]) => item !== key))
  const statuses = leadStatuses ?? STATUS_IDS.map(id => ({ id, label: id }))
  return (
    <SectionFrame title="Meta lead ads" hint="Leads from Facebook and Instagram lead ads become CRM leads, assigned round-robin like Google Ads leads." dirty={dirty} errors={problems(draft)} onSave={commit} onReset={() => setDraft(DEFAULT_META)}>
      <div>
        <h3>Webhook</h3>
        <p className="hr-muted">Use this address as the callback URL in the Meta app (Webhooks, Page, leadgen).</p>
        <input readOnly aria-label="Meta webhook URL" value={ENDPOINT} onFocus={event => event.target.select()} style={{ width: '100%', maxWidth: 560 }} />
        <p className="hr-muted">Secrets META_APP_SECRET and META_PAGE_TOKEN are set in Google Cloud Secret Manager.</p>
      </div>
      <VerifyToken notify={notify} />
      <div className="cset-grid">
        <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Accept Meta leads</label>
        <label className="hr-check"><input type="checkbox" checked={draft.skipAway} onChange={event => set({ skipAway: event.target.checked })} />Skip people on leave today</label>
        <label>When paused
          <select value={draft.pausedBehaviour} onChange={event => set({ pausedBehaviour: event.target.value === 'keepUnassigned' ? 'keepUnassigned' : 'refuse' })}>
            <option value="refuse">Hold the lead for later (nothing is created)</option>
            <option value="keepUnassigned">Keep it, unassigned</option>
          </select>
        </label>
      </div>
      <div>
        <h3>New lead defaults</h3>
        <div className="cset-grid">
          <label>Project
            <select value={draft.defaultProject} onChange={event => set({ defaultProject: event.target.value })}>
              {(projects.some(item => item.id === draft.defaultProject) ? projects : [{ id: draft.defaultProject, label: draft.defaultProject }, ...projects]).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label>Starting status
            <select value={draft.defaultStatus} onChange={event => set({ defaultStatus: event.target.value })}>
              {(statuses.some(item => item.id === draft.defaultStatus) ? statuses : [{ id: draft.defaultStatus, label: draft.defaultStatus }, ...statuses]).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label>Source (Facebook)<input value={draft.sourceLabel} onChange={event => set({ sourceLabel: event.target.value })} /></label>
          <label>Source (Instagram)<input value={draft.instagramSourceLabel} onChange={event => set({ instagramSourceLabel: event.target.value })} /></label>
        </div>
      </div>
      <div>
        <h3>Form to project</h3>
        <p className="hr-muted">Leads from a form go to its project; other forms use the default project.</p>
        <div className="hr-checks">
          {Object.entries(draft.formProjects).map(([id, project]) => (
            <span key={id} className="hr-check">{id} to {project} <button type="button" aria-label={`Remove form ${id}`} onClick={() => set({ formProjects: without(draft.formProjects, id) })}>x</button></span>
          ))}
        </div>
        <div className="cset-grid">
          <label>Form id<input value={form.id} onChange={event => setForm({ ...form, id: event.target.value })} /></label>
          <label>Project
            <select value={form.project} onChange={event => setForm({ ...form, project: event.target.value })}>
              <option value="">Choose</option>
              {projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <button type="button" onClick={addForm} disabled={!form.id.trim() || !form.project}>Add form</button>
        </div>
      </div>
      <div>
        <h3>Field mapping</h3>
        <p className="hr-muted">full_name, first_name, last_name, phone_number, email and city are understood already. Map any other form question here; unmapped answers are added to the lead note.</p>
        <div className="hr-checks">
          {Object.entries(draft.fieldMap).map(([name, target]) => (
            <span key={name} className="hr-check">{name} to {TARGET_LABELS[target]} <button type="button" aria-label={`Remove field ${name}`} onClick={() => set({ fieldMap: without(draft.fieldMap, name) })}>x</button></span>
          ))}
        </div>
        <div className="cset-grid">
          <label>Meta field name<input value={field.name} onChange={event => setField({ ...field, name: event.target.value })} /></label>
          <label>Goes to
            <select value={field.target} onChange={event => setField({ ...field, target: event.target.value as FieldTarget })}>
              {FIELD_TARGETS.map(target => <option key={target} value={target}>{TARGET_LABELS[target]}</option>)}
            </select>
          </label>
          <button type="button" onClick={addField} disabled={!field.name.trim()}>Add mapping</button>
        </div>
      </div>
    </SectionFrame>
  )
}
