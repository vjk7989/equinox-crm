import type { CommissionBasis, CommissionKind } from '../../../functions/src/crm/commissionLib'
import { sanitizeCommission } from '../../../functions/src/crm/commissionLib'
import { ANY, draftErrors, draftOf, newRule, settingsOf, sharedScope, specificity, type RuleDraft, type SlabDraft } from './commissionForm'
import { SectionFrame, useDraft, type SectionProps } from './section'

const KIND_LABELS: Record<CommissionKind, string> = { percent: 'A percentage', flat: 'A flat amount', slab: 'Slabs by villa count in the year' }
const BASIS_LABELS: Record<CommissionBasis, string> = { agreement: 'Agreement value', receipts: 'Receipts so far (including buyer-deducted TDS)' }
const swap = <TItem,>(list: TItem[], index: number, next: TItem): TItem[] => list.map((item, i) => (i === index ? next : item))

function Pick({ label, value, options, anyLabel, onChange }: { label: string; value: string; options: { id: string; label: string }[]; anyLabel: string; onChange: (value: string) => void }) {
  const known = value === ANY || options.some(option => option.id === value)
  return (
    <label><span>{label}</span>
      <select value={value} onChange={event => onChange(event.target.value)}>
        <option value={ANY}>{anyLabel}</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        {!known && <option value={value}>{value}</option>}
      </select>
    </label>
  )
}

