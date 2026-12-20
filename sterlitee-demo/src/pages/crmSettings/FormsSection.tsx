import { KNOWN_ENTITIES, fieldDefsError, freshDefaultFieldDefs, protectBuiltIns, sanitizeFieldDefs, type FieldDef } from '../../../functions/src/crm/customFieldsLib'
import { sanitizeHistory, type HistorySettings } from '../../../functions/src/crm/leadTriggersLib'
import { selectableLists } from '../../../functions/src/crm/listsLib'
import { FORM_MODULES, LOCKED_FIELDS, formLayout, isFieldVisible as isFieldShown, sanitizeForms, type FieldRule, type FormModule, type FormSettings, type LayoutField } from '../../crm/formSettings'
import { FieldDefsEditor } from './FieldDefsEditor'
import { SectionFrame, useDraft, type SectionProps } from './section'

// The fields each record form offers (key, built-in label). Rules apply by key, so only these are listed.
const FIELDS: Record<FormModule, [string, string][]> = {
  leads: [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['source', 'Source'], ['budget', 'Budget'], ['config', 'Config'], ['project', 'Project'], ['status', 'Status'], ['exec', 'Assigned to'], ['city', 'City']],
  deals: [['customer', 'Customer'], ['phone', 'Phone'], ['email', 'Email'], ['unit', 'Unit'], ['project', 'Project'], ['value', 'Value'], ['stage', 'Stage'], ['exec', 'Exec']],
  visits: [['lead', 'Lead'], ['project', 'Project'], ['when', 'Date & time'], ['exec', 'Sales exec'], ['status', 'Status'], ['feedback', 'Feedback']],
  payments: [['booking', 'Booking'], ['customer', 'Customer'], ['milestone', 'Milestone'], ['due', 'Due date'], ['amount', 'Amount'], ['paid', 'Paid'], ['status', 'Status'], ['mode', 'Mode']],
}
const ENTITY_NAMES: Record<string, string> = { leads: 'Leads', deals: 'Deals', visits: 'Site visits', payments: 'Collections', units: 'Villas', customers: 'Customers', vendors: 'Vendors', employees: 'Employees', tasks: 'Tasks' }
const isFormModule = (entity: string): entity is FormModule => (FORM_MODULES as readonly string[]).includes(entity)
type Draft = { forms: FormSettings; fields: FieldDef[]; history: HistorySettings }
// Lead fields whose changes can be kept as dated history, plus every custom lead field as custom.<id>.
const TRACKABLE: [string, string][] = [['source', 'Source'], ['config', 'Config'], ['project', 'Project'], ['city', 'City'], ['budgetRange', 'Budget range'], ['exec', 'Assigned to']]

// Lead fields an admin can require before a visit is marked done.
const VISIT_DONE_CHOICES: [string, string][] = [...FIELDS.leads.filter(([field]) => !LOCKED_FIELDS.leads.includes(field)), ['budgetRange', 'Budget range']]

