import { DEFAULT_GRE, FIELD_DEFS, GRE_CATEGORY_IDS, GRE_PERMISSION_KEYS, DESK_ROLE_ID, MAX_GRE_LABEL, MAX_IDLE_SECONDS, MAX_WA_OPT_IN_LABEL, sanitizeGre, type GreCategoryId, type GreFieldKey, type GrePermissionKey, type GreSettings } from '../../../functions/src/crm/greLib'
import { MAX_CUSTOM_LISTS, sanitizeLists } from '../../../functions/src/crm/listsLib'
import type { CrmSettings } from '../../crm/crmSettings'
import { GreListsPanel, greCustomDraft, greListErrors } from './GreListsPanel'
import { SectionFrame, useDraft, type SectionProps } from './section'

export const GRE_PERMISSION_TEXT: Record<GrePermissionKey, { label: string; hint: string }> = {
  checkIn: { label: 'Check visitors in', hint: 'Master switch. Off: the desk shows "Check-in disabled by admin" and nothing can be submitted.' },
  todayList: { label: 'See today\'s check-ins', hint: 'A list of the check-ins made at the desk today (name, time, host).' },
  returningSummary: { label: 'Recognise returning visitors', hint: 'Shows "visited N times, last on ..." when a mobile number has been seen before. No phone numbers are returned.' },
  cpMatch: { label: 'Match channel-partner registrations', hint: 'Tells the desk when a customer was already registered by a channel partner.' },
  photos: { label: 'Take visitor portraits', hint: 'Off: the photo step is skipped. Portraits are kept privately and only staff can see them.' },
  ownHistory: { label: 'See own past check-ins', hint: 'Each desk login sees the check-ins it made earlier.' },
  readLeads: { label: 'See a short list of leads', hint: 'Name, phone, status and owner of the latest 200 leads. Keep off to hide all leads from the desk.' },
  readVisits: { label: 'See a short list of site visits', hint: 'Visits within 7 days either side of today.' },
}

const CATEGORY_NAMES: Record<GreCategoryId, string> = { direct: 'Direct walk-in', cpCustomer: 'CP customer', cp: 'Channel partner' }
const LOCKED_REASON = 'Always on: the desk cannot work without it'

export const greOf = (settings: CrmSettings): GreSettings => sanitizeGre(settings.gre)

export function greErrors(draft: GreSettings): string[] {
  const found: string[] = []
  for (const id of GRE_CATEGORY_IDS) if (!draft.categories[id].label.trim()) found.push(`${CATEGORY_NAMES[id]}: name is required`)
  if (!draft.texts.consent.trim()) found.push('Consent text is required')
  if (!draft.texts.doneMessage.trim()) found.push('Done message is required')
  if (draft.waOptIn.show && !draft.waOptIn.label.trim()) found.push('WhatsApp opt-in text is required')
  if (!draft.hostRoles.length) found.push('Pick at least one host role')
  return found
}

