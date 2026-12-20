import { useState } from 'react'
import { Banner } from '../../ui/Banner'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'
import { Panel } from '../../ui/Panel'
import { BUILTIN_TEMPLATES, removeTemplate, sanitizeBookings, type DocTemplate } from '../../../functions/src/crm/bookingSettingsLib'
import { PLACEHOLDERS, fillDocument } from '../../../functions/src/crm/documentLib'
import { TextField, Toggle } from './bookingFields'
import { SectionFrame, useDraft, type SectionProps } from './section'

// Every name a letter may use (built-in bodies also use booking.agreedValue and booking.bookedOn). A name with no value for that letter prints as a blank.
export const PLACEHOLDER_NAMES: string[] = [...new Set([...Object.values(PLACEHOLDERS).flat(), 'booking.agreedValue', 'booking.bookedOn'])]

const SAMPLE: Record<string, string> = {
  'entity.name': 'Sample Developers LLP', 'entity.address': '1 Main Road, Hyderabad', 'project.name': 'Sample Villas', 'customer.name': 'A. Buyer', applicants: 'A. Buyer and B. Buyer',
  'unit.no': 'V-12', 'booking.number': 'SDL/BKG/26-27/0001', date: '05 Dec 2026', 'booking.date': '05 Dec 2026', 'booking.bookedOn': '05 Dec 2026', 'booking.value': 'Rs. 1,20,00,000', 'booking.agreedValue': 'Rs. 1,20,00,000',
  amount: 'Rs. 12,00,000', dueOn: '20 Dec 2026', 'demand.number': 'SDL/DMD/26-27/0001', 'receipt.number': 'SDL/RCT/26-27/0001', 'receipt.mode': 'NEFT', 'receipt.reference': 'UTR123456', 'receipt.date': '06 Dec 2026',
  'receipt.taxable': 'Rs. 11,42,857', 'receipt.cgst': 'Rs. 28,571', 'receipt.sgst': 'Rs. 28,572', 'demand.gst': 'Rs. 60,000',
  'designChange.request': 'Move the kitchen wall', 'possession.date': '01 Mar 2027', 'dlp.endsOn': '01 Mar 2028',
}

// Names in {{ }} that no letter fills in; they would print as blanks, so a typo is worth a warning.
export const unknownPlaceholders = (body: string): string[] =>
  [...new Set([...body.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map(match => match[1]).filter(name => !PLACEHOLDER_NAMES.includes(name)))]

export const previewOf = (body: string): string => fillDocument(body, SAMPLE)

export const newTemplateId = (taken: string[], random: () => number = Math.random): string => {
  for (;;) {
    const id = `tpl-${Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0')}`
    if (!taken.includes(id)) return id
  }
}

export function templateErrors(templates: DocTemplate[]): string[] {
  const errors: string[] = []
  if (templates.some(item => !item.label.trim())) errors.push('Every template needs a name')
  const names = templates.map(item => item.label.trim().toLowerCase()).filter(Boolean)
  if (new Set(names).size !== names.length) errors.push('Template names must be different')
  if (templates.some(item => !item.builtIn && !item.series.trim())) errors.push('Every template needs a number series, for example DOC')
  if (!templates.some(item => !item.hidden)) errors.push('Keep at least one template shown')
  return errors
}

export function DocTemplatesSection({ settings, save, notify }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.bookings.templates)
  const [removing, setRemoving] = useState('')
  const errors = templateErrors(draft)
  const set = (id: string, patch: Partial<DocTemplate>) => setDraft(draft.map(item => (item.id === id ? { ...item, ...patch } : item)))
  const onSave = () => {
    save(current => ({ ...current, bookings: sanitizeBookings({ ...current.bookings, templates: draft }) }))
    notify('Saved')
  }
  const target = draft.find(item => item.id === removing)
  const confirmRemove = () => {
    const result = removeTemplate({ ...settings.bookings, templates: draft }, removing)
    if (result.ok) setDraft(result.settings.templates)
    setRemoving('')
  }
  return (
    <SectionFrame title="Letter templates" hint="The wording of booking confirmations, allotments, demands, receipts and your own letters. Built-in templates can be edited or hidden but not removed; letters already issued keep the wording they were issued with."
      dirty={dirty} errors={errors} onSave={onSave} onReset={() => setDraft(BUILTIN_TEMPLATES.map(item => ({ ...item })))}>
      <Panel title="Placeholders">
        <p className="hr-muted">Write a name in double braces, for example {'{{customer.name}}'}. Under each template, the buttons add a placeholder to the end of its wording.</p>
        <div className="bk-chips">{PLACEHOLDER_NAMES.map(name => <code key={name}>{`{{${name}}}`}</code>)}</div>
      </Panel>
      {draft.map(item => (
        <Panel key={item.id} title={item.label || 'New template'} actions={<>
          {item.builtIn && <Badge tone="mute">Built in</Badge>}
          {item.hidden && <Badge tone="warn">Hidden</Badge>}
          <Button size="sm" onClick={() => set(item.id, { hidden: !item.hidden })}>{item.hidden ? 'Show' : 'Hide'}</Button>
          {!item.builtIn && <Button size="sm" variant="danger" onClick={() => setRemoving(item.id)}>Remove</Button>}
        </>}>
          <div className="cset-grid">
            <TextField label="Name" required value={item.label} maxLength={80} onChange={value => set(item.id, { label: value })} />
            <TextField label="Heading on the letter" value={item.title} maxLength={120} onChange={value => set(item.id, { title: value })} />
            <TextField label="Number series" required={!item.builtIn} value={item.series} maxLength={12} hint="Letters in the document number, for example BKG" onChange={value => set(item.id, { series: value.toUpperCase() })} />
          </div>
          <TextField label="Wording" multiline value={item.body} maxLength={20000} onChange={value => set(item.id, { body: value })} />
          <div className="bk-chips">
            {PLACEHOLDER_NAMES.map(name => <Button key={name} size="sm" onClick={() => set(item.id, { body: `${item.body}{{${name}}}` })}>{name}</Button>)}
          </div>
          <Toggle label="Buyer can see this letter in the customer portal" checked={item.portalVisible} onChange={value => set(item.id, { portalVisible: value })} />
          {unknownPlaceholders(item.body).map(name => <Banner tone="warn" key={name}>Unknown placeholder: {`{{${name}}}`}</Banner>)}
          <h3>Preview with sample values</h3>
          <div className="bk-preview"><strong>{item.title}</strong>{previewOf(item.body).split(/\n{2,}/).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
        </Panel>
      ))}
      <div className="hr-actions"><Button onClick={() => setDraft([...draft, { id: newTemplateId(draft.map(item => item.id)), label: '', title: '', body: '', series: 'DOC', portalVisible: false, builtIn: false, hidden: false }])}>Add template</Button></div>
      {target && <ConfirmDialog title="Remove this template?" body={`"${target.label || 'New template'}" is removed from the list. Letters already issued from it stay as they are.`} confirmLabel="Remove template" destructive onConfirm={confirmRemove} onCancel={() => setRemoving('')} />}
    </SectionFrame>
  )
}