export function CommissionSection({ settings, save, notify }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(draftOf(settings.commission))
  const errors = draftErrors(draft)
  const partners = settings.lists.channelPartners.filter(item => item.active)
  const projects = settings.lists.projects.filter(item => item.active)
  const setRule = (index: number, next: RuleDraft) => setDraft({ ...draft, rules: swap(draft.rules, index, next) })
  const setSlab = (rule: RuleDraft, index: number, at: number, next: SlabDraft) => setRule(index, { ...rule, slabs: swap(rule.slabs, at, next) })
  const warnings = sharedScope(draft)
  return (
    <SectionFrame
      title="Commission"
      hint="What channel partners earn on a booking. The most specific active rule wins: partner and project, then partner, then project, then any. Confirm rates with your CA before paying."
      dirty={dirty} errors={errors}
      onSave={() => { save(current => ({ ...current, commission: settingsOf(draft) })); notify('Saved') }}
      onReset={() => setDraft(draftOf(sanitizeCommission(undefined)))}
    >
      <h3>Rules</h3>
      {draft.rules.length === 0 && <p className="hr-muted">Add a rule to start paying commission</p>}
      {draft.rules.map((rule, index) => {
        const set = (next: Partial<RuleDraft>) => setRule(index, { ...rule, ...next })
        const hint = specificity(rule)
        return (
          <div key={rule.id} className={rule.active ? '' : 'hr-muted'}>
            <p><strong>Rule {index + 1}</strong>: {hint.text}{rule.active ? '' : ' (archived)'}</p>
            <div className="cset-grid">
              <Pick label="Partner" value={rule.partnerId} options={partners} anyLabel="Any partner" onChange={partnerId => set({ partnerId })} />
              <Pick label="Project" value={rule.projectId} options={projects} anyLabel="Any project" onChange={projectId => set({ projectId })} />
              <label><span>Paid on</span>
                <select value={rule.basis} onChange={event => set({ basis: event.target.value as CommissionBasis })}>
                  {(Object.keys(BASIS_LABELS) as CommissionBasis[]).map(basis => <option key={basis} value={basis}>{BASIS_LABELS[basis]}</option>)}
                </select>
              </label>
              <label><span>Commission is</span>
                <select value={rule.kind} onChange={event => set({ kind: event.target.value as CommissionKind })}>
                  {(Object.keys(KIND_LABELS) as CommissionKind[]).map(kind => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
                </select>
              </label>
              {rule.kind === 'percent' && <label><span>Rate (%)</span><input inputMode="decimal" value={rule.rate} onChange={event => set({ rate: event.target.value })} /></label>}
              {rule.kind === 'percent' && <label><span>ATS part rate (%), if different</span><input inputMode="decimal" value={rule.atsRate ?? ''} onChange={event => set({ atsRate: event.target.value })} /></label>}
              {rule.kind === 'percent' && <label><span>ATB part rate (%), if different</span><input inputMode="decimal" value={rule.atbRate ?? ''} onChange={event => set({ atbRate: event.target.value })} /></label>}
              {rule.kind === 'flat' && <label><span>Amount per booking (₹)</span><input inputMode="decimal" value={rule.flat} onChange={event => set({ flat: event.target.value })} /></label>}
              <button type="button" className="btn" onClick={() => set({ active: !rule.active })}>{rule.active ? 'Archive' : 'Restore'}</button>
            </div>
            {rule.kind === 'slab' && (
              <div>
                <p className="hr-muted">The slab with the highest "from villa" that the partner has reached this year applies. A villa count below the first slab earns nothing.</p>
                {rule.slabs.map((slab, at) => (
                  <div key={at} className="cset-grid">
                    <label><span>From villa number</span><input inputMode="numeric" value={slab.fromCount} onChange={event => setSlab(rule, index, at, { ...slab, fromCount: event.target.value })} /></label>
                    <label><span>Pays</span>
                      <select value={slab.by} onChange={event => setSlab(rule, index, at, { ...slab, by: event.target.value as SlabDraft['by'], value: '' })}><option value="rate">A percentage</option><option value="flat">A flat amount</option></select>
                    </label>
                    <label><span>{slab.by === 'rate' ? 'Rate (%)' : 'Amount (₹)'}</span><input inputMode="decimal" value={slab.value} onChange={event => setSlab(rule, index, at, { ...slab, value: event.target.value })} /></label>
                    <button type="button" className="btn" onClick={() => setRule(index, { ...rule, slabs: rule.slabs.filter((_, i) => i !== at) })}>Remove slab</button>
                  </div>
                ))}
                <button type="button" className="btn" onClick={() => setRule(index, { ...rule, slabs: [...rule.slabs, { fromCount: String(rule.slabs.length + 1), by: 'rate', value: '' }] })}>Add slab</button>
              </div>
            )}
          </div>
        )
      })}
      {warnings.map(text => <p key={text} className="hr-muted">{text}</p>)}
      <button type="button" className="btn" onClick={() => setDraft({ ...draft, rules: [...draft.rules, newRule(draft.rules)] })}>Add rule</button>

      <h3>When commission can be paid</h3>
      <p className="hr-muted">Commission accrues when the booking is confirmed. It is payable only once every condition switched on below holds.</p>
      {([['agreementSigned', 'Agreement signed'], ['kycValid', "Partner's KYC is valid"], ['invoiceReceived', "Partner's invoice is received"]] as const).map(([key, label]) => (
        <label className="hr-check" key={key}><input type="checkbox" checked={draft.eligibility[key]} onChange={event => setDraft({ ...draft, eligibility: { ...draft.eligibility, [key]: event.target.checked } })} /> {label}</label>
      ))}

      <h3>If a booking is cancelled</h3>
      <label className="hr-check"><input type="checkbox" checked={draft.clawback.enabled} onChange={event => setDraft({ ...draft, clawback: { ...draft.clawback, enabled: event.target.checked } })} /> Take back commission already paid (default: on). Unpaid commission is always cancelled.</label>
      {draft.clawback.enabled && (
        <div className="cset-grid">
          <label><span>How much is taken back</span>
            <select value={draft.clawback.mode} onChange={event => setDraft({ ...draft, clawback: { ...draft.clawback, mode: event.target.value as 'full' | 'percent', rate: event.target.value === 'full' ? '100' : draft.clawback.rate } })}>
              <option value="full">All of what was paid</option><option value="percent">A share of what was paid</option>
            </select>
          </label>
          {draft.clawback.mode === 'percent' && <label><span>Share taken back (%)</span><input inputMode="decimal" value={draft.clawback.rate} onChange={event => setDraft({ ...draft, clawback: { ...draft.clawback, rate: event.target.value } })} /></label>}
        </div>
      )}
      <p className="hr-muted">Whatever is taken back is deducted from the partner's next payout and carried forward if it is more than that payout.</p>
    </SectionFrame>
  )
}
