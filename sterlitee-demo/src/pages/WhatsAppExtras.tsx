import { Plus, Trash2 } from 'lucide-react'
import { Banner } from '../ui/Banner'
import { Button, IconButton } from '../ui/Button'
import { Field } from '../ui/Field'
import { Select } from '../ui/Select'
import { buttonRuleError, MAX_BUTTONS, MAX_FOOTER, MAX_HEADER_TEXT, MAX_LINK_BUTTONS, MAX_PHONE_BUTTONS, MAX_QUICK_REPLIES, type TemplateButton, type TemplateHeader, type TemplateInput } from '../crm/templates'

export type BotStep = { id: string; title: string }

const HEADER_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'None' }, { value: 'text', label: 'Text' }, { value: 'image', label: 'Image' }, { value: 'document', label: 'Document' }, { value: 'video', label: 'Video' }, { value: 'location', label: 'Location' },
]
const BUTTON_TYPES: { value: string; label: string }[] = [{ value: 'quick_reply', label: 'Quick reply' }, { value: 'url', label: 'Link' }, { value: 'phone', label: 'Phone' }]
const BLANK_BUTTON: TemplateButton = { type: 'quick_reply', label: '', value: '' }
const MENU = { value: '', label: 'Main menu' }

type Props = {
  input: TemplateInput
  errors: Record<string, string>
  readOnly: boolean
  botSteps: BotStep[]
  onChange: (changes: Partial<TemplateInput>) => void
}

// Header, footer, buttons and sample values of a WhatsApp template. A quick reply opens the bot step chosen here.
export function WhatsAppExtras({ input, errors, readOnly, botSteps, onChange }: Props) {
  const buttons = input.buttons ?? []
  const header = input.header
  const setButton = (index: number, changes: Partial<TemplateButton>) => onChange({ buttons: buttons.map((button, at) => (at === index ? { ...button, ...changes } : button)) })
  const stepOptions = (current: string) => [MENU, ...botSteps.map(step => ({ value: step.id, label: step.title })), ...(current && !botSteps.some(step => step.id === current) ? [{ value: current, label: `${current} (not in the bot)` }] : [])]
  const buttonError = errors.buttons || buttonRuleError(buttons)
  return (
    <div className="wa-section">
      <h4>Header, footer and buttons (optional)</h4>
      <div className="two-col">
        <Select label="Header" disabled={readOnly} value={header?.type ?? ''} options={HEADER_OPTIONS} onChange={value => onChange({ header: value ? { type: value as TemplateHeader['type'] } : undefined })} />
        {header?.type === 'text' && <Field label={`Header text (${(header.text ?? '').length}/${MAX_HEADER_TEXT})`} error={errors.header}><input disabled={readOnly} value={header.text ?? ''} onChange={event => onChange({ header: { type: 'text', text: event.target.value } })} /></Field>}
        {header && header.type !== 'text' && header.type !== 'location' && <Field label="Media link (https)" error={errors.header}><input disabled={readOnly} value={header.mediaUrl ?? ''} onChange={event => onChange({ header: { type: header.type, mediaUrl: event.target.value } })} /></Field>}
      </div>
      {header?.type === 'location' && <Banner tone="info">The location comes from the experience centre in the WhatsApp bot settings.</Banner>}
      {header?.type === 'video' && <Banner tone="warn">Video headers cannot be submitted to Meta from the CRM yet.</Banner>}
      <Field label={`Footer (${(input.footer ?? '').length}/${MAX_FOOTER})`} error={errors.footer} hint="Static text only. Meta allows no variables here."><input disabled={readOnly} value={input.footer ?? ''} onChange={event => onChange({ footer: event.target.value || undefined })} /></Field>
      <div className="in">
        <span>Buttons: up to {MAX_QUICK_REPLIES} quick replies, {MAX_LINK_BUTTONS} links and {MAX_PHONE_BUTTONS} phone ({MAX_BUTTONS} in all)</span>
        {buttons.map((button, index) => (
          <div className="wa-btn-row" key={index}>
            <Select label={`Button ${index + 1} type`} hideLabel compact disabled={readOnly} value={button.type} options={BUTTON_TYPES} onChange={value => setButton(index, { type: value as TemplateButton['type'], value: '' })} />
            <input aria-label={`Button ${index + 1} label`} placeholder="Label" disabled={readOnly} value={button.label} onChange={event => setButton(index, { label: event.target.value })} />
            {button.type === 'quick_reply'
              ? <Select label={`Button ${index + 1} opens bot step`} hideLabel compact disabled={readOnly} value={button.value} options={stepOptions(button.value)} onChange={value => setButton(index, { value })} />
              : <input aria-label={`Button ${index + 1} ${button.type === 'url' ? 'link' : 'phone'}`} placeholder={button.type === 'url' ? 'https://' : '+91…'} disabled={readOnly} value={button.value} onChange={event => setButton(index, { value: event.target.value })} />}
            {!readOnly && <IconButton label={`Remove button ${index + 1}`} icon={<Trash2 size={14} />} onClick={() => onChange({ buttons: buttons.filter((_, at) => at !== index) })} />}
          </div>
        ))}
        {buttons.some(button => button.type === 'quick_reply') && <small className="muted">A quick reply opens the bot step you pick. "Main menu" opens the welcome menu.</small>}
        {!readOnly && buttons.length < MAX_BUTTONS && <div><Button size="sm" icon={<Plus size={14} />} onClick={() => onChange({ buttons: [...buttons, BLANK_BUTTON] })}>Add button</Button></div>}
        {buttonError && <small className="ds-error" role="alert">{buttonError}</small>}
      </div>
      <Field label="Sample values for Meta" hint="One per variable, separated by |"><input disabled={readOnly} value={(input.samples ?? []).join('|')} onChange={event => onChange({ samples: event.target.value ? event.target.value.split('|') : undefined })} /></Field>
    </div>
  )
}
