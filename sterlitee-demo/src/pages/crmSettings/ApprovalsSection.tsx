import { useEffect, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { APPROVAL_TYPES, DEFAULT_APPROVALS, FINANCE_APPROVAL_TYPES, sanitizeApprovals, type ApprovalSettings, type ApprovalType, type Approver } from '../../../functions/src/crm/approvalsLib'
import { sanitizeProcSettings, type Item } from '../../../functions/src/procurement/procLib'
import { APPROVAL_LABELS } from '../../crm/approvalsClient'
import { functions } from '../../firebase'
import { validEmail } from '../../data/util'
import { paiseToRupees, rupeesToPaise } from './financeSettingsForm'
import { SectionFrame, useDraft, type SectionProps } from './section'

type StepDraft = { kind: 'role' | 'person'; value: string }
const BAND_NAMES = ['projectId', 'entityId', 'categoryId'] as const
type BandName = (typeof BAND_NAMES)[number]
type BandDraft = { upTo: string; steps: StepDraft[] } & Partial<Record<BandName, string>>
export type Draft = {
  chains: Record<ApprovalType, BandDraft[]>
  limits: { role: string; amount: string; unlimited: boolean }[]
  selfApprove: boolean
  adminOverride: boolean
}

// Finance bands are stored in paise but typed in rupees; discount bands are rupees both ways.
const isMoney = (type: ApprovalType) => FINANCE_APPROVAL_TYPES.includes(type)
const amountText = (type: ApprovalType, upTo: number | null) => (upTo === null ? '' : isMoney(type) ? paiseToRupees(upTo) : String(upTo))
const upToValue = (type: ApprovalType, text: string): number | null => (text.trim() === '' ? null : isMoney(type) ? rupeesToPaise(text) ?? NaN : Number(text))

const stepOf = (approver: Approver): StepDraft => (approver.kind === 'person' ? { kind: 'person', value: approver.email } : { kind: 'role', value: approver.role })

// Only the names a band actually has, so a band without them saves back as it was.
const namesOf = (band: Partial<Record<BandName, string>>) => Object.fromEntries(BAND_NAMES.filter(key => band[key]).map(key => [key, band[key] as string]))

// Every role the admin has, plus any role that already has a stored limit, so nothing is hidden.
export function draftOf(settings: ApprovalSettings, roleIds: string[]): Draft {
  const roles = [...new Set([...roleIds, ...Object.keys(settings.discountLimits)])]
  return {
    chains: Object.fromEntries(APPROVAL_TYPES.map(type => [type, settings.chains[type].map(band => ({ upTo: amountText(type, band.upTo), steps: band.steps.map(stepOf), ...namesOf(band) }))])) as Draft['chains'],
    limits: roles.map(role => {
      const limit = Object.prototype.hasOwnProperty.call(settings.discountLimits, role) ? settings.discountLimits[role] : 0
      return { role, amount: limit === null ? '' : String(limit), unlimited: limit === null }
    }),
    selfApprove: settings.selfApprove,
    adminOverride: settings.adminOverride,
  }
}

const moneyOk = (value: string) => rupeesToPaise(value) !== null
const amountOk = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0

// roleIds, when given, are the roles that exist now; a role step naming any other role is an error.
export function draftErrors(draft: Draft, roleIds?: string[]): string[] {
  const errors: string[] = []
  for (const type of APPROVAL_TYPES) {
    const bands = draft.chains[type]
    const name = APPROVAL_LABELS[type]
    if (!bands.length) errors.push(`${name}: add at least one approval band`)
    // Bands compete only with bands naming the same project, company and category.
    const scope = (band: BandDraft) => JSON.stringify(BAND_NAMES.map(key => band[key] ?? ''))
    const open = bands.filter(band => band.upTo.trim() === '').map(scope)
    if (new Set(open).size !== open.length) errors.push(`${name}: only one band can have no upper amount`)
    const valid = (value: string) => (isMoney(type) ? moneyOk(value) : amountOk(value))
    const limits = bands.filter(band => band.upTo.trim() !== '' && valid(band.upTo)).map(band => `${upToValue(type, band.upTo)} ${scope(band)}`)
    if (new Set(limits).size !== limits.length) errors.push(`${name}: two bands have the same upper amount`)
    bands.forEach((band, index) => {
      if (band.upTo.trim() !== '' && !valid(band.upTo)) errors.push(`${name}, band ${index + 1}: the upper amount must be ${isMoney(type) ? 'an amount in rupees (at most two decimals)' : 'a number'}, zero or more`)
      if (!band.steps.length) errors.push(`${name}, band ${index + 1}: add at least one approver`)
      for (const step of band.steps) {
        if (!step.value.trim()) errors.push(`${name}, band ${index + 1}: choose ${step.kind === 'role' ? 'a role' : 'an email'} for every step`)
        else if (step.kind === 'role' && roleIds && !roleIds.includes(step.value.trim())) errors.push(`${name}, band ${index + 1}: Choose an existing role ("${step.value.trim()}" was removed)`)
        else if (step.kind === 'person' && !validEmail(step.value.trim())) errors.push(`${name}, band ${index + 1}: "${step.value.trim()}" is not an email address`)
      }
    })
  }
  for (const limit of draft.limits) if (!limit.unlimited && !amountOk(limit.amount)) errors.push(`Discount limit for ${limit.role}: enter an amount, zero or more`)
  return [...new Set(errors)]
}

export function settingsOf(draft: Draft): ApprovalSettings {
  return sanitizeApprovals({
    chains: Object.fromEntries(APPROVAL_TYPES.map(type => [type, draft.chains[type].map(band => ({
      upTo: upToValue(type, band.upTo),
      ...namesOf(band),
      steps: band.steps.map(step => (step.kind === 'person' ? { kind: 'person', email: step.value.trim() } : { kind: 'role', role: step.value.trim() })),
    }))])),
    discountLimits: Object.fromEntries(draft.limits.map(limit => [limit.role, limit.unlimited ? null : Number(limit.amount)])),
    selfApprove: draft.selfApprove,
    adminOverride: draft.adminOverride,
  })
}

export function ApprovalsSection({ settings, save, notify, roles }: SectionProps) {
  const roleIds = roles.map(role => role.id)
  const { draft, setDraft, dirty } = useDraft(draftOf(settings.approvals, roleIds))
  const errors = draftErrors(draft, roleIds)
  const roleName = (id: string) => roles.find(role => role.id === id)?.label ?? id
  const setBands = (type: ApprovalType, bands: BandDraft[]) => setDraft({ ...draft, chains: { ...draft.chains, [type]: bands } })
  const setBand = (type: ApprovalType, index: number, band: BandDraft) => setBands(type, draft.chains[type].map((item, i) => (i === index ? band : item)))
  // Purchase categories live in the procurement settings, which only the server reads; the built-in list shows until they arrive.
  const [categories, setCategories] = useState<Item[]>(() => sanitizeProcSettings({}).categories)
  useEffect(() => {
    httpsCallable<{ kind: string }, { settings: { categories: Item[] } }>(functions, 'procList')({ kind: 'item' })
      .then(response => setCategories(response.data.settings.categories)).catch(() => {})
  }, [])
  const choices: [BandName, string, { id: string; label: string }[]][] = [
    ['projectId', 'Project', settings.lists?.projects ?? []],
    ['entityId', 'Company', (settings.entities ?? []).map(entity => ({ id: entity.id, label: entity.name }))],
    ['categoryId', 'Category', categories],
  ]
  // What the server falls back to; it is the admin for some types only.
  const builtIn = (type: ApprovalType) => DEFAULT_APPROVALS.chains[type].map((band, index, all) =>
    `${band.upTo !== null ? `up to ${isMoney(type) ? '₹' : ''}${amountText(type, band.upTo)}, ` : all.length > 1 ? 'above that, ' : ''}${band.steps.map(step => (step.kind === 'person' ? step.email : roleName(step.role))).join(' then ')}`).join('; ')
  return (
    <SectionFrame
      title="Approvals"
      hint="Who approves a discount, a restriction lift or an owner change, and how much each role can give without asking. Bands are matched by amount, lowest first. A band for a project, company or category comes before one for any."
      dirty={dirty} errors={errors}
      onSave={() => { save(current => ({ ...current, approvals: settingsOf(draft) })); notify('Saved') }}
      onReset={() => setDraft(draftOf(DEFAULT_APPROVALS, roleIds))}
    >
      {APPROVAL_TYPES.map(type => (
        <div key={type}>
          <h3>{APPROVAL_LABELS[type]}</h3>
          {type === 'vendor-kyc' && <p className="hr-muted">Only admins and buyers can approve these.</p>}
          {draft.chains[type].map((band, index) => (
            <div key={index} className="cset-grid">
              <label><span>Up to amount (₹), blank for no upper limit</span><input inputMode="decimal" value={band.upTo} onChange={event => setBand(type, index, { ...band, upTo: event.target.value })} /></label>
              {choices.map(([key, label, options]) => (
                <label key={key}><span>{label}</span><select value={band[key] ?? ''} onChange={event => setBand(type, index, { ...band, [key]: event.target.value })}>
                  <option value="">Any</option>
                  {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                  {band[key] && !options.some(option => option.id === band[key]) && <option value={band[key]}>{band[key]}</option>}
                </select></label>
              ))}
              <div>
                <span>Approvers, in order</span>
                {band.steps.map((step, stepIndex) => {
                  const setStep = (next: StepDraft) => setBand(type, index, { ...band, steps: band.steps.map((item, i) => (i === stepIndex ? next : item)) })
                  return (
                    <div key={stepIndex} className="row">
                      <select aria-label="Approver type" value={step.kind} onChange={event => setStep({ kind: event.target.value as StepDraft['kind'], value: '' })}><option value="role">Anyone with a role</option><option value="person">A named person</option></select>
                      {step.kind === 'role'
                        ? <select aria-label="Role" value={step.value} onChange={event => setStep({ ...step, value: event.target.value })}><option value="">Choose…</option>{[...roles.map(role => role.id), ...(step.value && !roleIds.includes(step.value) ? [step.value] : [])].map(id => <option key={id} value={id}>{roleIds.includes(id) ? roleName(id) : `${id} (role removed)`}</option>)}</select>
                        : <input aria-label="Email" type="email" value={step.value} placeholder="name@company.com" onChange={event => setStep({ ...step, value: event.target.value })} />}
                      <button type="button" className="btn" onClick={() => setBand(type, index, { ...band, steps: band.steps.filter((_, i) => i !== stepIndex) })}>Remove</button>
                    </div>
                  )
                })}
                <button type="button" className="btn" onClick={() => setBand(type, index, { ...band, steps: [...band.steps, { kind: 'role', value: '' }] })}>Add approver</button>
              </div>
              <button type="button" className="btn" onClick={() => setBands(type, draft.chains[type].filter((_, i) => i !== index))}>Remove band</button>
            </div>
          ))}
          <button type="button" className="btn" onClick={() => setBands(type, [...draft.chains[type], { upTo: '', steps: [] }])}>Add band</button>
          {draft.chains[type].length > 0 && draft.chains[type].every(band => BAND_NAMES.some(key => band[key])) && <p>Anything these bands do not match goes to the built-in approvers: {builtIn(type)}.</p>}
        </div>
      ))}
      <h3>Discount each role can give without approval</h3>
      <p className="hr-muted">Above this amount a discount goes through the chain above. Default: executive ₹0, manager ₹50,000, admin unlimited. A role not listed here has ₹0.</p>
      <div className="cset-grid">
        {draft.limits.map((limit, index) => {
          const set = (next: Draft['limits'][number]) => setDraft({ ...draft, limits: draft.limits.map((item, i) => (i === index ? next : item)) })
          return (
            <label key={limit.role}><span>{roleName(limit.role)} (₹)</span>
              <input inputMode="numeric" disabled={limit.unlimited} value={limit.amount} onChange={event => set({ ...limit, amount: event.target.value })} />
              <span><input type="checkbox" checked={limit.unlimited} onChange={event => set({ ...limit, unlimited: event.target.checked, amount: event.target.checked ? '' : '0' })} /> Unlimited</span>
            </label>
          )
        })}
      </div>
      <h3>Who can decide</h3>
      <label><input type="checkbox" checked={draft.selfApprove} onChange={event => setDraft({ ...draft, selfApprove: event.target.checked })} /> People may approve their own requests (default: off)</label>
      <label><input type="checkbox" checked={draft.adminOverride} onChange={event => setDraft({ ...draft, adminOverride: event.target.checked })} /> An admin may decide any step, including their own request (default: on)</label>
    </SectionFrame>
  )
}
