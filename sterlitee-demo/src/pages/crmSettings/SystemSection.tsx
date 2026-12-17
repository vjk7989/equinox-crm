import { DEFAULT_CRM_BASE_URL, TIME_ZONE, sanitizeScheduling } from '../../../functions/src/crm/schedulingLib'
import { SectionFrame, useDraft, type SectionProps } from './section'

export function SystemSection(props: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(props.settings.system.crmBaseUrl)
  const valid = sanitizeScheduling({ crmBaseUrl: draft }).crmBaseUrl === draft.trim().replace(/\/+$/, '')
  const save = () => {
    const crmBaseUrl = sanitizeScheduling({ crmBaseUrl: draft }).crmBaseUrl
    props.save(current => ({ ...current, system: { crmBaseUrl }, scheduling: { ...current.scheduling, crmBaseUrl } }))
    props.notify('Saved')
  }
  return (
    <SectionFrame title="System" hint="Links used in calendar events. Everything else here is fixed for security." dirty={dirty} errors={valid ? [] : ['The CRM address must be a full https:// address']} onSave={save} onReset={() => setDraft(DEFAULT_CRM_BASE_URL)}>
      <label className="cset-field"><span>CRM address (used in calendar event links)</span><input inputMode="url" autoCapitalize="none" value={draft} onChange={event => setDraft(event.target.value)} /></label>
      <div className="cset-grid">
        <label><span>Time zone (fixed)</span><input value={TIME_ZONE} readOnly /></label>
        <label><span>Owner account (fixed)</span><input value="info@sterlitee.com" readOnly /></label>
      </div>
      <p className="hr-muted">The HR email sender is set in HR Settings.</p>
    </SectionFrame>
  )
}
