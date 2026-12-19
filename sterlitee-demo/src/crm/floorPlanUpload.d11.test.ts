import { beforeEach, describe, expect, it, vi } from 'vitest'

const uploadBytes = vi.fn(async (..._args: unknown[]) => ({}))
vi.mock('firebase/storage', () => ({ ref: (_s: unknown, path: string) => ({ path }), uploadBytes: (...args: unknown[]) => uploadBytes(...args) }))
vi.mock('../firebase', () => ({ storage: {} }))

const { floorPlanPath, safeFileName, uploadFloorPlan, validateFloorPlan, floorPlanKind, MAX_FLOOR_PLAN_BYTES, FLOOR_PLAN_TYPES } = await import('./floorPlanUpload')
const { sanitizeVillaTypes } = await import('../../functions/src/crm/villaTypesLib')

const SAFE = /^[A-Za-z0-9]{1,8}-[A-Za-z0-9._-]+$/
const STORAGE_RULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const fakeFile = (name: string, type: string, size: number) => ({ name, type, size }) as unknown as File
const roundTrip = (id: string, path: string) => sanitizeVillaTypes([{ id, label: 'T', floorPlans: [{ label: 'P', path, kind: 'image' }] }])[0]?.floorPlans ?? []

beforeEach(() => { uploadBytes.mockReset(); uploadBytes.mockImplementation(async () => ({})) })

