import { describe, expect, it, vi } from 'vitest'

const uploadBytes = vi.fn(async () => ({}))
vi.mock('firebase/storage', () => ({ ref: (_s: unknown, path: string) => ({ path }), uploadBytes: (...args: unknown[]) => (uploadBytes as (...a: unknown[]) => unknown)(...args) }))
vi.mock('../firebase', () => ({ storage: {} }))

const { floorPlanPath, safeFileName, uploadFloorPlan, validateFloorPlan, MAX_FLOOR_PLAN_BYTES } = await import('./floorPlanUpload')
const { sanitizeVillaTypes } = await import('../../functions/src/crm/villaTypesLib')

describe('validateFloorPlan', () => {
  it('accepts the four allowed types up to 15 MB', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']) expect(validateFloorPlan({ type, size: MAX_FLOOR_PLAN_BYTES })).toBeNull()
  })
  it('rejects other types, empty and oversize files with a clear message', () => {
    expect(validateFloorPlan({ type: 'image/gif', size: 10 })).toMatch(/PNG, JPEG, WebP or PDF/)
    expect(validateFloorPlan({ type: 'image/png', size: 0 })).toMatch(/empty/)
    expect(validateFloorPlan({ type: 'image/png', size: MAX_FLOOR_PLAN_BYTES + 1 })).toMatch(/15 MB/)
  })
})

describe('safeFileName and floorPlanPath', () => {
  it('keeps only [A-Za-z0-9._-], drops folders and dots runs, adds the random prefix', () => {
    expect(safeFileName('Ground floor (v2).PNG', 'ab12')).toBe('ab12-Ground_floor__v2_.PNG')
    expect(safeFileName('../../etc/passwd', 'ab12')).toBe('ab12-passwd')
    expect(safeFileName('C:\\x\\a..b.png', 'ab12')).toBe('ab12-a.b.png')
    expect(safeFileName('', 'ab12')).toBe('ab12-plan')
  })
  it('builds a path the sanitizer accepts, one level under the type id', () => {
    const path = floorPlanPath('v3', '../x y/plan.pdf', 'q1w2e3')
    expect(path).toBe('villa-types/v3/q1w2e3-plan.pdf')
    const [type] = sanitizeVillaTypes([{ id: 'v3', label: 'T', floorPlans: [{ label: 'P', path, kind: 'pdf' }] }])
    expect(type.floorPlans).toHaveLength(1)
  })
  it('refuses an invalid type id and gives different names to the same file', () => {
    expect(() => floorPlanPath('bad/id', 'a.png')).toThrow()
    expect(floorPlanPath('v3', 'a.png')).not.toBe(floorPlanPath('v3', 'a.png'))
  })
})

describe('uploadFloorPlan', () => {
  it('uploads and returns the plan row', async () => {
    const file = new File([new Uint8Array(10)], 'Ground.png', { type: 'image/png' })
    const plan = await uploadFloorPlan('v3', file, '')
    expect(plan).toMatchObject({ label: 'Ground', kind: 'image' })
    expect(plan.path).toMatch(/^villa-types\/v3\/[A-Za-z0-9]+-Ground\.png$/)
    expect(uploadBytes).toHaveBeenCalledTimes(1)
  })
  it('does not upload a bad file and reports a failed upload plainly', async () => {
    uploadBytes.mockClear()
    await expect(uploadFloorPlan('v3', new File(['x'], 'a.gif', { type: 'image/gif' }), '')).rejects.toThrow(/PNG/)
    expect(uploadBytes).not.toHaveBeenCalled()
    uploadBytes.mockRejectedValueOnce(new Error('denied'))
    await expect(uploadFloorPlan('v3', new File(['x'], 'a.png', { type: 'image/png' }), 'G')).rejects.toThrow(/Upload failed/)
  })
})
