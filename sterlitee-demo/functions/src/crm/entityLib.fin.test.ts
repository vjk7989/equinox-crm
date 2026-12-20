import { describe, expect, it } from 'vitest'
import { resolveTags, sanitizeEntities, sanitizeProjectMeta } from './entityLib'

const entities = sanitizeEntities([{ name: 'Alpha' }, { name: 'Beta' }])
const projectMeta = sanitizeProjectMeta({ p1: { entityId: 'beta' }, old: { entityId: 'alpha', archived: true } }, entities)
const settings = { entities, projectMeta }

describe('resolveTags', () => {
  it('takes the entity from the project and keeps unitId optional', () => {
    expect(resolveTags(settings, { projectId: 'p1' })).toEqual({ ok: true, tags: { entityId: 'beta', projectId: 'p1' } })
    expect(resolveTags(settings, { projectId: 'p1', unitId: ' U1 ' })).toEqual({ ok: true, tags: { entityId: 'beta', projectId: 'p1', unitId: 'U1' } })
  })
  it('accepts a matching entity and refuses a contradicting one', () => {
    expect(resolveTags(settings, { projectId: 'p1', entityId: 'beta' }).ok).toBe(true)
    expect(resolveTags(settings, { projectId: 'p1', entityId: 'alpha' })).toEqual({ ok: false, error: 'The company does not match the project' })
  })
  it('refuses a missing or archived project', () => {
    expect(resolveTags(settings, { projectId: '' }).ok).toBe(false)
    expect(resolveTags(settings, {}).ok).toBe(false)
    expect(resolveTags(settings, { projectId: 'old' })).toEqual({ ok: false, error: 'The project is archived' })
  })
  it('uses the default entity for a project without metadata', () => {
    expect(resolveTags(null, { projectId: 'x' })).toMatchObject({ ok: true, tags: { entityId: 'sterlitee-developers-llp' } })
  })
})
