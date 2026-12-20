import { describe, expect, it } from 'vitest'
import { DEFAULT_ENTITY_ID, resolveTags, sanitizeEntities, sanitizeProjectMeta } from './entityLib'

const entities = sanitizeEntities([{ name: 'Alpha' }, { name: 'Beta' }, { name: 'Gamma', archived: true }])
const projectMeta = sanitizeProjectMeta({
  p1: { entityId: 'beta' },
  old: { entityId: 'alpha', archived: true },
  orphan: { entityId: 'ghost' },
  retired: { entityId: 'gamma' },
}, entities)
const settings = { entities, projectMeta }

describe('resolveTags edges', () => {
  it('an archived project is refused even when the caller names its own entity', () => {
    expect(resolveTags(settings, { projectId: 'old', entityId: 'alpha' })).toEqual({ ok: false, error: 'The project is archived' })
    expect(resolveTags(settings, { projectId: ' old ' })).toEqual({ ok: false, error: 'The project is archived' })
  })

  it('a project with no metadata, or pointing at a removed entity, takes the default entity', () => {
    expect(resolveTags(settings, { projectId: 'unknown' })).toEqual({ ok: true, tags: { entityId: 'alpha', projectId: 'unknown' } })
    expect(resolveTags(settings, { projectId: 'orphan' })).toMatchObject({ ok: true, tags: { entityId: 'alpha' } })
    expect(resolveTags({}, { projectId: 'x' })).toMatchObject({ ok: true, tags: { entityId: DEFAULT_ENTITY_ID } })
    expect(resolveTags(undefined, { projectId: 'x' })).toMatchObject({ ok: true, tags: { entityId: DEFAULT_ENTITY_ID } })
  })

  it('a contradicting entity is refused, including the default entity against a mapped project', () => {
    expect(resolveTags(settings, { projectId: 'p1', entityId: 'alpha' }).ok).toBe(false)
    expect(resolveTags(settings, { projectId: 'p1', entityId: DEFAULT_ENTITY_ID }).ok).toBe(false)
    expect(resolveTags(settings, { projectId: 'p1', entityId: ' beta ' })).toMatchObject({ ok: true, tags: { entityId: 'beta' } })
    // A case change is a different id, so it is a contradiction, not a match.
    expect(resolveTags(settings, { projectId: 'p1', entityId: 'BETA' }).ok).toBe(false)
  })

  it('a blank or non-string entity is treated as not given', () => {
    for (const entityId of ['', '   ', null, undefined, 42, {}, ['beta']]) {
      expect(resolveTags(settings, { projectId: 'p1', entityId })).toEqual({ ok: true, tags: { entityId: 'beta', projectId: 'p1' } })
    }
  })

  it('unitId is optional: blank, whitespace or non-string gives no unitId key at all', () => {
    for (const unitId of [undefined, null, '', '   ', 7, {}, ['U1']]) {
      const out = resolveTags(settings, { projectId: 'p1', unitId })
      expect(out).toEqual({ ok: true, tags: { entityId: 'beta', projectId: 'p1' } })
      expect(out.ok && 'unitId' in out.tags).toBe(false)
    }
  })

  it('a non-string or whitespace project is refused as missing', () => {
    for (const projectId of [undefined, null, '', '   ', 12, {}, ['p1']]) {
      expect(resolveTags(settings, { projectId })).toEqual({ ok: false, error: 'Project is required' })
    }
  })

  it('hostile ids never pick an inherited entry or crash', () => {
    for (const projectId of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
      const out = resolveTags(settings, { projectId })
      expect(out.ok).toBe(true)
      if (out.ok) expect(out.tags.entityId).toBe('alpha')
    }
    expect(resolveTags(settings, { projectId: 'p1', entityId: '__proto__' }).ok).toBe(false)
    expect(({} as Record<string, unknown>).entityId).toBeUndefined()
  })

  it('over-long ids are clipped to the documented length, not refused or passed whole', () => {
    const out = resolveTags(settings, { projectId: 'p'.repeat(500), unitId: 'u'.repeat(500) })
    expect(out.ok && out.tags.projectId.length).toBe(200)
    expect(out.ok && out.tags.unitId?.length).toBe(200)
  })

  it('a project mapped to an archived entity still resolves to that entity (old records keep their company)', () => {
    expect(resolveTags(settings, { projectId: 'retired' })).toMatchObject({ ok: true, tags: { entityId: 'gamma' } })
  })
})
