import leadDefaults from '../../crm/leadSettingsDefaults.json'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { DEFAULT_WEBSITE, sanitizeWebsite, type WebsiteSettings } from '../../../functions/src/websiteLib'
import { useCrm } from '../../crm/context'
import { SectionFrame, useDraft, type SectionProps } from './section'

const ENDPOINT = 'https://asia-south1-regal-park-crm.cloudfunctions.net/websiteLead'
const STATUS_IDS = (leadDefaults as { statuses: { id: string }[] }).statuses.map(status => status.id)

function problems(draft: WebsiteSettings): string[] {
  const errors: string[] = []
  if (!draft.defaultProject.trim()) errors.push('Choose a default project')
  if (!draft.defaultStatus.trim()) errors.push('Enter the status new leads start in')
  if (draft.assignees && !draft.assignees.length) errors.push('Pick at least one person to assign enquiries to, or use the Google Ads list')
  return errors
}

export function WebsiteSection({ settings, save, notify, leadStatuses }: SectionProps) {
  const { staffNames } = useCrm()
  const { draft, setDraft, dirty } = useDraft(settings.website)
  const projects = activeItems(settings.lists.projects)
  const custom = draft.assignees !== undefined
  const people = [...new Set([...staffNames, ...(draft.assignees ?? [])])]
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
        <input readOnly aria-label="Website endpoint" value={ENDPOINT} onFocus={event => event.target.select()} style={{ width: '100%', maxWidth: 560 }} />
      </div>
      <div className="cset-grid">
        <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Accept website enquiries</label>
        <label className="hr-check"><input type="checkbox" checked={draft.skipAway} onChange={event => set({ skipAway: event.target.checked })} />Skip people on leave today</label>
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
    </SectionFrame>
  )
}
