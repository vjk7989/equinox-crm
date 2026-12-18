import { isRecord } from './spec'

// Admin form rules per record type. No rule for a field means the built-in behaviour, so an empty settings object changes nothing.
export const FORM_MODULES = ['leads', 'deals', 'visits', 'payments'] as const
export type FormModule = (typeof FORM_MODULES)[number]
export type FieldRule = { visible?: boolean; required?: boolean; label?: string; section?: string; order?: number }
export type FormSettings = Record<FormModule, Record<string, FieldRule>>

// Fields the CRM cannot work without: never hidden or made optional (the label may still change).
export const LOCKED_FIELDS: Record<FormModule, string[]> = {
  leads: ['name', 'phone', 'status', 'exec'],
  deals: ['customer', 'unit', 'stage', 'value'],
  visits: ['lead', 'when', 'status'],
  payments: ['customer', 'amount', 'due'],
}

// Configuration is required on a new lead unless the admin relaxes it (Assigned to is a locked field, required by the form itself).
export const DEFAULT_FORMS: FormSettings = { leads: { config: { required: true } }, deals: {}, visits: {}, payments: {} }

const MAX_FIELDS = 60
const MAX_LABEL = 40

export function sanitizeForms(raw: unknown): FormSettings {
  const forms: FormSettings = { leads: { ...DEFAULT_FORMS.leads }, deals: {}, visits: {}, payments: {} }
  if (!isRecord(raw)) return forms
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
