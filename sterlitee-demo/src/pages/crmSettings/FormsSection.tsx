import { FORM_MODULES, LOCKED_FIELDS, sanitizeForms, type FormModule, type FormSettings } from '../../crm/formSettings'
import { SectionFrame, useDraft, type SectionProps } from './section'

// The fields each record form offers (key, built-in label). Rules apply by key, so only these are listed.
const FIELDS: Record<FormModule, [string, string][]> = {
  leads: [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['source', 'Source'], ['budget', 'Budget'], ['config', 'Config'], ['project', 'Project'], ['status', 'Status'], ['exec', 'Assigned to'], ['city', 'City']],
  deals: [['customer', 'Customer'], ['phone', 'Phone'], ['email', 'Email'], ['unit', 'Unit'], ['project', 'Project'], ['value', 'Value'], ['stage', 'Stage'], ['exec', 'Exec']],
  visits: [['lead', 'Lead'], ['project', 'Project'], ['when', 'Date & time'], ['exec', 'Sales exec'], ['status', 'Status'], ['feedback', 'Feedback']],
  payments: [['booking', 'Booking'], ['customer', 'Customer'], ['milestone', 'Milestone'], ['due', 'Due date'], ['amount', 'Amount'], ['paid', 'Paid'], ['status', 'Status'], ['mode', 'Mode']],
}
const MODULE_NAMES: Record<FormModule, string> = { leads: 'Leads', deals: 'Deals', visits: 'Site visits', payments: 'Collections' }

export function FormsSection(props: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<FormSettings>(props.settings.forms)
  const set = (module: FormModule, field: string, patch: { visible?: boolean; required?: boolean; label?: string }) => {
    const next = { ...draft[module][field], ...patch }
    const rule = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined && value !== '')) as FormSettings[FormModule][string]
    const rest = { ...draft[module] }
    if (Object.keys(rule).length) rest[field] = rule
    else delete rest[field]
    setDraft({ ...draft, [module]: rest })
  }
  const save = () => { props.save(current => ({ ...current, forms: sanitizeForms(draft) })); props.notify('Saved') }
  return (
    <SectionFrame title="Forms" hint="Hide fields, make them required or rename them. Fields the CRM cannot work without are locked." dirty={dirty} errors={[]} onSave={save} onReset={() => setDraft(sanitizeForms({}))}>
      {FORM_MODULES.map(module => (
        <div key={module}>
          <h3>{MODULE_NAMES[module]}</h3>
          <div className="cset-list">
            {FIELDS[module].map(([field, builtIn]) => {
              const locked = LOCKED_FIELDS[module].includes(field)
              const rule = draft[module][field] ?? {}
              const visible = rule.visible !== false
              return (
                <div className="cset-row" key={field}>
                  <input aria-label={`${builtIn} label`} placeholder={builtIn} value={rule.label ?? ''} maxLength={40} onChange={event => set(module, field, { label: event.target.value })} />
                  <label className="hr-check"><input type="checkbox" disabled={locked} checked={locked || visible} onChange={event => set(module, field, { visible: event.target.checked ? undefined : false })} />Shown</label>
                  <label className="hr-check"><input type="checkbox" disabled={locked || !visible} checked={locked ? true : visible && rule.required === true} onChange={event => set(module, field, { required: event.target.checked ? true : undefined })} />Required</label>
                  {locked && <span className="hr-muted cset-tag">Locked</span>}
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </SectionFrame>
  )
}
