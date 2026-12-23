import { useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { isOutdated, releaseKnown, SETTINGS_LOADING, settingsSavable, STALE_SAVE } from '../../release'
import { functions } from '../../firebase'
import { DEFAULT_META_MANAGE, sanitizeMetaManage, type MetaManageSettings } from '../../../functions/src/metaManageDefaults'
import { SectionFrame, useDraft, type SectionProps } from './section'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const isHttps = (value: string) => {
  try {
    return new URL(value.trim()).protocol === 'https:'
  } catch {
    return false
  }
}
const MAX_RUPEES = 10_000_000
const num = (value: string) => (value === '' ? NaN : Number(value))
const shown = (value: number | null) => (value !== null && Number.isFinite(value) ? value : '')
const split = (text: string) => text.split(/[,\n]/).map(item => item.trim()).filter(Boolean)

export function problems(draft: MetaManageSettings): string[] {
  const errors: string[] = []
  const { forms, campaign, guardrails, alerts } = draft
  if (!isHttps(forms.privacyUrl)) errors.push('Privacy policy link must be a valid https:// URL.')
  if (!isHttps(forms.thankYou.websiteUrl)) errors.push('Thank-you website link must be a valid https:// URL.')
  const { lat, lng } = campaign.location
  if ((lat === null) !== (lng === null)) errors.push('Set both latitude and longitude, or leave both empty.')
  if (lat !== null && !(lat >= -90 && lat <= 90)) errors.push('Latitude must be between -90 and 90.')
  if (lng !== null && !(lng >= -180 && lng <= 180)) errors.push('Longitude must be between -180 and 180.')
  if (!(campaign.radiusKm >= 1 && campaign.radiusKm <= 80)) errors.push('Radius must be 1 to 80 km.')
  if (!(campaign.minRadiusKmHousing >= 1 && campaign.minRadiusKmHousing <= 80)) errors.push('Smallest radius for housing ads must be 1 to 80 km.')
  else if (campaign.specialAdCategories.includes('HOUSING') && campaign.radiusKm < campaign.minRadiusKmHousing) errors.push(`Housing ads need a radius of at least ${campaign.minRadiusKmHousing} km.`)
  if (!(campaign.defaultDailyBudget >= 0)) errors.push('Default daily budget must be 0 or more.')
  else if (campaign.defaultDailyBudget > MAX_RUPEES) errors.push('Default daily budget must be at most 10,000,000.')
  if (campaign.defaultDailyBudget > guardrails.hardMaxDailyBudget) errors.push('Default daily budget is above the hard maximum.')
  if (campaign.allowedCtas.length > 0 && !campaign.allowedCtas.includes(campaign.defaultCta)) errors.push('Default button must be one of the allowed buttons.')
  const ranges = [
    ['Approval percentage', guardrails.approvalAbovePct, 1000],
    ['Approval amount', guardrails.approvalAboveRupees, MAX_RUPEES],
    ['Hard maximum daily budget', guardrails.hardMaxDailyBudget, MAX_RUPEES],
    ['Daily spend limit', alerts.dailySpendCap, MAX_RUPEES],
    ['Cost per lead jump', alerts.cplJumpPct, 1000],
    ['Minimum leads', alerts.minLeadsForCpl, 1000],
  ] as const
  for (const [label, value, max] of ranges) {
    if (!(value >= 0)) errors.push(`${label} must be 0 or more.`)
    else if (value > max) errors.push(`${label} must be at most ${max.toLocaleString('en-US')}.`)
  }
  if (alerts.enabled && !(alerts.dailySpendCap > 0)) errors.push('Turn alerts off, or set a daily spend limit above 0.')
  if (!(alerts.cplBaselineDays >= 1 && alerts.cplBaselineDays <= 30)) errors.push('Cost-per-lead baseline must be 1 to 30 days.')
  const badEmail = alerts.notifyEmails.find(email => !EMAIL.test(email))
  if (badEmail) errors.push(`"${badEmail}" is not a valid email.`)
  return errors
}

function ListInput({ label, value, onChange, disabled }: { label: string; value: string[]; onChange: (next: string[]) => void; disabled: boolean }) {
  const [text, setText] = useState(value.join(', '))
  const joined = value.join(', ')
  // Keep what is typed while it parses to the same list; show the saved list after a reset or save.
  const current = split(text).join(', ') === joined ? text : joined
  return (
    <label>{label}
      <input value={current} disabled={disabled} onChange={event => { setText(event.target.value); onChange(split(event.target.value)) }} />
    </label>
  )
}

function NumberField({ label, value, onChange, min, max }: { label: string; value: number; onChange: (next: number) => void; min?: number; max?: number }) {
  return (
    <label>{label}
      <input type="number" inputMode="numeric" min={min} max={max} value={Number.isFinite(value) ? value : ''} onChange={event => onChange(num(event.target.value))} />
    </label>
  )
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return <label className="hr-check"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>
}

export function MetaManageSection({ settings, save, notify, canManageMarketing = false, isAdmin = false }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.metaManage)
  const { forms, campaign, guardrails, alerts } = draft
  const setForms = (changes: Partial<MetaManageSettings['forms']>) => setDraft({ ...draft, forms: { ...forms, ...changes } })
  const setCampaign = (changes: Partial<MetaManageSettings['campaign']>) => setDraft({ ...draft, campaign: { ...campaign, ...changes } })
  const setGuardrails = (changes: Partial<MetaManageSettings['guardrails']>) => setDraft({ ...draft, guardrails: { ...guardrails, ...changes } })
  const setAlerts = (changes: Partial<MetaManageSettings['alerts']>) => setDraft({ ...draft, alerts: { ...alerts, ...changes } })
  const canEdit = canManageMarketing || isAdmin
  const readOnly = !canEdit
  const coord = (value: string) => (value === '' ? null : Number(value))
  const commit = () => {
    if (!canEdit) return
    if (isAdmin) {
      save(current => ({ ...current, metaManage: sanitizeMetaManage(draft) }))
      notify('Saved')
      return
    }
    // The settings document is admin-write; marketing users save forms and campaign defaults through the server.
    const clean = sanitizeMetaManage(draft)
    const send = () => httpsCallable(functions, 'metaManageSave')({ forms: clean.forms, campaign: clean.campaign }).then(() => notify('Saved'))
    if (!settingsSavable()) {
      notify(SETTINGS_LOADING)
      return
    }
    ;(releaseKnown() ? isOutdated().then(stale => (stale ? notify(STALE_SAVE) : send())) : send())
      .catch((error: unknown) => notify(error instanceof Error && error.message ? error.message : 'Could not save. Try again.'))
  }
  const reset = () => {
    if (!canEdit) return
    setDraft(isAdmin ? DEFAULT_META_MANAGE : { ...DEFAULT_META_MANAGE, guardrails: settings.metaManage.guardrails, alerts: settings.metaManage.alerts })
  }
  const hint = readOnly ? 'Read only. Only admins and Meta & WhatsApp managers can change these.' : 'Lead form, campaign, spending and alert settings for managing Meta from the CRM.'
  return (
    <SectionFrame title="Meta management" hint={hint} dirty={dirty && canEdit} errors={problems(draft)} onSave={commit} onReset={reset}>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div>
          <h3>Lead forms</h3>
          <div className="cset-grid">
            <label>Privacy policy link
              <input type="url" value={forms.privacyUrl} onChange={event => setForms({ privacyUrl: event.target.value })} />
            </label>
            <label>Privacy link text
              <input maxLength={60} value={forms.privacyLinkText} onChange={event => setForms({ privacyLinkText: event.target.value })} />
            </label>
            <label>Language (locale)
              <input value={forms.locale} onChange={event => setForms({ locale: event.target.value })} />
            </label>
            <ListInput label="Default questions" value={forms.defaultQuestions} onChange={defaultQuestions => setForms({ defaultQuestions })} disabled={readOnly} />
            <ListInput label="Allowed prefilled fields" value={forms.allowedPrefill} onChange={allowedPrefill => setForms({ allowedPrefill })} disabled={readOnly} />
            <Check label="Ask for WhatsApp opt-in" checked={forms.waOptIn.enabled} onChange={enabled => setForms({ waOptIn: { ...forms.waOptIn, enabled } })} />
            <label>Opt-in question key
              <input value={forms.waOptIn.key} onChange={event => setForms({ waOptIn: { ...forms.waOptIn, key: event.target.value } })} />
            </label>
            <label>Opt-in text
              <input maxLength={200} value={forms.waOptIn.text} onChange={event => setForms({ waOptIn: { ...forms.waOptIn, text: event.target.value } })} />
            </label>
            <Check label="Opt-in is required" checked={forms.waOptIn.required} onChange={required => setForms({ waOptIn: { ...forms.waOptIn, required } })} />
            <label>Thank-you title
              <input maxLength={60} value={forms.thankYou.title} onChange={event => setForms({ thankYou: { ...forms.thankYou, title: event.target.value } })} />
            </label>
            <label>Thank-you message
              <textarea rows={2} maxLength={200} value={forms.thankYou.body} onChange={event => setForms({ thankYou: { ...forms.thankYou, body: event.target.value } })} />
            </label>
            <label>Thank-you button text
              <input maxLength={30} value={forms.thankYou.buttonText} onChange={event => setForms({ thankYou: { ...forms.thankYou, buttonText: event.target.value } })} />
            </label>
            <label>Thank-you website link
              <input type="url" value={forms.thankYou.websiteUrl} onChange={event => setForms({ thankYou: { ...forms.thankYou, websiteUrl: event.target.value } })} />
            </label>
          </div>
        </div>
        <div>
          <h3>Campaign defaults</h3>
          <div className="cset-grid">
            <ListInput label="Special ad categories" value={campaign.specialAdCategories} onChange={specialAdCategories => setCampaign({ specialAdCategories })} disabled={readOnly} />
            <ListInput label="Countries (2-letter codes)" value={campaign.country} onChange={country => setCampaign({ country })} disabled={readOnly} />
            <label>Location name
              <input maxLength={80} value={campaign.location.label} onChange={event => setCampaign({ location: { ...campaign.location, label: event.target.value } })} />
            </label>
            <label>Latitude
              <input type="number" step="any" min={-90} max={90} value={shown(campaign.location.lat)} onChange={event => setCampaign({ location: { ...campaign.location, lat: coord(event.target.value) } })} />
            </label>
            <label>Longitude
              <input type="number" step="any" min={-180} max={180} value={shown(campaign.location.lng)} onChange={event => setCampaign({ location: { ...campaign.location, lng: coord(event.target.value) } })} />
            </label>
            <NumberField label="Radius (km)" min={1} max={80} value={campaign.radiusKm} onChange={radiusKm => setCampaign({ radiusKm })} />
            <NumberField label="Smallest radius for housing ads (km)" min={1} max={80} value={campaign.minRadiusKmHousing} onChange={minRadiusKmHousing => setCampaign({ minRadiusKmHousing })} />
            <NumberField label="Default daily budget (Rs)" min={0} value={campaign.defaultDailyBudget} onChange={defaultDailyBudget => setCampaign({ defaultDailyBudget })} />
            <ListInput label="Allowed buttons" value={campaign.allowedCtas} onChange={allowedCtas => setCampaign({ allowedCtas })} disabled={readOnly} />
            <label>Default button
              <input value={campaign.defaultCta} onChange={event => setCampaign({ defaultCta: event.target.value.trim().toUpperCase() })} />
            </label>
            <Check label="Let Meta choose placements (Advantage+)" checked={campaign.advantagePlacements} onChange={advantagePlacements => setCampaign({ advantagePlacements })} />
          </div>
        </div>
      </fieldset>
      <fieldset disabled={!isAdmin} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div>
          <h3>Spending guardrails</h3>
          <p className="hr-muted">Lowering budgets and pausing never need approval. All changes are logged.{!isAdmin && ' Only admins can change guardrails.'}</p>
          <div className="cset-grid">
            <NumberField label="Approval needed above (% increase)" min={0} max={1000} value={guardrails.approvalAbovePct} onChange={approvalAbovePct => setGuardrails({ approvalAbovePct })} />
            <NumberField label="Approval needed above (Rs per day increase)" min={0} value={guardrails.approvalAboveRupees} onChange={approvalAboveRupees => setGuardrails({ approvalAboveRupees })} />
            <NumberField label="Hard maximum daily budget (Rs)" min={0} value={guardrails.hardMaxDailyBudget} onChange={hardMaxDailyBudget => setGuardrails({ hardMaxDailyBudget })} />
            <Check label="Publishing a campaign always needs approval" checked={guardrails.publishAlwaysNeedsApproval} onChange={publishAlwaysNeedsApproval => setGuardrails({ publishAlwaysNeedsApproval })} />
            <ListInput label="Roles allowed to change campaigns (empty = marketing roles)" value={guardrails.allowedRoles} onChange={allowedRoles => setGuardrails({ allowedRoles })} disabled={!isAdmin} />
          </div>
        </div>
        <div>
          <h3>Spend alerts</h3>
          <div className="cset-grid">
            <Check label="Send spend alerts" checked={alerts.enabled} onChange={enabled => setAlerts({ enabled })} />
            <NumberField label="Daily spend limit (Rs)" min={0} value={alerts.dailySpendCap} onChange={dailySpendCap => setAlerts({ dailySpendCap })} />
            <NumberField label="Cost per lead jump (%)" min={0} max={1000} value={alerts.cplJumpPct} onChange={cplJumpPct => setAlerts({ cplJumpPct })} />
            <NumberField label="Baseline (days)" min={1} max={30} value={alerts.cplBaselineDays} onChange={cplBaselineDays => setAlerts({ cplBaselineDays })} />
            <NumberField label="Minimum leads before judging cost per lead" min={0} value={alerts.minLeadsForCpl} onChange={minLeadsForCpl => setAlerts({ minLeadsForCpl })} />
            <Check label="Pause campaigns automatically at the daily limit" checked={alerts.autoPauseOnCap} onChange={autoPauseOnCap => setAlerts({ autoPauseOnCap })} />
            <Check label="Pause campaigns automatically on a cost per lead jump" checked={alerts.autoPauseOnCplJump} onChange={autoPauseOnCplJump => setAlerts({ autoPauseOnCplJump })} />
            <ListInput label="Notify roles" value={alerts.notifyRoles} onChange={notifyRoles => setAlerts({ notifyRoles })} disabled={!isAdmin} />
            <ListInput label="Notify emails" value={alerts.notifyEmails} onChange={notifyEmails => setAlerts({ notifyEmails })} disabled={!isAdmin} />
          </div>
        </div>
      </fieldset>
    </SectionFrame>
  )
}
