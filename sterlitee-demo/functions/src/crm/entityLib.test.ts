import { describe, expect, it } from 'vitest'
import { DEFAULT_ENTITY, DEFAULT_ENTITY_ID, entityOfProject, sanitizeEntities, sanitizeProjectMeta } from './entityLib'

describe('sanitizeEntities', () => {
  it('falls back to the default LLP for empty or junk input', () => {
    for (const raw of [undefined, null, [], 'x', [{}], [{ name: '  ' }], [5]]) {
      const out = sanitizeEntities(raw)
      expect(out).toHaveLength(1)
      expect(out[0]).toMatchObject({ id: 'sterlitee-developers-llp', name: 'Sterlitee Developers LLP', archived: false })
    }
    expect(DEFAULT_ENTITY_ID).toBe('sterlitee-developers-llp')
  })
  it('keeps archived entities, derives ids, dedupes and trims', () => {
    const out = sanitizeEntities([
      { name: ' Alpha Homes ', gstin: '36abcde1234f1z5', archived: true },
      { id: 'alpha-homes', name: 'Dup' },
      { id: 'beta', name: 'Beta', code: 'b-1' },
    ])
    expect(out.map(entity => [entity.id, entity.archived])).toEqual([['alpha-homes', true], ['beta', false]])
    expect(out[0]).toMatchObject({ name: 'Alpha Homes', gstin: '36ABCDE1234F1Z5' })
    expect(out[1].code).toBe('B1')
  })
  it('validates numbering formats through numberingLib', () => {
    const [entity] = sanitizeEntities([{ name: 'A', numbering: {
      receipt: { format: '{ENTITY}/{FY}/{SEQ:4}', reset: 'never' }, demand: { format: '{FOO}{SEQ}' }, bad: { format: 'no seq' }, junk: 4,
    } }])
    expect(entity.numbering).toEqual({ receipt: { format: '{ENTITY}/{FY}/{SEQ:4}', reset: 'never' } })
  })
})

describe('sanitizeProjectMeta', () => {
  it('keeps archived projects and blanks unknown entity ids', () => {
    const entities = sanitizeEntities([{ name: 'Beta' }])
    const out = sanitizeProjectMeta({ p1: { entityId: 'beta', type: 'Villas', reraNo: ' R1 ', archived: true }, p2: { entityId: 'ghost' }, p3: 'x' }, entities)
    expect(out.p1).toEqual({ entityId: 'beta', type: 'Villas', reraNo: 'R1', archived: true })
    expect(out.p2.entityId).toBe('')
    expect(out.p3).toBeUndefined()
    expect(sanitizeProjectMeta(null)).toEqual({})
  })
})

describe('entityOfProject', () => {
  const entities = sanitizeEntities([{ name: 'Beta' }, { id: DEFAULT_ENTITY_ID, name: 'Sterlitee Developers LLP' }])
  it('returns the project entity, else the default', () => {
    const projectMeta = sanitizeProjectMeta({ p1: { entityId: 'beta' }, p2: {} }, entities)
    expect(entityOfProject({ entities, projectMeta }, 'p1').id).toBe('beta')
    expect(entityOfProject({ entities, projectMeta }, 'p2').id).toBe(DEFAULT_ENTITY_ID)
    expect(entityOfProject({ entities, projectMeta }, 'none').id).toBe(DEFAULT_ENTITY_ID)
    expect(entityOfProject(null, 'p1')).toEqual(DEFAULT_ENTITY)
    expect(entityOfProject({}, 'p1').id).toBe(DEFAULT_ENTITY_ID)
  })
  it('falls back to the first active entity when the default was removed', () => {
    expect(entityOfProject({ entities: sanitizeEntities([{ name: 'Gamma', archived: true }, { name: 'Delta' }]) }, 'x').id).toBe('delta')
  })
})