export function FormsSection(props: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<Draft>({ forms: props.settings.forms, fields: props.settings.fields, history: props.settings.history })
  const lists = selectableLists(props.settings.lists)
  const savedKeys = new Set(props.settings.fields.map(def => `${def.entity}/${def.id}`))
  const set = (module: FormModule, field: string, patch: Partial<FieldRule>) => {
    const next = { ...draft.forms[module][field], ...patch }
    const rule = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined && value !== '')) as FieldRule
    const rest = { ...draft.forms[module] }
    if (Object.keys(rule).length) rest[field] = rule
    else delete rest[field]
    setDraft({ ...draft, forms: { ...draft.forms, [module]: rest } })
  }
  const errors = KNOWN_ENTITIES.flatMap(entity => {
    const defs = draft.fields.filter(def => def.entity === entity)
    const names = defs.map(def => def.label.trim().toLowerCase())
    return [
      ...(defs.some(def => !def.label.trim()) ? [`${ENTITY_NAMES[entity]}: every field needs a name`] : []),
      ...(new Set(names).size !== names.length ? [`${ENTITY_NAMES[entity]}: field names must be different`] : []),
      ...(defs.some(def => (def.type === 'select' || def.type === 'multiselect') && !def.listId) ? [`${ENTITY_NAMES[entity]}: choose a list for each dropdown`] : []),
      ...defs.filter(def => def.listId && !lists.some(list => list.id === def.listId)).map(def => `${ENTITY_NAMES[entity]}: the list for "${def.label}" no longer exists, choose another`),
    ]
  })
  const capError = fieldDefsError(draft.fields)
  if (capError) errors.push(capError)
  const save = () => {
    // Tracked custom lead fields are kept as custom.<id> only.
    const bare = new Set(draft.fields.filter(def => def.entity === 'leads').map(def => def.id))
    const tracked = sanitizeHistory({ trackedFields: draft.history.trackedFields.map(key => (bare.has(key) ? 'custom.' + key : key)) })
    props.save(current => ({ ...current, forms: sanitizeForms(draft.forms), fields: protectBuiltIns(sanitizeFieldDefs(draft.fields), current.fields), history: tracked }))
    props.notify('Saved')
  }
  const preview = (entity: string): LayoutField[] => {
    const module = isFormModule(entity) ? entity : null
    const builtIns = module ? FIELDS[module].filter(([field]) => isFieldShown(draft.forms, module, field)).map(([field, label], index) => ({ key: field, label: draft.forms[module][field]?.label || label, section: draft.forms[module][field]?.section ?? '', order: draft.forms[module][field]?.order ?? index })) : []
    return [...builtIns, ...draft.fields.filter(def => def.entity === entity && def.active && def.label.trim()).map(def => ({ key: 'custom/' + def.id, label: def.label, section: def.section, order: def.order }))]
  }
  return (
    <SectionFrame title="Fields & forms" hint="Built-in fields can be renamed, hidden, made required, moved to a section or reordered; fields the CRM cannot work without are locked. Add your own fields with a type, a list, who sees them and who edits them." dirty={dirty} errors={errors}
      onSave={save} onReset={() => setDraft({ forms: sanitizeForms({}), fields: freshDefaultFieldDefs(), history: sanitizeHistory(null) })}>
      {KNOWN_ENTITIES.map(entity => {
        const module = isFormModule(entity) ? entity : null
        return (
          <div key={entity}>
            <h3>{ENTITY_NAMES[entity] ?? entity}</h3>
            {module && (
              <div className="cset-list">
                {FIELDS[module].map(([field, builtIn], index) => {
                  const locked = LOCKED_FIELDS[module].includes(field)
                  const rule = draft.forms[module][field] ?? {}
                  const visible = rule.visible !== false
                  return (
                    <div className="cset-row" key={field}>
                      <input aria-label={`${builtIn} label`} placeholder={builtIn} value={rule.label ?? ''} maxLength={40} onChange={event => set(module, field, { label: event.target.value })} />
                      <input aria-label={`${builtIn} section`} placeholder="Section" value={rule.section ?? ''} maxLength={40} onChange={event => set(module, field, { section: event.target.value })} />
                      <input aria-label={`${builtIn} order`} type="number" className="cset-num" value={rule.order ?? index} onChange={event => set(module, field, { order: event.target.value === '' ? undefined : Number(event.target.value) })} />
                      <label className="hr-check"><input type="checkbox" disabled={locked} checked={locked || visible} onChange={event => set(module, field, { visible: event.target.checked ? undefined : false })} />Shown</label>
                      <label className="hr-check"><input type="checkbox" disabled={locked || !visible} checked={locked ? true : visible && rule.required === true} onChange={event => set(module, field, { required: event.target.checked ? true : undefined })} />Required</label>
                      {locked && <span className="hr-muted cset-tag">Locked</span>}
                    </div>
                  )
                })}
              </div>
            )}
            <FieldDefsEditor entity={entity} defs={draft.fields} savedKeys={savedKeys} lists={lists} roles={props.roles} onChange={fields => setDraft({ ...draft, fields })} />
            {entity === 'leads' && (
              <details className="cset-roles">
                <summary>Required when a visit is marked done: {draft.forms.visitDoneRequires.length}</summary>
                {[...VISIT_DONE_CHOICES, ...draft.forms.visitDoneRequires.filter(key => !VISIT_DONE_CHOICES.some(([field]) => field === key)).map((key): [string, string] => [key, key])].map(([key, label]) => (
                  <label className="hr-check" key={key}>
                    <input type="checkbox" checked={draft.forms.visitDoneRequires.includes(key)} onChange={event => {
                      const rest = draft.forms.visitDoneRequires.filter(item => item !== key)
                      setDraft({ ...draft, forms: { ...draft.forms, visitDoneRequires: event.target.checked ? [...rest, key] : rest } })
                    }} />{label}
                  </label>
                ))}
              </details>
            )}
            {entity === 'leads' && (
              <details className="cset-roles">
                <summary>Fields kept in dated history: {draft.history.trackedFields.length}</summary>
                {[...TRACKABLE, ...draft.fields.filter(def => def.entity === 'leads' && def.label.trim()).map((def): [string, string] => ['custom.' + def.id, def.label])].map(([key, label]) => (
                  <label className="hr-check" key={key}>
                    <input type="checkbox" checked={draft.history.trackedFields.includes(key) || draft.history.trackedFields.includes(key.replace('custom.', ''))} onChange={event => {
                      const rest = draft.history.trackedFields.filter(item => item !== key && item !== key.replace('custom.', ''))
                      setDraft({ ...draft, history: { trackedFields: event.target.checked ? [...rest, key] : rest } })
                    }} />{label}
                  </label>
                ))}
              </details>
            )}
            <details className="cset-preview">
              <summary>Preview of the {(ENTITY_NAMES[entity] ?? entity).toLowerCase()} form</summary>
              {formLayout(preview(entity)).map(group => <div key={group.section}><strong>{group.section}</strong><div className="hr-muted">{group.fields.map(field => field.label).join(' | ')}</div></div>)}
            </details>
          </div>
        )
      })}
    </SectionFrame>
  )
}
