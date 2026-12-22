import { DEFAULT_PARTNERS, partnerSettings, type KycDocType, type PartnerSettings } from '../../../functions/src/partners/partnerSettingsLib'
import { Button } from '../../ui/Button'
import { SectionFrame, useDraft, type SectionProps } from './section'

type PartnersDraft = Omit<PartnerSettings, 'alertDays' | 'protectionDays'> & { alertDays: string; protectionDays: string }

const draftOf = (settings: PartnerSettings): PartnersDraft => ({ ...settings, alertDays: settings.alertDays.join(', '), protectionDays: String(settings.protectionDays) })
const dayList = (text: string) => text.split(/[\s,]+/).filter(Boolean)
const wholeUpTo = (text: string, most: number) => /^\d+$/.test(text) && Number(text) <= most

export function partnerErrors(draft: PartnersDraft): string[] {
  const errors: string[] = []
  const days = dayList(draft.alertDays)
  if (days.length > 10 || !days.every(day => wholeUpTo(day, 365))) errors.push('Alert days: up to 10 whole numbers from 0 to 365, separated by commas')
  if (!wholeUpTo(draft.protectionDays.trim(), 3650)) errors.push('Protection days: a whole number from 0 to 3650')
  if (draft.kycDocs.some(doc => !doc.label.trim())) errors.push('Every document needs a name')
  return errors
}

export function PartnersSection({ settings, save, notify }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(draftOf(settings.partners))
  const setDoc = (id: string, next: Partial<KycDocType>) => setDraft({ ...draft, kycDocs: draft.kycDocs.map(doc => (doc.id === id ? { ...doc, ...next } : doc)) })
  // Random, never counted: uploaded files keep the id of a removed type and would count for a new one.
  const addDoc = () => setDraft({ ...draft, kycDocs: [...draft.kycDocs, { id: `doc-${crypto.randomUUID().slice(0, 8)}`, label: '', mandatory: false }] })
  const commit = () => {
    const partners = partnerSettings({ ...draft, alertDays: dayList(draft.alertDays).map(Number), protectionDays: Number(draft.protectionDays) })
    save(current => ({ ...current, partners }))
    notify('Saved')
  }
  const check = (key: 'approvalRequired' | 'firstPartnerApproval' | 'maskPortalPhones', label: string) => (
    <label className="hr-check"><input type="checkbox" checked={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.checked })} /> {label}</label>
  )
  return (
    <SectionFrame title="Partners" hint="Channel partners and agencies: approval, documents and customer protection." dirty={dirty} errors={partnerErrors(draft)} onSave={commit} onReset={() => setDraft(draftOf(DEFAULT_PARTNERS))}>
      {check('approvalRequired', 'A new partner needs approval before becoming active')}
      {check('firstPartnerApproval', 'A partner added to a company lead later earns nothing until the change is approved')}
      {check('maskPortalPhones', 'Hide customer phone numbers in the partner portal')}
      <div className="cset-grid">
        <label><span>Alert admins this many days before a document expires</span><input inputMode="numeric" value={draft.alertDays} onChange={event => setDraft({ ...draft, alertDays: event.target.value })} /></label>
        <label><span>Days a customer registration stays protected (0 = no protection)</span><input inputMode="numeric" value={draft.protectionDays} onChange={event => setDraft({ ...draft, protectionDays: event.target.value })} /></label>
      </div>
      <h3>Partner documents (KYC)</h3>
      {draft.kycDocs.map(doc => (
        <div className="cset-grid" key={doc.id}>
          <label><span>Document name</span><input value={doc.label} maxLength={60} onChange={event => setDoc(doc.id, { label: event.target.value })} /></label>
          <label className="hr-check"><input type="checkbox" checked={doc.mandatory} onChange={event => setDoc(doc.id, { mandatory: event.target.checked })} /> Mandatory</label>
          <Button onClick={() => setDraft({ ...draft, kycDocs: draft.kycDocs.filter(item => item.id !== doc.id) })}>Remove</Button>
        </div>
      ))}
      <div><Button onClick={addDoc}>Add document</Button></div>
    </SectionFrame>
  )
}
