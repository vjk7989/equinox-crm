import { DEFAULT_CRM_BASE_URL, TIME_ZONE, sanitizeScheduling } from '../../../functions/src/crm/schedulingLib'
import { DEFAULT_LEAD_VIEWS, DEFAULT_TOTAL_LABEL, DEFAULT_VALIDATION, sanitizeLeadViews, sanitizeSiteMapPath, sanitizeTotalLabel, sanitizeSupport, sanitizeValidation, type LeadViewId } from '../../crm/crmSettings'
import { publishSupportContact } from '../../crm/publicLogin'
import { SectionFrame, useDraft, type SectionProps } from './section'

export function SystemSection(props: SectionProps) {
  const { settings } = props
  const saved = { crmBaseUrl: settings.system.crmBaseUrl, phoneLength: String(settings.validation.phoneLength), countryCode: settings.validation.countryCode, siteMapPath: settings.inventory.siteMapPath, totalLabel: settings.inventory.totalLabel, supportEmail: settings.support.email, supportPhone: settings.support.phone, leadViews: settings.leadViews }
  const { draft, setDraft, dirty } = useDraft(saved)
  const validation = sanitizeValidation({ phoneLength: Number(draft.phoneLength), countryCode: draft.countryCode })
  const support = sanitizeSupport({ email: draft.supportEmail, phone: draft.supportPhone })
  const errors = [
    ...(sanitizeScheduling({ crmBaseUrl: draft.crmBaseUrl }).crmBaseUrl === draft.crmBaseUrl.trim().replace(/\/+$/, '') ? [] : ['The CRM address must be a full https:// address']),
    ...(validation.phoneLength === Number(draft.phoneLength) ? [] : ['Phone length must be a whole number from 7 to 15']),
    ...(validation.countryCode === draft.countryCode.replace(/^\+/, '').trim() ? [] : ['Country code must be 1 to 4 digits']),
    ...(support.email === draft.supportEmail.trim() ? [] : ['Support email is not a valid address']),
    ...(support.phone === draft.supportPhone.trim() ? [] : ['Support phone can only contain digits, spaces, + ( ) -']),
    ...(sanitizeSiteMapPath(draft.siteMapPath) === draft.siteMapPath.trim() ? [] : ['Site map path must be a Storage path such as inventory/sitemap.png']),
  ]
  const save = () => {
    const crmBaseUrl = sanitizeScheduling({ crmBaseUrl: draft.crmBaseUrl }).crmBaseUrl
    props.save(current => ({ ...current, system: { crmBaseUrl }, scheduling: { ...current.scheduling, crmBaseUrl }, validation, leadViews: sanitizeLeadViews(draft.leadViews), inventory: { siteMapPath: sanitizeSiteMapPath(draft.siteMapPath), totalLabel: sanitizeTotalLabel(draft.totalLabel) }, support }))
    props.notify('Saved')
    void publishSupportContact(support.email, support.phone).then(ok => { if (!ok) props.notify("Saved, but the sign-in page support contact couldn't be updated") })
  }
  const reset = () => setDraft({ crmBaseUrl: DEFAULT_CRM_BASE_URL, phoneLength: String(DEFAULT_VALIDATION.phoneLength), countryCode: DEFAULT_VALIDATION.countryCode, siteMapPath: '', totalLabel: DEFAULT_TOTAL_LABEL, supportEmail: '', supportPhone: '', leadViews: DEFAULT_LEAD_VIEWS })
  const view = (id: LeadViewId, change: Partial<{ label: string; visible: boolean; days: number }>) => setDraft({ ...draft, leadViews: { ...draft.leadViews, [id]: { ...draft.leadViews[id], ...change } } })
  return (
    <SectionFrame title="System" hint="Links, phone rules, support contact, lead views and the site map. Everything else here is fixed for security." dirty={dirty} errors={errors} onSave={save} onReset={reset}>
      <label className="cset-field"><span>CRM address (used in calendar event links)</span><input inputMode="url" autoCapitalize="none" value={draft.crmBaseUrl} onChange={event => setDraft({ ...draft, crmBaseUrl: event.target.value })} /></label>
      <div className="cset-grid">
        <label><span>Phone number length</span><input inputMode="numeric" value={draft.phoneLength} onChange={event => setDraft({ ...draft, phoneLength: event.target.value })} /></label>
        <label><span>Country code</span><input inputMode="numeric" value={draft.countryCode} onChange={event => setDraft({ ...draft, countryCode: event.target.value })} /></label>
        <label><span>Support email (shown on the sign-in page)</span><input type="email" autoCapitalize="none" value={draft.supportEmail} onChange={event => setDraft({ ...draft, supportEmail: event.target.value })} /></label>
        <label><span>Support phone (shown on the sign-in page)</span><input inputMode="tel" value={draft.supportPhone} onChange={event => setDraft({ ...draft, supportPhone: event.target.value })} /></label>
      </div>
      <label className="cset-field"><span>Inventory total tile label</span><input maxLength={40} placeholder={DEFAULT_TOTAL_LABEL} value={draft.totalLabel} onChange={event => setDraft({ ...draft, totalLabel: event.target.value })} /></label>
      <label className="cset-field"><span>Inventory site map (Storage path)</span><input autoCapitalize="none" placeholder="inventory/sitemap.png" value={draft.siteMapPath} onChange={event => setDraft({ ...draft, siteMapPath: event.target.value })} /></label>
      <h3>Lead views</h3>
      <div className="cset-grid">
        {(Object.keys(DEFAULT_LEAD_VIEWS) as LeadViewId[]).map(id => (
          <div key={id}>
            <label><span>{DEFAULT_LEAD_VIEWS[id].label}</span><input aria-label={`${DEFAULT_LEAD_VIEWS[id].label} name`} value={draft.leadViews[id].label} onChange={event => view(id, { label: event.target.value })} /></label>
            <label className="hr-check"><input type="checkbox" checked={draft.leadViews[id].visible} onChange={event => view(id, { visible: event.target.checked })} />Shown</label>
            {id === 'neglected' && <label><span>No contact for (days)</span><input type="number" min={1} max={365} aria-label="Neglected after days" value={draft.leadViews[id].days ?? ''} onChange={event => view(id, { days: Number(event.target.value) })} /></label>}
          </div>
        ))}
      </div>
      <div className="cset-grid">
        <label><span>Time zone (fixed)</span><input value={TIME_ZONE} readOnly /></label>
        <label><span>Owner account (fixed)</span><input value="info@sterlitee.com" readOnly /></label>
      </div>
      <p className="hr-muted">The HR email sender is set in HR Settings.</p>
    </SectionFrame>
  )
}