export function GreDeskSection(props: SectionProps) {
  const { draft, setDraft, dirty: greDirty } = useDraft(greOf(props.settings))
  const savedCustom = props.settings.lists.custom
  const { draft: custom, setDraft: setCustom, dirty: customDirty } = useDraft(greCustomDraft(savedCustom))
  const dirty = greDirty || customDirty
  const mapped = Object.fromEntries(Object.entries(custom).filter(([id]) => Object.values(draft.lists).includes(`custom:${id}`)))
  const tooMany = new Set([...Object.keys(savedCustom ?? {}), ...Object.keys(mapped)]).size > MAX_CUSTOM_LISTS
  const errors = [...greErrors(draft), ...greListErrors(draft, custom), ...(tooMany ? ['Too many custom lists: remove some in Custom lists to save GRE options'] : [])]
  const roles = props.roles.filter(role => role.id !== DESK_ROLE_ID)
  const setField = (key: GreFieldKey, patch: Partial<GreSettings['fields'][GreFieldKey]>) => setDraft({ ...draft, fields: { ...draft.fields, [key]: { ...draft.fields[key], ...patch } } })
  const setCategory = (id: GreCategoryId, patch: Partial<GreSettings['categories'][GreCategoryId]>) => setDraft({ ...draft, categories: { ...draft.categories, [id]: { ...draft.categories[id], ...patch } } })
  const toggleRole = (id: string) => setDraft({ ...draft, hostRoles: draft.hostRoles.includes(id) ? draft.hostRoles.filter(role => role !== id) : [...draft.hostRoles, id] })
  const save = () => {
    const gre = sanitizeGre(draft)
    // Materialise the GRE lists on the first save so the admin's edits (and the seed) live in lists.custom from then on.
    const wanted = mapped
    props.save(current => {
      const changed = Object.entries(wanted).some(([id, list]) => JSON.stringify(current.lists.custom?.[id]) !== JSON.stringify(list))
      return { ...current, gre, ...(changed ? { lists: sanitizeLists({ ...current.lists, custom: { ...current.lists.custom, ...wanted } }) } : {}) }
    })
    props.notify('Saved')
  }
  return (
    <SectionFrame title="GRE desk" hint="What the welcome-desk logins can do. The desk never sees CRM data beyond what is switched on here." dirty={dirty} errors={errors} onSave={save} onReset={() => { setDraft(sanitizeGre(DEFAULT_GRE)); setCustom(greCustomDraft(undefined)) }}>
      <h3>What the desk can do</h3>
      {GRE_PERMISSION_KEYS.map(key => (
        <label key={key} style={{ display: 'block', margin: '6px 0' }}>
          <input type="checkbox" checked={draft.permissions[key]} onChange={event => setDraft({ ...draft, permissions: { ...draft.permissions, [key]: event.target.checked } })} />{' '}
          <b>{GRE_PERMISSION_TEXT[key].label}</b>
          <div className="hr-muted">{GRE_PERMISSION_TEXT[key].hint}</div>
        </label>
      ))}

      <h3>Visitor categories</h3>
      {GRE_CATEGORY_IDS.map(id => (
        <div key={id} className="cset-grid">
          <label><span>{CATEGORY_NAMES[id]}</span><input type="checkbox" checked={draft.categories[id].enabled} onChange={event => setCategory(id, { enabled: event.target.checked })} /> Enabled</label>
          <label><span>Name</span><input value={draft.categories[id].label} maxLength={MAX_GRE_LABEL} onChange={event => setCategory(id, { label: event.target.value })} /></label>
          <label><span>Hint</span><input value={draft.categories[id].hint} maxLength={200} onChange={event => setCategory(id, { hint: event.target.value })} /></label>
        </div>
      ))}

      <h3>Form fields</h3>
      {GRE_CATEGORY_IDS.map(id => (
        <div key={id}>
          <b>{CATEGORY_NAMES[id]}</b>
          {FIELD_DEFS.filter(entry => entry.categories.includes(id)).map(entry => {
            const setting = draft.fields[entry.key]
            return (
              <div key={entry.key} className="cset-grid" title={entry.locked ? LOCKED_REASON : undefined}>
                <label><input type="checkbox" aria-label={`${CATEGORY_NAMES[id]} ${entry.label} shown`} checked={setting.enabled} disabled={entry.locked} onChange={event => setField(entry.key, { enabled: event.target.checked, required: event.target.checked && setting.required })} /> Shown</label>
                <label><input type="checkbox" aria-label={`${CATEGORY_NAMES[id]} ${entry.label} required`} checked={setting.required} disabled={entry.locked || !setting.enabled} onChange={event => setField(entry.key, { required: event.target.checked })} /> Required</label>
                <label><span>Label</span><input value={setting.label} maxLength={MAX_GRE_LABEL} onChange={event => setField(entry.key, { label: event.target.value })} /></label>
                {entry.locked && <span className="hr-muted">{LOCKED_REASON}</span>}
              </div>
            )
          })}
        </div>
      ))}

      <GreListsPanel gre={draft} onGre={setDraft} custom={custom} onCustom={setCustom} savedCustom={savedCustom} />

      <h3>Who can be the host</h3>
      <p className="hr-muted">People with these roles appear in the host, appointment and group pickers. Desk logins are never listed.</p>
      {roles.map(role => (
        <label key={role.id} className="hr-check"><input type="checkbox" checked={draft.hostRoles.includes(role.id)} onChange={() => toggleRole(role.id)} /> {role.label}</label>
      ))}

      <h3>Texts</h3>
      <label><span>Consent</span><textarea rows={4} maxLength={2000} value={draft.texts.consent} onChange={event => setDraft({ ...draft, texts: { ...draft.texts, consent: event.target.value } })} /></label>
      <label className="hr-check"><input type="checkbox" checked={draft.waOptIn.show} onChange={event => setDraft({ ...draft, waOptIn: { ...draft.waOptIn, show: event.target.checked } })} /> Show a WhatsApp opt-in tick box on the last step</label>
      <label><span>WhatsApp opt-in text</span><input maxLength={MAX_WA_OPT_IN_LABEL} value={draft.waOptIn.label} onChange={event => setDraft({ ...draft, waOptIn: { ...draft.waOptIn, label: event.target.value } })} /></label>
      <label><span>Clear an abandoned form after (seconds, 0 = never)</span><input type="number" inputMode="numeric" min={0} max={MAX_IDLE_SECONDS} step={1} value={draft.idleSeconds} onChange={event => setDraft({ ...draft, idleSeconds: Math.min(MAX_IDLE_SECONDS, Math.max(0, Math.round(Number(event.target.value)) || 0)) })} /></label>
      <label><span>Done message (use {'{host}'} for the host's name)</span><input maxLength={300} value={draft.texts.doneMessage} onChange={event => setDraft({ ...draft, texts: { ...draft.texts, doneMessage: event.target.value } })} /></label>
    </SectionFrame>
  )
}