describe('D1.1 safeFileName edge cases', () => {
  it('turns Hindi, unicode and emoji names into safe ASCII and keeps the extension', () => {
    for (const name of ['भूतल योजना.png', 'Ünïcödé plän.png', '🏠🏡.png', 'плaн.png']) {
      const out = safeFileName(name, 'ab12')
      expect(out).toMatch(SAFE)
      expect(out.endsWith('.png')).toBe(true)
    }
  })
  it('falls back to "plan" for names that are only dots or ".."', () => {
    for (const name of ['.', '..', '...', '.....', '../..', '..\\..']) expect(safeFileName(name, 'ab12')).toBe('ab12-plan')
  })
  it('never produces a dotfile or a ".." for ".htaccess"', () => {
    const out = safeFileName('.htaccess', 'ab12')
    expect(out).toBe('ab12-htaccess')
    expect(out).not.toContain('..')
  })
  it('replaces spaces with underscores', () => {
    expect(safeFileName('ground floor plan.pdf', 'ab12')).toBe('ab12-ground_floor_plan.pdf')
    expect(safeFileName('   ', 'ab12')).toMatch(SAFE)
  })
  it('caps very long names, keeps the extension, and the full path stays under the 300-char limit', () => {
    const long = `${'a'.repeat(1000)}.pdf`
    const out = safeFileName(long, 'ab12')
    expect(out.endsWith('.pdf')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(8 + 1 + 80)
    const id = `A${'b'.repeat(39)}`
    const path = floorPlanPath(id, long, 'zzzzzzzz')
    expect(path.length).toBeLessThan(300)
    expect(roundTrip(id, path)).toHaveLength(1)
  })
  it('long unicode/emoji names still round-trip through sanitizeVillaTypes', () => {
    const id = `X${'9'.repeat(39)}`
    const path = floorPlanPath(id, `${'🏠'.repeat(300)}.webp`, 'q1w2e3r4')
    expect(path.length).toBeLessThan(300)
    expect(roundTrip(id, path)).toHaveLength(1)
  })
  it('handles Windows and UNC paths by keeping only the last segment', () => {
    expect(safeFileName('C:\\Users\\me\\Desktop\\First floor.pdf', 'ab12')).toBe('ab12-First_floor.pdf')
    expect(safeFileName('\\\\server\\share\\Terrace.png', 'ab12')).toBe('ab12-Terrace.png')
    expect(safeFileName('C:\\dir\\', 'ab12')).toBe('ab12-plan')
  })
  it('strips "%" (the sanitizer rejects it) and odd characters from the random prefix', () => {
    expect(safeFileName('a%2e%2e.png', 'ab12')).not.toContain('%')
    expect(safeFileName('a.png', '../%%')).toBe('0-a.png')
    expect(safeFileName('a.png', 'abcdefghijkl')).toBe('abcdefgh-a.png')
  })
  it('keeps a name with no extension safe', () => {
    expect(safeFileName('groundplan', 'ab12')).toBe('ab12-groundplan')
  })
})

describe('D1.1 extension must match the content type (or be rejected)', () => {
  // AC: "the extension must come from the content type, or be rejected".
  const extensionFromTypeOrRejected = async (name: string, type: string, ext: string) => {
    const outcome = await uploadFloorPlan('v3', fakeFile(name, type, 10), '').then(plan => plan.path, (error: unknown) => error)
    if (typeof outcome === 'string') expect(outcome.toLowerCase(), `stored path for ${name} (${type})`).toMatch(new RegExp(`\\${ext}$`))
    else {
      expect(uploadBytes).not.toHaveBeenCalled()
      expect(String(outcome)).not.toMatch(/Upload failed/)
    }
  }
  it('x.pdf.exe sent as application/pdf does not end up stored as .exe', async () => {
    await extensionFromTypeOrRejected('x.pdf.exe', 'application/pdf', '.pdf')
  })
  it('a .svg name with a browser type of image/png is not stored as .svg', async () => {
    await extensionFromTypeOrRejected('plan.svg', 'image/png', '.png')
  })
  it('a name with no extension gets one from the content type (or is rejected)', async () => {
    await extensionFromTypeOrRejected('groundplan', 'image/jpeg', '.jpg')
  })
  it('uploads with the browser content type so storage.rules can check it', async () => {
    await uploadFloorPlan('v3', fakeFile('a.webp', 'image/webp', 10), '')
    expect(uploadBytes).toHaveBeenCalledWith({ path: expect.stringMatching(/^villa-types\/v3\//) }, expect.anything(), { contentType: 'image/webp' })
  })
})

describe('D1.1 content type checks', () => {
  it('mirrors storage.rules exactly', () => {
    expect(FLOOR_PLAN_TYPES).toEqual(['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
  })
  it('rejects an empty type, svg, x-pdf and case or parameter variants', () => {
    for (const type of ['', 'image/svg+xml', 'application/x-pdf', 'IMAGE/PNG', 'application/pdf; charset=binary', 'image/jpg', 'image/gif', 'text/html'])
      expect(validateFloorPlan({ type, size: 10 }), type).toMatch(/PNG, JPEG, WebP or PDF/)
  })
  it('does not upload a rejected type', async () => {
    await expect(uploadFloorPlan('v3', fakeFile('a.svg', 'image/svg+xml', 10), '')).rejects.toThrow(/PNG, JPEG, WebP or PDF/)
    await expect(uploadFloorPlan('v3', fakeFile('a.pdf', '', 10), '')).rejects.toThrow(/PNG, JPEG, WebP or PDF/)
    await expect(uploadFloorPlan('v3', fakeFile('a.pdf', 'application/x-pdf', 10), '')).rejects.toThrow(/PNG, JPEG, WebP or PDF/)
    expect(uploadBytes).not.toHaveBeenCalled()
  })
  it('marks only application/pdf as a pdf plan', () => {
    expect(floorPlanKind({ type: 'application/pdf' })).toBe('pdf')
    expect(floorPlanKind({ type: 'image/png' })).toBe('image')
  })
})

describe('D1.1 size limits through uploadFloorPlan', () => {
  it('accepts exactly 15 MB (15 * 1024 * 1024 bytes)', async () => {
    expect(MAX_FLOOR_PLAN_BYTES).toBe(15 * 1024 * 1024)
    await expect(uploadFloorPlan('v3', fakeFile('a.pdf', 'application/pdf', 15 * 1024 * 1024), 'Ground')).resolves.toMatchObject({ label: 'Ground', kind: 'pdf' })
    expect(uploadBytes).toHaveBeenCalledTimes(1)
  })
  it('rejects 15 MB + 1 byte and 0 bytes without uploading', async () => {
    await expect(uploadFloorPlan('v3', fakeFile('a.pdf', 'application/pdf', 15 * 1024 * 1024 + 1), '')).rejects.toThrow(/15 MB/)
    await expect(uploadFloorPlan('v3', fakeFile('a.pdf', 'application/pdf', 0), '')).rejects.toThrow(/empty/)
    expect(uploadBytes).not.toHaveBeenCalled()
  })
  it('rejects nonsense sizes (negative, NaN)', () => {
    expect(validateFloorPlan({ type: 'image/png', size: -1 })).not.toBeNull()
    expect(validateFloorPlan({ type: 'image/png', size: Number.NaN })).not.toBeNull()
  })
  it('accepts 1 byte (lower boundary)', () => {
    expect(validateFloorPlan({ type: 'image/png', size: 1 })).toBeNull()
  })
})

describe('D1.1 type id and path', () => {
  it('rejects ids that break the storage.rules pattern before uploading', async () => {
    for (const id of ['', '-a', '_a', 'a'.repeat(41), 'a b', 'a/b', '..', 'भूतल', 'a.b']) {
      expect(STORAGE_RULE_ID.test(id)).toBe(false)
      expect(() => floorPlanPath(id, 'a.png'), id).toThrow()
    }
    await expect(uploadFloorPlan('a/b', fakeFile('a.png', 'image/png', 10), '')).rejects.toThrow(/valid id/)
    expect(uploadBytes).not.toHaveBeenCalled()
  })
  it('accepts the id boundaries: 1 char and 40 chars', () => {
    expect(floorPlanPath('a', 'x.png', 'r')).toBe('villa-types/a/r-x.png')
    const id40 = `a${'_-9'.repeat(13)}`
    expect(id40).toHaveLength(40)
    expect(floorPlanPath(id40, 'x.png', 'r')).toBe(`villa-types/${id40}/r-x.png`)
  })
  it('every generated path is exactly villa-types/{typeId}/{file} and passes sanitizeVillaTypes', () => {
    const names = ['..', '.htaccess', 'x.pdf.exe', 'भूतल.png', '🏠.png', 'a b c.pdf', 'C:\\a\\b.png', '%2e%2e/evil.png', 'noext', '']
    for (const name of names) {
      const path = floorPlanPath('v3', name)
      expect(path.split('/')).toHaveLength(3)
      expect(path.startsWith('villa-types/v3/')).toBe(true)
      expect(roundTrip('v3', path), name).toHaveLength(1)
    }
  })
  it('derives a readable label from the file name and caps it at 60', async () => {
    const plan = await uploadFloorPlan('v3', fakeFile(`${'L'.repeat(100)}.png`, 'image/png', 10), '  ')
    expect(plan.label).toHaveLength(60)
    const dotted = await uploadFloorPlan('v3', fakeFile('.png', 'image/png', 10), '')
    expect(dotted.label).toBe('Plan')
    const named = await uploadFloorPlan('v3', fakeFile('a.png', 'image/png', 10), ' Terrace ')
    expect(named.label).toBe('Terrace')
  })
})
