import { isRecord } from './spec'

// Admin form rules per record type. No rule for a field means the built-in behaviour, so an empty settings object changes nothing.
export const FORM_MODULES = ['leads', 'deals', 'visits', 'payments'] as const
export type FormModule = (typeof FORM_MODULES)[number]
export type FieldRule = { visible?: boolean; required?: boolean; label?: string; section?: string; order?: number }
// visitDoneRequires: lead fields that must be filled before a visit can be marked Completed (an empty list means no requirement).
export type FormSettings = Record<FormModule, Record<string, FieldRule>> & { visitDoneRequires: string[] }

// Fields the CRM cannot work without: never hidden or made optional (the label may still change).
export const LOCKED_FIELDS: Record<FormModule, string[]> = {
  leads: ['name', 'phone', 'status', 'exec'],
  deals: ['customer', 'unit', 'stage', 'value'],
  visits: ['lead', 'when', 'status'],
  payments: ['customer', 'amount', 'due'],
}

// Configuration is required on a new lead unless the admin relaxes it (Assigned to is a locked field, required by the form itself).
export const DEFAULT_VISIT_DONE_REQUIRES = ['config', 'budgetRange']
export const DEFAULT_FORMS: FormSettings = { leads: { config: { required: true } }, deals: {}, visits: {}, payments: {}, visitDoneRequires: DEFAULT_VISIT_DONE_REQUIRES }

const MAX_FIELDS = 60
const MAX_LABEL = 40

export function sanitizeForms(raw: unknown): FormSettings {
  const forms: FormSettings = { leads: { ...DEFAULT_FORMS.leads }, deals: {}, visits: {}, payments: {}, visitDoneRequires: [...DEFAULT_VISIT_DONE_REQUIRES] }
  if (!isRecord(raw)) return forms
  if (Array.isArray(raw.visitDoneRequires)) forms.visitDoneRequires = [...new Set(raw.visitDoneRequires.filter((key): key is string => typeof key === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)))].slice(0, MAX_FIELDS)
  for (const module of FORM_MODULES) {
    const source = raw[module]
    if (!isRecord(source)) continue
    for (const [field, value] of Object.entries(source).slice(0, MAX_FIELDS)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(field) || !isRecord(value)) continue
      if (!(field in forms[module]) && Object.keys(forms[module]).length >= MAX_FIELDS) continue
      const locked = LOCKED_FIELDS[module].includes(field)
      const label = typeof value.label === 'string' ? value.label.trim().slice(0, MAX_LABEL) : ''
      const section = typeof value.section === 'string' ? value.section.trim().slice(0, MAX_LABEL) : ''
      const order = Number(value.order)
      const rule: FieldRule = {
        ...(!locked && typeof value.visible === 'boolean' ? { visible: value.visible } : {}),
        ...(!locked && typeof value.required === 'boolean' ? { required: value.required } : {}),
        ...(label ? { label } : {}),
        ...(section ? { section } : {}),
        ...(value.order !== undefined && value.order !== null && value.order !== '' && Number.isFinite(order) ? { order: Math.round(order) } : {}),
      }
      if (Object.keys(rule).length) forms[module][field] = { ...forms[module][field], ...rule }
    }
  }
  return forms
}

export const isFieldVisible = (forms: FormSettings, module: FormModule, field: string): boolean =>
  LOCKED_FIELDS[module].includes(field) || forms[module][field]?.visible !== false

// A required field must be shown: hiding it makes it optional rather than impossible to submit.
export const isFieldRequired = (forms: FormSettings, module: FormModule, field: string, builtIn: boolean): boolean => {
  if (LOCKED_FIELDS[module].includes(field)) return builtIn
  if (!isFieldVisible(forms, module, field)) return false
  return forms[module][field]?.required ?? builtIn
}

export const fieldLabel = (forms: FormSettings, module: FormModule, field: string, fallback: string): string => forms[module][field]?.label || fallback

export type LayoutField = { key: string; label: string; section: string; order: number }
export const DEFAULT_SECTION = 'Details'

// The form as people will see it: built-in and custom fields together, hidden ones left out, grouped by section in order.
export function formLayout(fields: LayoutField[]): { section: string; fields: LayoutField[] }[] {
  const sorted = [...fields].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
  const sections: { section: string; fields: LayoutField[] }[] = []
  for (const field of sorted) {
    const name = field.section || DEFAULT_SECTION
    const group = sections.find(item => item.section === name)
    if (group) group.fields.push(field)
    else sections.push({ section: name, fields: [field] })
  }
  return sections
}

// The required lead fields still blank on this lead, in the admin's order.
export const missingVisitFields = (required: string[], lead: Record<string, unknown> | undefined): string[] =>
  required.filter(key => {
    const value = lead?.[key]
    if (key === 'budgetRange' && Number(lead?.budget) > 0) return false
    if (key === 'budget') return !(Number(value) > 0)
    return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  })
