import { Banner } from '../../ui/Banner'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Panel } from '../../ui/Panel'
import { Select } from '../../ui/Select'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { sanitizeEntities, sanitizeProjectMeta, seriesKey, type Entity, type ProjectMeta } from '../../../functions/src/crm/entityLib'
import { defaultFormat, entityCode, renderNumber, seriesConfig, validateFormat, type NumberReset } from '../../../functions/src/crm/numberingLib'
import { TextField } from './bookingFields'
import { SectionFrame, useDraft, type SectionProps } from './section'

export type EntitiesDraft = { entities: Entity[]; projectMeta: Record<string, ProjectMeta> }

// The series the server numbers today, then the admin's document templates (their series is lower-cased as the counter key).
const FIXED_SERIES: { id: string; label: string }[] = [
  { id: 'booking', label: 'Booking' }, { id: 'receipt', label: 'Receipt' }, { id: 'open', label: 'Opening-balance receipt' }, { id: 'demand', label: 'Demand' }, { id: 'srv', label: 'Service request' },
]
export function numberingSeries(templates: { label: string; series: string }[]): { id: string; label: string }[] {
  const out = [...FIXED_SERIES]
  for (const template of templates) {
    const id = seriesKey(template.series)
    if (id && !out.some(item => item.id === id)) out.push({ id, label: template.label })
  }
  return out
}

// What the next number would look like; the error says why a format cannot be used.
export function sampleNumber(entity: Entity, format: string, reset: NumberReset): { sample: string; error: string } {
  const check = validateFormat(format, reset)
  if (!check.ok) return { sample: '', error: check.error }
  return { sample: renderNumber(format, { entity: entityCode(entity), project: 'PRJ', at: new Date(), seq: 1 }), error: '' }
}

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/
// Warnings only: a legal id with an odd shape is still saved, because the admin knows their own papers.
export const gstinWarning = (value: string): string => (value && !GSTIN.test(value) ? 'GSTIN does not look right (15 characters, for example 36ABCDE1234F1Z5)' : '')
export const panWarning = (value: string): string => (value && !PAN.test(value) ? 'PAN does not look right (for example ABCDE1234F)' : '')
const noSpaces = (value: string): string => value.replace(/\s+/g, '').toUpperCase()

export function entitiesErrors(draft: EntitiesDraft, series: { id: string; label: string }[], projectLabels: Record<string, string> = {}): string[] {
  const errors: string[] = []
  const names = draft.entities.map(entity => entity.name.trim().toLowerCase())
  if (draft.entities.some(entity => !entity.name.trim())) errors.push('Every company needs a name')
  if (new Set(names.filter(Boolean)).size !== names.filter(Boolean).length) errors.push('Company names must be different')
  if (!draft.entities.some(entity => !entity.archived)) errors.push('Keep at least one company active')
  for (const [id, meta] of Object.entries(draft.projectMeta)) {
    const owner = draft.entities.find(entity => entity.id === meta.entityId)
    if (!meta.archived && owner?.archived) errors.push(`${projectLabels[id] ?? id} belongs to archived company ${owner.name || owner.id}`)
  }
  for (const entity of draft.entities) for (const item of series) {
    const configured = entity.numbering[item.id]
    const check = configured ? validateFormat(configured.format, configured.reset) : { ok: true as const }
    if (!check.ok) errors.push(`${entity.name || 'Company'}, ${item.label} numbering: ${check.error}`)
  }
  return errors
}

export const newEntityId = (taken: string[], random: () => number = Math.random): string => {
  for (;;) {
    const id = `company-${Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0')}`
    if (!taken.includes(id)) return id
  }
}

const BLANK_META: ProjectMeta = { entityId: '', type: '', reraNo: '', archived: false }
const blankEntity = (id: string): Entity => ({ id, name: '', kind: '', code: '', gstin: '', pan: '', address: '', signatory: '', numbering: {}, archived: false })

