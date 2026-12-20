import { useState } from 'react'
import leadDefaults from '../../crm/leadSettingsDefaults.json'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { DEFAULT_WEBSITE, sanitizeWebsite, type VisitSlotSettings, type WebsiteSettings } from '../../../functions/src/websiteLib'
import { useCrm } from '../../crm/context'
import { SectionFrame, useDraft, type SectionProps } from './section'

const ENDPOINT = 'https://asia-south1-regal-park-crm.cloudfunctions.net/websiteLead'
const STATUS_IDS = (leadDefaults as { statuses: { id: string }[] }).statuses.map(status => status.id)

function problems(draft: WebsiteSettings): string[] {
  const errors: string[] = []
  if (!draft.defaultProject.trim()) errors.push('Choose a default project')
  if (!draft.defaultStatus.trim()) errors.push('Enter the status new leads start in')
  if (draft.assignees && !draft.assignees.length) errors.push('Pick at least one person to assign enquiries to, or use the Google Ads list')
  if (draft.visitSlots.enabled && (!draft.visitSlots.days.length || !draft.visitSlots.times.length)) errors.push('Pick at least one weekday and one time for site-visit slots, or switch them off')
  return errors
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const TIME_FORMAT = /^([01]\d|2[0-3]):[0-5]\d$/

export function WebsiteSection({ settings, save, notify, leadStatuses }: SectionProps) {
  const { staffNames } = useCrm()
  const { draft, setDraft, dirty } = useDraft(settings.website)
  const projects = activeItems(settings.lists.projects)
  const custom = draft.assignees !== undefined
  const people = [...new Set([...staffNames, ...(draft.assignees ?? [])])]
  const [newTime, setNewTime] = useState('')
  const slots = draft.visitSlots
  const setSlots = (changes: Partial<VisitSlotSettings>) => setDraft({ ...draft, visitSlots: { ...slots, ...changes } })
  const numberField = (key: 'daysAhead' | 'minLeadHours', min: number, max: number) => (
    <input type="number" min={min} max={max} value={slots[key]} onChange={event => setSlots({ [key]: Math.min(max, Math.max(min, Math.round(Number(event.target.value)) || min)) })} />
  )
  const addTime = () => {
    if (!TIME_FORMAT.test(newTime) || slots.times.includes(newTime)) return
    setSlots({ times: [...slots.times, newTime].sort() })
    setNewTime('')
  }
  const set = (changes: Partial<WebsiteSettings>) => setDraft({ ...draft, ...changes })
  const commit = () => {
    save(current => ({ ...current, website: sanitizeWebsite(draft) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Website" hint="Enquiries sent from the Sterlitee website become leads with the source Website. The key the website sends stays on the server and is never shown here." dirty={dirty} errors={problems(draft)} onSave={commit} onReset={() => setDraft(DEFAULT_WEBSITE)}>
      <div>
        <h3>Endpoint</h3>
        <p className="hr-muted">The website posts each enquiry to this address with the key in the x-webhook-key header.</p>
        <div className="cset-url"><input readOnly aria-label="Website endpoint" value={ENDPOINT} onFocus={event => event.target.select()} /><button className="btn" type="button" onClick={() => { void navigator.clipboard.writeText(ENDPOINT).then(() => notify('Endpoint copied'), () => notify('Could not copy. Select the address and copy it.')) }}>Copy</button></div>
      </div>
      <div className="cset-grid">
        <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Accept website enquiries</label>
        <label className="hr-check"><input type="checkbox" checked={draft.skipAway} onChange={event => set({ skipAway: event.target.checked })} />Skip people on leave today</label>
        <label className="hr-check"><input type="checkbox" checked={draft.matchEmail} onChange={event => set({ matchEmail: event.target.checked })} />Match repeat enquiries by email as well as phone</label>
        <label>When paused
          <select value={draft.pausedBehaviour} onChange={event => set({ pausedBehaviour: event.target.value === 'keepUnassigned' ? 'keepUnassigned' : 'refuse' })}>
            <option value="refuse">Refuse the enquiry (the website can retry)</option>
            <option value="keepUnassigned">Keep it, unassigned</option>
          </select>
        </label>
      </div>
      <div>
        <h3>Who gets the enquiries</h3>
        {!custom && <p className="hr-muted">Enquiries are shared among the same people as Google Ads leads. Choose people here to give the website its own rota.</p>}
        <label className="hr-check"><input type="checkbox" checked={custom} onChange={event => set({ assignees: event.target.checked ? [] : undefined })} />Choose the people here</label>
        {custom && (
          <div className="hr-checks">
            {people.map(name => (
              <label key={name} className="hr-check"><input type="checkbox" checked={draft.assignees!.includes(name)} onChange={event => set({ assignees: event.target.checked ? [...draft.assignees!, name] : draft.assignees!.filter(item => item !== name) })} />{name}</label>
            ))}
          </div>
        )}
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
            {leadStatuses ? (
              <select value={draft.defaultStatus} onChange={event => set({ defaultStatus: event.target.value })}>
                {(leadStatuses.some(item => item.id === draft.defaultStatus) ? leadStatuses : [{ id: draft.defaultStatus, label: draft.defaultStatus }, ...leadStatuses]).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            ) : (
              <>
                <input list="web-statuses" value={draft.defaultStatus} onChange={event => set({ defaultStatus: event.target.value })} />
                <datalist id="web-statuses">{STATUS_IDS.map(id => <option key={id} value={id} />)}</datalist>
              </>
            )}
          </label>
        </div>
      </div>
      <div>
        <h3>Website site-visit slots</h3>
        <p className="hr-muted">Times are in IST. Visitors can book only the open slots; each booking becomes a site visit on the lead.</p>
        <label className="hr-check"><input type="checkbox" checked={slots.enabled} onChange={event => setSlots({ enabled: event.target.checked })} />Let website visitors book site visits</label>
        <div className="hr-checks">
          {WEEKDAYS.map((label, day) => (
            <label key={label} className="hr-check"><input type="checkbox" checked={slots.days.includes(day)} onChange={event => setSlots({ days: event.target.checked ? [...slots.days, day].sort() : slots.days.filter(item => item !== day) })} />{label}</label>
          ))}
        </div>
        <div className="hr-checks">
          {slots.times.map(time => (
            <span key={time} className="hr-check">{time} <button type="button" aria-label={`Remove ${time}`} onClick={() => setSlots({ times: slots.times.filter(item => item !== time) })}>x</button></span>
          ))}
        </div>
        <div className="cset-grid">
          <label>Add a time (HH:MM)
            <input type="time" value={newTime} onChange={event => setNewTime(event.target.value)} />
          </label>
          <button type="button" onClick={addTime} disabled={!TIME_FORMAT.test(newTime) || slots.times.includes(newTime)}>Add time</button>
          <label>Days ahead{numberField('daysAhead', 1, 60)}</label>
          <label>Minimum notice (hours){numberField('minLeadHours', 0, 72)}</label>
        </div>
      </div>
    </SectionFrame>
  )
}
