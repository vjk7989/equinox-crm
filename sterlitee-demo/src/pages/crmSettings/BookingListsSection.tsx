import { useState, type ReactNode } from 'react'
import { Tabs } from '../../ui/Tabs'
import type { ConfigItem, KycDocItem, Lists, ServiceCategoryItem, ServiceStatusItem, WarrantyItem, ChargeTypeItem } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'
import { Toggle } from './bookingFields'
import { useListsSection } from './ListSections'
import { SectionFrame, type SectionProps } from './section'

const plain = (id: string): ConfigItem => ({ id, label: '', active: true })
// Typed text that is not a whole number stays in the draft as typed (so the field shows it and Save is blocked) rather than turning into 0.
const whole = (raw: string): number => (/^\d+$/.test(raw.trim()) ? Number(raw) : (raw as unknown as number))
const isWhole = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 1

type GroupId = 'buyers' | 'charges' | 'after-sales' | 'company'
const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'buyers', label: 'Buyers and KYC' }, { id: 'charges', label: 'Charges and agreements' }, { id: 'after-sales', label: 'After sales' }, { id: 'company', label: 'Companies and projects' },
]
const NAMES = ['buyerTypes', 'kycDocs', 'agreementStatuses', 'chargeTypes', 'loanSteps', 'registrationSteps', 'handoverItems', 'warranties', 'serviceCategories', 'serviceStatuses', 'entityKinds', 'projectTypes'] as const

export function BookingListsSection(props: SectionProps) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, [...NAMES])
  const [group, setGroup] = useState<GroupId>('buyers')
  const items = <TKey extends (typeof NAMES)[number]>(name: TKey) => (draft[name] ?? []) as Lists[TKey]
  const put = (name: (typeof NAMES)[number]) => (next: unknown[]) => setDraft({ ...draft, [name]: next })
  const buyerTypes = (draft.buyerTypes ?? []).filter(item => item.active)
  const titles: Record<(typeof NAMES)[number], string> = {
    buyerTypes: 'Buyer types', kycDocs: 'KYC documents', agreementStatuses: 'Agreement steps', chargeTypes: 'Charge types', loanSteps: 'Loan steps', registrationSteps: 'Registration steps',
    handoverItems: 'Handover checklist', warranties: 'Warranties', serviceCategories: 'Service categories', serviceStatuses: 'Service statuses', entityKinds: 'Company kinds', projectTypes: 'Project types',
  }
  const errors = [
    ...NAMES.flatMap(name => listErrors(titles[name], items(name) as ConfigItem[])),
    ...(items('warranties').some(item => !isWhole(item.months)) ? [`${titles.warranties}: months must be a whole number, 1 or more`] : []),
    ...(items('serviceCategories').some(item => !isWhole(item.slaHours)) ? [`${titles.serviceCategories}: reply-within hours must be a whole number, 1 or more`] : []),
  ]
  const section = (name: (typeof NAMES)[number], body: ReactNode) => <div key={name}><h3>{titles[name]}</h3>{body}</div>
  return (
    <SectionFrame title="Booking lists" hint="Every choice list used by bookings, KYC, agreements, handover and service. Built-in items can be renamed or hidden but not removed; items you add can be removed."
      dirty={dirty} errors={[...new Set(errors)]} onSave={save} onReset={reset}>
      <Tabs label="List groups" tabs={GROUPS} active={group} onChange={setGroup} />
      {group === 'buyers' && <>
        {section('buyerTypes', <ListEditor items={items('buyerTypes')} noun="Buyer type" blank={plain} onChange={put('buyerTypes')} />)}
        {section('kycDocs', (
          <ListEditor items={items('kycDocs') as KycDocItem[]} noun="Document" blank={id => ({ ...plain(id), mandatory: false, buyerTypes: [] })} onChange={put('kycDocs')}
            extra={(item, update) => (
              <>
                <Toggle label="Mandatory" checked={item.mandatory} onChange={value => update({ mandatory: value })} />
                <fieldset className="bk-inline-group"><legend>Asked of ({item.buyerTypes.length ? 'these buyer types' : 'every buyer type'})</legend>
                  {buyerTypes.map(type => <Toggle key={type.id} label={type.label} checked={item.buyerTypes.includes(type.id)} onChange={on => update({ buyerTypes: on ? [...item.buyerTypes, type.id] : item.buyerTypes.filter(id => id !== type.id) })} />)}
                </fieldset>
              </>
            )} />
        ))}
      </>}
      {group === 'charges' && <>
        {section('agreementStatuses', <ListEditor items={items('agreementStatuses')} noun="Step" blank={plain} onChange={put('agreementStatuses')} />)}
        {section('chargeTypes', <ListEditor items={items('chargeTypes') as ChargeTypeItem[]} noun="Charge" blank={id => ({ ...plain(id), taxable: false })} onChange={put('chargeTypes')} extra={(item, update) => <Toggle label="Taxable (GST)" checked={item.taxable} onChange={value => update({ taxable: value })} />} />)}
        {section('loanSteps', <ListEditor items={items('loanSteps')} noun="Step" blank={plain} onChange={put('loanSteps')} />)}
        {section('registrationSteps', <ListEditor items={items('registrationSteps')} noun="Step" blank={plain} onChange={put('registrationSteps')} />)}
      </>}
      {group === 'after-sales' && <>
        {section('handoverItems', <ListEditor items={items('handoverItems')} noun="Item" blank={plain} onChange={put('handoverItems')} />)}
        {section('warranties', (
          <ListEditor items={items('warranties') as WarrantyItem[]} noun="Warranty" blank={id => ({ ...plain(id), months: 12 })} onChange={put('warranties')}
            extra={(item, update) => <label className="bk-num">Months<input inputMode="numeric" value={item.months} onChange={event => update({ months: whole(event.target.value) })} /></label>} />
        ))}
        {section('serviceCategories', (
          <ListEditor items={items('serviceCategories') as ServiceCategoryItem[]} noun="Category" blank={id => ({ ...plain(id), slaHours: 48, kind: 'complaint', escalateTo: '' })} onChange={put('serviceCategories')}
            extra={(item, update) => (
              <>
                <label className="bk-num">Reply within (hours)<input inputMode="numeric" value={item.slaHours} onChange={event => update({ slaHours: whole(event.target.value) })} /></label>
                <select aria-label="Kind" value={item.kind} onChange={event => update({ kind: event.target.value === 'defect' ? 'defect' : 'complaint' })}><option value="complaint">Complaint</option><option value="defect">Defect</option></select>
                <select aria-label="Escalate to" value={item.escalateTo} onChange={event => update({ escalateTo: event.target.value })}>
                  <option value="">Escalate to admins</option>
                  {props.roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
                  {item.escalateTo && !props.roles.some(role => role.id === item.escalateTo) && <option value={item.escalateTo}>{item.escalateTo}</option>}
                </select>
              </>
            )} />
        ))}
        {section('serviceStatuses', <ListEditor items={items('serviceStatuses') as ServiceStatusItem[]} noun="Status" blank={id => ({ ...plain(id), closed: false })} onChange={put('serviceStatuses')} extra={(item, update) => <Toggle label="Counts as closed" checked={item.closed} onChange={value => update({ closed: value })} />} />)}
      </>}
      {group === 'company' && <>
        {section('entityKinds', <ListEditor items={items('entityKinds')} noun="Kind" blank={plain} onChange={put('entityKinds')} />)}
        {section('projectTypes', <ListEditor items={items('projectTypes')} noun="Type" blank={plain} onChange={put('projectTypes')} />)}
      </>}
    </SectionFrame>
  )
}