export function EntitiesSection({ settings, save, notify }: SectionProps) {
  const saved: EntitiesDraft = { entities: settings.entities, projectMeta: settings.projectMeta }
  const { draft, setDraft, dirty } = useDraft(saved)
  const series = numberingSeries(settings.bookings.templates)
  const errors = entitiesErrors(draft, series, Object.fromEntries(settings.lists.projects.map(item => [item.id, item.label])))
  const kinds = settings.lists.entityKinds.filter(item => item.active)
  const projects = [...settings.lists.projects, ...Object.keys(draft.projectMeta).filter(id => !settings.lists.projects.some(item => item.id === id)).map(id => ({ id, label: id, active: false }))]
  const setEntity = (id: string, patch: Partial<Entity>) => setDraft({ ...draft, entities: draft.entities.map(entity => (entity.id === id ? { ...entity, ...patch } : entity)) })
  const setProject = (id: string, patch: Partial<ProjectMeta>) =>
    setDraft({ ...draft, projectMeta: { ...draft.projectMeta, [id]: { ...(draft.projectMeta[id] ?? BLANK_META), ...patch } } })
  const onSave = () => {
    const entities = sanitizeEntities(draft.entities)
    save(current => ({ ...current, entities, projectMeta: sanitizeProjectMeta(draft.projectMeta, entities) }))
    notify('Saved')
  }
  const onReset = () => setDraft({ entities: DEFAULT_CRM_SETTINGS.entities.map(entity => ({ ...entity, numbering: {} })), projectMeta: {} })
  const activeEntities = draft.entities.filter(entity => !entity.archived)
  return (
    <SectionFrame title="Companies and projects" hint="The legal companies that issue receipts and letters, and which company owns each project. Nothing is deleted: archive a company or project to stop using it, restore it any time."
      dirty={dirty} errors={errors} onSave={onSave} onReset={onReset}>
      <h3>Companies</h3>
      {draft.entities.map(entity => (
        <Panel key={entity.id} title={entity.name || 'New company'} actions={<>
          {entity.archived && <Badge tone="mute">Archived</Badge>}
          <Button size="sm" onClick={() => setEntity(entity.id, { archived: !entity.archived })} disabled={!entity.archived && activeEntities.length <= 1}>{entity.archived ? 'Restore' : 'Archive'}</Button>
        </>}>
          <div className="cset-grid">
            <TextField label="Name" required value={entity.name} maxLength={120} onChange={value => setEntity(entity.id, { name: value })} />
            <Select label="Kind" value={entity.kind} options={[{ value: '', label: 'Not set' }, ...kinds.map(item => ({ value: item.id, label: item.label })), ...(entity.kind && !kinds.some(item => item.id === entity.kind) ? [{ value: entity.kind, label: entity.kind }] : [])]} onChange={value => setEntity(entity.id, { kind: value })} />
            <TextField label="Short code" hint="Used in document numbers, for example SDL" value={entity.code} maxLength={10} onChange={value => setEntity(entity.id, { code: value.toUpperCase() })} />
            <TextField label="GSTIN" value={entity.gstin} maxLength={15} onChange={value => setEntity(entity.id, { gstin: noSpaces(value) })} />
            <TextField label="PAN" value={entity.pan} maxLength={10} onChange={value => setEntity(entity.id, { pan: noSpaces(value) })} />
            <TextField label="Authorised signatory" value={entity.signatory} maxLength={120} onChange={value => setEntity(entity.id, { signatory: value })} />
          </div>
          {[gstinWarning(entity.gstin), panWarning(entity.pan)].filter(Boolean).map(message => <Banner tone="warn" key={message}>{message}</Banner>)}
          <TextField label="Address" multiline value={entity.address} maxLength={400} onChange={value => setEntity(entity.id, { address: value })} />
          <h3>Numbering</h3>
          <div className="cset-list">
            {series.map(item => {
              const effective = entity.numbering[item.id] ?? seriesConfig(entity, item.id)
              const { sample, error } = sampleNumber(entity, effective.format, effective.reset)
              const set = (patch: Partial<{ format: string; reset: NumberReset }>) => setEntity(entity.id, { numbering: { ...entity.numbering, [item.id]: { ...effective, ...patch } } })
              return (
                <div className="cset-row" key={item.id}>
                  <TextField label={`${item.label} format`} value={effective.format} maxLength={80} error={error || undefined} onChange={value => set({ format: value })} />
                  <Select label="Counter restarts" value={effective.reset} options={[{ value: 'fy', label: 'Every financial year' }, { value: 'never', label: 'Never' }]} onChange={value => set({ reset: value === 'never' ? 'never' : 'fy' })} />
                  <span className="hr-muted" aria-live="polite">{sample ? `Next: ${sample}` : ''}</span>
                  {entity.numbering[item.id] && <Button size="sm" onClick={() => setEntity(entity.id, { numbering: Object.fromEntries(Object.entries(entity.numbering).filter(([key]) => key !== item.id)) })}>Use default ({defaultFormat(item.id.toUpperCase())})</Button>}
                </div>
              )
            })}
          </div>
        </Panel>
      ))}
      <div className="hr-actions"><Button onClick={() => setDraft({ ...draft, entities: [...draft.entities, blankEntity(newEntityId(draft.entities.map(entity => entity.id)))] })}>Add company</Button></div>
      <h3>Projects</h3>
      {projects.length === 0 && <p className="hr-muted">No projects yet. Add them under Lead options.</p>}
      {projects.map(project => {
        const meta = draft.projectMeta[project.id] ?? BLANK_META
        const types = settings.lists.projectTypes.filter(item => item.active)
        return (
          <Panel key={project.id} title={project.label} actions={<>{meta.archived && <Badge tone="mute">Archived</Badge>}<Button size="sm" onClick={() => setProject(project.id, { archived: !meta.archived })}>{meta.archived ? 'Restore' : 'Archive'}</Button></>}>
            <div className="cset-grid">
              <Select label="Company" value={meta.entityId} options={[{ value: '', label: 'Default company' }, ...draft.entities.filter(entity => !entity.archived || entity.id === meta.entityId).map(entity => ({ value: entity.id, label: entity.name || entity.id }))]} onChange={value => setProject(project.id, { entityId: value })} />
              <Select label="Type" value={meta.type} options={[{ value: '', label: 'Not set' }, ...types.map(item => ({ value: item.id, label: item.label })), ...(meta.type && !types.some(item => item.id === meta.type) ? [{ value: meta.type, label: meta.type }] : [])]} onChange={value => setProject(project.id, { type: value })} />
              <TextField label="RERA number" value={meta.reraNo} maxLength={60} onChange={value => setProject(project.id, { reraNo: value })} />
            </div>
          </Panel>
        )
      })}
    </SectionFrame>
  )
}
