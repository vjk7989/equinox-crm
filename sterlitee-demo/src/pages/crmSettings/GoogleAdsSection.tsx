import leadDefaults from '../../crm/leadSettingsDefaults.json'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { DEFAULT_GOOGLE_ADS, sanitizeGoogleAds, type ColumnMap, type GoogleAdsSettings } from '../../../functions/src/googleAdsLib'
import { useCrm } from '../../crm/context'
import { SectionFrame, useDraft, type SectionProps } from './section'

const COLUMNS: { key: keyof ColumnMap; label: string }[] = [
  { key: 'name', label: 'Full name' },
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'city', label: 'City' },
]
const split = (value: string) => value.split(',').map(item => item.trim()).filter(Boolean)
const STATUS_IDS = (leadDefaults as { statuses: { id: string }[] }).statuses.map(status => status.id)

function problems(draft: GoogleAdsSettings): string[] {
  const errors: string[] = []
  if (!/^\d{1,4}$/.test(draft.countryCode)) errors.push('Country code must be 1 to 4 digits')
  if (!Number.isInteger(draft.phoneLength) || draft.phoneLength < 6 || draft.phoneLength > 15) errors.push('Phone length must be between 6 and 15')
  if (!draft.defaultProject.trim()) errors.push('Choose a default project')
  if (!draft.defaultStatus.trim()) errors.push('Enter the status new leads start in')
  if (!draft.columns.phone.length) errors.push('Map at least one phone column')
  if (draft.assignees && !draft.assignees.length) errors.push('Pick at least one person to assign leads to, or use the list set up with the webhook')
  return errors
}

export function GoogleAdsSection({ settings, save, notify, leadStatuses }: SectionProps) {
  const { staffNames } = useCrm()
  const { draft, setDraft, dirty } = useDraft(settings.googleAds)
  const projects = activeItems(settings.lists.projects)
  const custom = draft.assignees !== undefined
  const people = [...new Set([...staffNames, ...(draft.assignees ?? [])])]
  const set = (changes: Partial<GoogleAdsSettings>) => setDraft({ ...draft, ...changes })
  const commit = () => {
    save(current => ({ ...current, googleAds: sanitizeGoogleAds(draft) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Google Ads" hint="How leads from your Google Ads lead form are created and who gets them. The webhook key stays on the server and is never shown here." dirty={dirty} errors={problems(draft)} onSave={commit} onReset={() => setDraft(DEFAULT_GOOGLE_ADS)}>
      <div className="cset-grid">
        <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Accept Google Ads leads</label>
        <label className="hr-check"><input type="checkbox" checked={draft.skipAway} onChange={event => set({ skipAway: event.target.checked })} />Skip people on leave today</label>
        <label>When paused
          <select value={draft.pausedBehaviour} onChange={event => set({ pausedBehaviour: event.target.value === 'keepUnassigned' ? 'keepUnassigned' : 'refuse' })}>
            <option value="refuse">Refuse the lead (Google retries later)</option>
            <option value="keepUnassigned">Keep it, unassigned</option>
          </select>
        </label>
      </div>

      <div>
        <h3>Who gets the leads</h3>
        {!custom && <p className="hr-muted">Leads are shared among the people in the list set up with the webhook. Choose people here to manage the rota from the CRM instead.</p>}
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
                <input list="gads-statuses" value={draft.defaultStatus} onChange={event => set({ defaultStatus: event.target.value })} />
                <datalist id="gads-statuses">{STATUS_IDS.map(id => <option key={id} value={id} />)}</datalist>
              </>
            )}
          </label>
          <label>Country code
            <input inputMode="numeric" value={draft.countryCode} onChange={event => set({ countryCode: event.target.value.trim() })} />
          </label>
          <label>Phone number length
            <input type="number" inputMode="numeric" min={6} max={15} value={draft.phoneLength} onChange={event => set({ phoneLength: Number(event.target.value) })} />
          </label>
        </div>
      </div>

      <div>
        <h3>Form columns</h3>
        <p className="hr-muted">The question ids in your Google Ads lead form. Separate several with commas; the first one that has an answer is used.</p>
        <div className="cset-grid">
          {COLUMNS.map(column => (
            <label key={column.key}>{column.label}
              <input defaultValue={draft.columns[column.key].join(', ')} key={column.key + draft.columns[column.key].join()} onBlur={event => set({ columns: { ...draft.columns, [column.key]: split(event.target.value) } })} />
            </label>
          ))}
        </div>
      </div>
    </SectionFrame>
  )
}
