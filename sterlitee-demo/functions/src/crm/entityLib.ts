// Legal entities (the companies that issue receipts and letters) and per-project metadata. Admin-editable through crm_settings;
// this file only sanitizes and supplies the default. Archived items are kept so old documents still resolve.
import { validateFormat, type NumberReset, type SeriesNumbering } from './numberingLib'

export type Entity = {
  id: string; name: string; kind: string; code: string; gstin: string; pan: string; address: string; signatory: string
  numbering: Record<string, SeriesNumbering>; archived: boolean
}
export type ProjectMeta = { entityId: string; type: string; reraNo: string; archived: boolean }

export const DEFAULT_ENTITY_ID = 'sterlitee-developers-llp'
export const DEFAULT_ENTITY: Entity = {
  id: DEFAULT_ENTITY_ID, name: 'Sterlitee Developers LLP', kind: 'LLP', code: 'SDL', gstin: '', pan: '', address: '', signatory: '', numbering: {}, archived: false,
}

const MAX_ENTITIES = 50
const MAX_PROJECTS = 200

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
// The key a numbering series is stored under, used by the settings editor, the save sanitiser and the document issuer alike.
export const seriesKey = (value: string): string => slug(value).replace(/-/g, '_')
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

function sanitizeNumbering(raw: unknown): Record<string, SeriesNumbering> {
  const out: Record<string, SeriesNumbering> = {}
  if (!isRecord(raw)) return out
  for (const [series, value] of Object.entries(raw).slice(0, 30)) {
    const key = seriesKey(series)
    const reset: NumberReset = isRecord(value) && value.reset === 'never' ? 'never' : 'fy'
    if (!key || !isRecord(value) || !validateFormat(value.format, reset).ok) continue
    out[key] = { format: String(value.format).trim(), reset }
  }
  return out
}

export function sanitizeEntities(raw: unknown): Entity[] {
  const out: Entity[] = []
  const seen = new Set<string>()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (out.length >= MAX_ENTITIES) break
      if (!isRecord(item)) continue
      const name = text(item.name, 120)
      const id = slug(text(item.id, 80) || name)
      if (!name || !id || seen.has(id)) continue
      seen.add(id)
      out.push({
        id, name, kind: text(item.kind, 40), code: text(item.code, 10).toUpperCase().replace(/[^A-Z0-9]/g, ''),
        gstin: text(item.gstin, 15).toUpperCase(), pan: text(item.pan, 10).toUpperCase(), address: text(item.address, 400), signatory: text(item.signatory, 120),
        numbering: sanitizeNumbering(item.numbering), archived: item.archived === true,
      })
    }
  }
  return out.length ? out : [{ ...DEFAULT_ENTITY, numbering: {} }]
}

export function sanitizeProjectMeta(raw: unknown, entities: Entity[] = [DEFAULT_ENTITY]): Record<string, ProjectMeta> {
  const out: Record<string, ProjectMeta> = {}
  if (!isRecord(raw)) return out
  const known = new Set(entities.map(entity => entity.id))
  for (const [projectId, value] of Object.entries(raw).slice(0, MAX_PROJECTS)) {
    const id = text(projectId, 80)
    if (!id || !isRecord(value) || ['__proto__', 'constructor', 'prototype'].includes(id)) continue
    const entityId = text(value.entityId, 80)
    out[id] = { entityId: known.has(entityId) ? entityId : '', type: text(value.type, 40), reraNo: text(value.reraNo, 60), archived: value.archived === true }
  }
  return out
}

export function defaultEntity(entities: Entity[]): Entity {
  return entities.find(entity => entity.id === DEFAULT_ENTITY_ID && !entity.archived) ?? entities.find(entity => !entity.archived) ?? entities[0] ?? DEFAULT_ENTITY
}

// The entity that owns a project's documents; the default entity when the project has none set (or it no longer exists).
export function entityOfProject(settings: { entities?: Entity[]; projectMeta?: Record<string, ProjectMeta> } | null | undefined, projectId: string): Entity {
  const entities = settings?.entities?.length ? settings.entities : [DEFAULT_ENTITY]
  const wanted = settings?.projectMeta?.[projectId]?.entityId
  return entities.find(entity => entity.id === wanted) ?? defaultEntity(entities)
}

export type Tags = { entityId: string; projectId: string; unitId?: string }

// Tags for a new finance record. The entity always comes from the project; a caller-supplied entity must agree with it.
export function resolveTags(
  settings: { entities?: Entity[]; projectMeta?: Record<string, ProjectMeta> } | null | undefined,
  input: { projectId?: unknown; entityId?: unknown; unitId?: unknown },
): { ok: true; tags: Tags } | { ok: false; error: string } {
  const projectId = text(input.projectId, 200)
  if (!projectId) return { ok: false, error: 'Project is required' }
  if (settings?.projectMeta?.[projectId]?.archived === true) return { ok: false, error: 'The project is archived' }
  const entity = entityOfProject(settings, projectId)
  const given = text(input.entityId, 80)
  if (given && given !== entity.id) return { ok: false, error: 'The company does not match the project' }
  const unitId = text(input.unitId, 200)
  return { ok: true, tags: { entityId: entity.id, projectId, ...(unitId ? { unitId } : {}) } }
}
