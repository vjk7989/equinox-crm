import { describe, expect, it, vi } from 'vitest'

const counterDoc = vi.fn((path: string) => ({ path }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({ collection: (name: string) => ({ doc: (id: string) => counterDoc(`${name}/${id}`) }) }) }))

import { fyOf, istDate, pdfRupees, splitProRata, sumPaise, toPaise } from './moneyLib'
import { counterId, nextNumber, renderNumber, seriesConfig, validateFormat, type CounterTx, type NumberingEntity } from './numberingLib'
import { COUNTERS, nextNumber as nextNumberBound } from '../numbering'
import { DEFAULT_ENTITY, DEFAULT_ENTITY_ID, defaultEntity, entityOfProject, sanitizeEntities, sanitizeProjectMeta } from './entityLib'
import { BUILTIN_TEMPLATES, DEFAULT_BOOKINGS, ROLE_IDS, ROLE_KEYS, removeTemplate, sanitizeBookings } from './bookingSettingsLib'
import { WAIVER_REASON_MAX, kycWarning, missingKyc, requiredDocs, validateWaiver } from './kycLib'

// ---------------------------------------------------------------- P4-01 moneyLib
describe('P4-01 moneyLib edges', () => {
  it.each([
    ['1,23,456.50', 12345650],
    ['₹ 4,30,00,000', 4300000000],
    ['Rs.5', 500],
    ['rs 5', 500],
    ['INR 7.25', 725],
    [' 12 ', 1200],
    ['12.', 1200],
    ['.5', 50],
    ['0', 0],
    ['₹50,00,00,000', 5000000000_0],
  ])('toPaise(%j) = %d', (input, paise) => {
    expect(toPaise(input)).toBe(paise)
  })

  it.each(['1e3', '0x10', '١٢٣', '１２', '', '   ', '₹', '1.234', '12.3.4', '1 000', 'NaN', 'Infinity', '5 Rs'])('toPaise rejects %j', input => {
    expect(() => toPaise(input)).toThrow()
  })

  it('rejects negatives, including "-0" and a sign after the currency prefix', () => {
    expect(() => toPaise('-0')).toThrow(/Negative/)
    expect(() => toPaise('Rs. -5')).toThrow(/Negative/)
    expect(() => toPaise(-1)).toThrow(/Negative/)
  })

  it('rejects null / undefined / NaN / Infinity without crashing', () => {
    expect(() => toPaise(null as never)).toThrow(/Not a valid amount/)
    expect(() => toPaise(undefined as never)).toThrow(/Not a valid amount/)
    expect(() => toPaise(Number.NaN)).toThrow()
    expect(() => toPaise(Number.POSITIVE_INFINITY)).toThrow()
  })

  it('a float with representation error (0.1+0.2) is rejected, never silently rounded', () => {
    expect(() => toPaise(0.1 + 0.2)).toThrow(/2 decimals/)
    expect(toPaise(0.3)).toBe(30)
  })

  it('size limit: MAX_SAFE_INTEGER rupees and 1e21 are rejected; the largest safe rupee amount is accepted', () => {
    expect(() => toPaise(Number.MAX_SAFE_INTEGER)).toThrow(/too large/)
    expect(() => toPaise(1e21)).toThrow()
    expect(toPaise('90071992547409.91')).toBe(9007199254740991)
    expect(() => toPaise('90071992547409.92')).toThrow(/too large/)
  })

  // BUG moneyLib.ts:7 strips every comma, so a European decimal comma "12,34" (Rs 12.34) becomes Rs 1,234: a 100x error.
  // Fix: before stripping, check the whole part against Indian/Western grouping, e.g.
  // /^\d{1,2}(,\d{2})*,\d{3}$|^\d{1,3}(,\d{3})+$|^\d+$/, and throw if it fails.
  it('toPaise rejects a misplaced comma ("12,34") instead of reading it as Rs 1,234', () => {
    expect(() => toPaise('12,34')).toThrow()
  })

  it('splitProRata: zero weights get 0, the total stays exact', () => {
    expect(splitProRata(100, [1, 0, 1])).toEqual([50, 0, 50])
    expect(splitProRata(101, [1, 0])).toEqual([101, 0])
    expect(splitProRata(101, [0, 1])).toEqual([0, 101])
  })

  it('splitProRata: all-zero, negative, NaN, Infinity weights and bad totals are rejected', () => {
    expect(() => splitProRata(100, [0, 0, 0])).toThrow(/all be zero/)
    expect(() => splitProRata(100, [1, -1])).toThrow()
    expect(() => splitProRata(100, [1, Number.NaN])).toThrow()
    expect(() => splitProRata(100, [1, Number.POSITIVE_INFINITY])).toThrow()
    expect(() => splitProRata(-1, [1])).toThrow()
    expect(() => splitProRata(1.5, [1])).toThrow()
  })

  it('splitProRata: empty list, single part, 1 paisa over 3 parts', () => {
    expect(splitProRata(100, [])).toEqual([])
    expect(splitProRata(12345, [7])).toEqual([12345])
    const parts = splitProRata(1, [1, 1, 1])
    expect(sumPaise(parts)).toBe(1)
    expect(parts.every(part => part >= 0 && Number.isInteger(part))).toBe(true)
  })

  it('splitProRata: fractional weights and big totals stay exact and non-negative', () => {
    const total = 4300000000
    const parts = splitProRata(total, [0.1, 0.2, 0.7, 0.3333])
    expect(sumPaise(parts)).toBe(total)
    expect(parts.every(part => part >= 0 && Number.isInteger(part))).toBe(true)
  })

  // BUG moneyLib.ts:39 computes total * cumulativeWeight before dividing; with very large (finite) weights that overflows to
  // Infinity and the parts become Infinity / -Infinity. Fix: Math.round(total * (cumulativeWeight / weightSum)).
  it('splitProRata survives very large finite weights', () => {
    const parts = splitProRata(5000000000, [1e300, 1e300])
    expect(parts).toEqual([2500000000, 2500000000])
  })

  it('pdfRupees: 0, 1 paisa, negatives and crores', () => {
    expect(pdfRupees(0)).toBe('Rs. 0.00')
    expect(pdfRupees(1)).toBe('Rs. 0.01')
    expect(pdfRupees(-1)).toBe('Rs. -0.01')
    expect(pdfRupees(-12345650)).toBe('Rs. -1,23,456.50')
    expect(pdfRupees(4300000000)).toBe('Rs. 4,30,00,000.00')
    expect(pdfRupees(5000000000_0)).toBe('Rs. 50,00,00,000.00')
    expect(pdfRupees(99999)).toBe('Rs. 999.99')
    expect(pdfRupees(100000)).toBe('Rs. 1,000.00')
  })

  it('istDate flips at UTC 18:30 (IST midnight), both sides', () => {
    expect(istDate(new Date('2026-12-20T18:29:59.999Z'))).toBe('2026-12-20')
    expect(istDate(new Date('2026-12-20T18:30:00.000Z'))).toBe('2026-12-21')
    expect(istDate(Date.parse('2026-12-20T18:30:00.000Z'))).toBe('2026-12-21')
    expect(istDate('2026-12-20T18:30:00+05:30')).toBe('2026-12-20')
  })

  it('istDate rejects junk instants', () => {
    expect(() => istDate('not a date')).toThrow(/Invalid date/)
    expect(() => istDate(Number.NaN)).toThrow(/Invalid date/)
    expect(() => istDate(new Date('x'))).toThrow(/Invalid date/)
  })

  // BUG moneyLib.ts:62 passes any NNNN-NN-NN through unchecked, so impossible days reach fyOf (month 13 -> "2026-27").
  // Fix: after the regex, round-trip it: new Date(at + 'T00:00:00Z').toISOString().slice(0, 10) === at, else throw.
  it('istDate rejects an impossible bare date such as 2026-13-45', () => {
    expect(() => istDate('2026-13-45')).toThrow()
  })

  it('fyOf: 31 March vs 1 April in IST, as bare dates and as UTC instants', () => {
    expect(fyOf('2027-03-31')).toBe('2026-27')
    expect(fyOf('2027-04-01')).toBe('2027-28')
    expect(fyOf(new Date('2027-03-31T18:29:59.999Z'))).toBe('2026-27')
    expect(fyOf(new Date('2027-03-31T18:30:00.000Z'))).toBe('2027-28')
    expect(fyOf('2099-12-01')).toBe('2099-00')
  })
})

// ---------------------------------------------------------------- P4-02 numberingLib
type Stored = { data: Record<string, unknown>; version: number }

// Optimistic-concurrency store like Firestore: a transaction whose read docs changed before commit is retried.
function fakeDb(options: { retry: boolean }) {
  const docs = new Map<string, Stored>()
  const pause = () => new Promise<void>(resolve => setTimeout(resolve, Math.floor(Math.random() * 3)))
  let retries = 0
  async function run<TResult>(body: (tx: CounterTx) => Promise<TResult>): Promise<TResult> {
    for (let attempt = 0; attempt < 500; attempt++) {
      const reads = new Map<string, number>()
      const writes = new Map<string, Record<string, unknown>>()
      const tx: CounterTx = {
        async get(ref) {
          await pause()
          const stored = docs.get(ref as string)
          reads.set(ref as string, stored?.version ?? 0)
          return { exists: !!stored, data: () => stored?.data }
        },
        set(ref, data) { writes.set(ref as string, data) },
      }
      const result = await body(tx)
      await pause()
      const stale = [...reads].some(([id, version]) => (docs.get(id)?.version ?? 0) !== version)
      if (stale && options.retry) { retries++; continue }
      for (const [id, data] of writes) docs.set(id, { data, version: (docs.get(id)?.version ?? 0) + 1 })
      return result
    }
    throw new Error('too many retries')
  }
  return { docs, run, retries: () => retries }
}

const ENTITY: NumberingEntity = { id: 'sdl', name: 'Sterlitee Developers LLP', code: 'SDL' }

describe('P4-02 numberingLib edges', () => {
  it.each([
    ['{ENTITY}/{FY}', /exactly once/],
    ['{SEQ}-{SEQ:3}', /exactly once/],
    ['{SEQ:0}', /Unknown token/],
    ['{SEQ:11}', /Unknown token/],
    ['{SEQ:}', /Unknown token/],
    ['{SEQ:123}', /Unknown token/],
    ['{seq}', /Unknown token/],
    ['{Seq:4}', /Unknown token/],
    ['{ SEQ }', /Unknown token/],
    ['{}{SEQ}', /Unknown token/],
    ['{{SEQ}}', /Unbalanced/],
    ['{SEQ', /Unbalanced/],
    ['SEQ}', /Unbalanced/],
    ['{FY{SEQ}}', /Unbalanced/],
    ['', /empty/],
    ['   ', /empty/],
  ])('validateFormat rejects %j', (format, error) => {
    const result = validateFormat(format)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(error)
  })

  it('validateFormat rejects non-strings', () => {
    for (const junk of [null, undefined, 42, {}, ['{SEQ}']]) expect(validateFormat(junk).ok).toBe(false)
  })

  it('validateFormat accepts SEQ widths 1 and 10 (both limits) and separators / - space', () => {
    expect(validateFormat('{SEQ:1}').ok).toBe(true)
    expect(validateFormat('{SEQ:10}').ok).toBe(true)
    expect(validateFormat('{SEQ:04}').ok).toBe(true)
    expect(validateFormat('{ENTITY}/{PROJECT}-{YYYY} {MM}/{FY}/{SEQ:5}').ok).toBe(true)
    expect(renderNumber('{ENTITY}/{PROJECT}-{YYYY} {MM}/{FY}/{SEQ:5}', { entity: 'SDL', project: 'RP', at: '2026-12-20', seq: 7 })).toBe('SDL/RP-2026 12/2026-27/00007')
  })

  it('validateFormat length limit: 80 accepted, 81 rejected', () => {
    const at80 = `${'X'.repeat(75)}{SEQ}`
    expect(at80).toHaveLength(80)
    expect(validateFormat(at80).ok).toBe(true)
    expect(validateFormat(`X${at80}`)).toEqual({ ok: false, error: 'Format is too long' })
    expect(validateFormat(`${'{FY}'.repeat(5000)}{SEQ}`).ok).toBe(false)
  })

  it('a sequence wider than the pad is not truncated', () => {
    expect(renderNumber('{SEQ:2}', { entity: 'SDL', at: '2026-12-20', seq: 12345 })).toBe('12345')
  })

  it('{PROJECT} with no project renders empty (documented: leaves a double separator)', () => {
    expect(renderNumber('{ENTITY}/{PROJECT}/{SEQ:3}', { entity: 'SDL', at: '2026-12-20', seq: 1 })).toBe('SDL//001')
  })

  it('an invalid configured format falls back to the default, reset junk falls back to fy', () => {
    const entity = { ...ENTITY, numbering: { receipt: { format: '{seq}', reset: 'yearly' as never } } }
    expect(seriesConfig(entity, 'receipt')).toEqual({ format: '{ENTITY}/RECEIPT/{FY}/{SEQ:4}', reset: 'fy' })
  })

  it('reset fy: the counter rolls over at the IST financial-year boundary', async () => {
    const db = fakeDb({ retry: true })
    const call = (at: Date | string) => db.run(tx => nextNumber(tx, id => id, ENTITY, 'receipt', at))
    expect(await call(new Date('2027-03-31T18:29:59.999Z'))).toBe('SDL/RECEIPT/2026-27/0001')
    expect(await call('2027-03-31')).toBe('SDL/RECEIPT/2026-27/0002')
    expect(await call(new Date('2027-03-31T18:30:00.000Z'))).toBe('SDL/RECEIPT/2027-28/0001')
    expect([...db.docs.keys()].sort()).toEqual(['sdl_receipt_2026-27', 'sdl_receipt_2027-28'])
  })

  it("reset 'never': one counter across financial years", async () => {
    const db = fakeDb({ retry: true })
    const entity = { ...ENTITY, numbering: { receipt: { format: '{ENTITY}-{SEQ:3}', reset: 'never' as const } } }
    const call = (at: string) => db.run(tx => nextNumber(tx, id => id, entity, 'receipt', at))
    expect(await call('2027-03-31')).toBe('SDL-001')
    expect(await call('2027-04-01')).toBe('SDL-002')
    expect([...db.docs.keys()]).toEqual(['sdl_receipt_all'])
  })

  it('a corrupt stored seq restarts from 1 instead of producing NaN', async () => {
    const db = fakeDb({ retry: true })
    db.docs.set('sdl_receipt_2026-27', { data: { seq: 'garbage' }, version: 1 })
    expect(await db.run(tx => nextNumber(tx, id => id, ENTITY, 'receipt', '2026-12-20'))).toBe('SDL/RECEIPT/2026-27/0001')
  })

  it('50 concurrent calls under a retrying transaction: no duplicates, no gaps', async () => {
    const db = fakeDb({ retry: true })
    const numbers = await Promise.all(Array.from({ length: 50 }, () => db.run(tx => nextNumber(tx, id => id, ENTITY, 'receipt', '2026-12-20'))))
    const seqs = numbers.map(number => Number(number.split('/').pop())).sort((a, b) => a - b)
    expect(new Set(numbers).size).toBe(50)
    expect(seqs).toEqual(Array.from({ length: 50 }, (_unused, index) => index + 1))
    expect(db.docs.get('sdl_receipt_2026-27')?.data.seq).toBe(50)
    expect(db.retries()).toBeGreaterThan(0)
  })

  it('control: the same 50 calls without retry do collide (the harness has teeth)', async () => {
    const db = fakeDb({ retry: false })
    const numbers = await Promise.all(Array.from({ length: 50 }, () => db.run(tx => nextNumber(tx, id => id, ENTITY, 'receipt', '2026-12-20'))))
    expect(new Set(numbers).size).toBeLessThan(50)
  })

  it('binding: numbering.ts uses number_counters/<counterId>', async () => {
    counterDoc.mockClear()
    const tx = { get: vi.fn(async () => ({ exists: false, data: () => undefined })), set: vi.fn() }
    expect(await nextNumberBound(tx as never, ENTITY, 'demand', '2027-04-01')).toBe('SDL/DEMAND/2027-28/0001')
    expect(COUNTERS).toBe('number_counters')
    expect(counterDoc).toHaveBeenCalledWith('number_counters/sdl_demand_2027-28')
  })

  // BUG numberingLib.ts:62-64 joins raw ids with "_" and never escapes "/". A "/" makes Firestore read it as a sub-path
  // (doc() throws or nests), and "_" lets two counters share one doc: ("a_b","c") and ("a","b_c") both give "a_b_c_<fy>".
  // Fix: escape each part, e.g. const part = (s: string) => encodeURIComponent(s).replace(/_/g, '%5F'), then join with "_".
  it('counterId never contains "/"', () => {
    expect(counterId('sdl', 'opening/balance', '2026-12-20', 'fy')).not.toContain('/')
    expect(counterId('a/b', 'receipt', '2026-12-20', 'never')).not.toContain('/')
  })
  it('counterId is injective when entity or series contain "_"', () => {
    expect(counterId('a_b', 'c', '2026-12-20', 'fy')).not.toBe(counterId('a', 'b_c', '2026-12-20', 'fy'))
  })

  // BUG numberingLib.ts:15-30 + 41-45: with reset 'fy' a format without {FY} repeats numbers in the next FY. {YYYY} is not
  // enough, because an FY spans two calendar years: Jan 2027 issues "2027/0002" (FY 2026-27), and April 2027 issues it again
  // after the reset. Fix: when reset is 'fy', require {FY} in the format (in validateFormat(format, reset) and the
  // entityLib sanitizer), or fall back to the default format.
  it("reset 'fy' with a {YYYY}-only format never repeats a number", async () => {
    const db = fakeDb({ retry: true })
    const entity = { ...ENTITY, numbering: { receipt: { format: '{YYYY}/{SEQ:4}', reset: 'fy' as const } } }
    const issued: string[] = []
    for (const at of ['2026-12-01', '2027-01-10', '2027-01-11', '2027-04-01', '2027-04-02']) issued.push(await db.run(tx => nextNumber(tx, id => id, entity, 'receipt', at)))
    expect(new Set(issued).size).toBe(issued.length)
  })
})

// ---------------------------------------------------------------- P4-03 entityLib
describe('P4-03 entityLib edges', () => {
  it('duplicate ids (also by slug) keep the first one', () => {
    const entities = sanitizeEntities([{ id: 'Alpha Co', name: 'First' }, { id: 'alpha-co', name: 'Second' }, { name: 'Alpha  Co' }])
    expect(entities.map(entity => [entity.id, entity.name])).toEqual([['alpha-co', 'First']])
  })

  it('junk lists and junk items fall back to DEFAULT_ENTITY', () => {
    for (const junk of [null, undefined, 'x', 5, {}, [], [null, 1, 'x', [], { name: '' }, { name: '   ' }, { id: 'x' }]]) {
      const entities = sanitizeEntities(junk)
      expect(entities).toEqual([DEFAULT_ENTITY])
      expect(entities[0]).not.toBe(DEFAULT_ENTITY)
    }
  })

  it('junk fields are coerced, archived kept only when exactly true', () => {
    const [entity] = sanitizeEntities([{ name: ' Regal ', code: 'r-p!', gstin: 123, pan: 'abcde1234fxx', archived: 'true', numbering: 'x' }])
    expect(entity).toMatchObject({ id: 'regal', name: 'Regal', code: 'RP', gstin: '', pan: 'ABCDE1234F', archived: false, numbering: {} })
    expect(sanitizeEntities([{ name: 'Old', archived: true }])[0].archived).toBe(true)
  })

  it('numbering formats go through validateFormat; keys are slugged', () => {
    const [entity] = sanitizeEntities([{ name: 'E', numbering: { 'Opening Balance': { format: ' OB/{SEQ:3} ', reset: 'never' }, bad: { format: '{seq}' }, __proto__x: 5 } }])
    expect(entity.numbering).toEqual({ opening_balance: { format: 'OB/{SEQ:3}', reset: 'never' } })
  })

  it('a project pointing to an archived entity still resolves to it (old documents)', () => {
    const entities = sanitizeEntities([{ id: 'live', name: 'Live' }, { id: 'old', name: 'Old', archived: true }])
    const projectMeta = sanitizeProjectMeta({ rp: { entityId: 'old' } }, entities)
    expect(projectMeta.rp.entityId).toBe('old')
    expect(entityOfProject({ entities, projectMeta }, 'rp').id).toBe('old')
  })

  it('unknown entity ids, missing settings and unknown projects fall back to the default', () => {
    const entities = sanitizeEntities([{ id: 'live', name: 'Live' }])
    expect(sanitizeProjectMeta({ rp: { entityId: 'ghost' } }, entities).rp.entityId).toBe('')
    expect(entityOfProject(null, 'rp').id).toBe(DEFAULT_ENTITY_ID)
    expect(entityOfProject(undefined, 'rp').id).toBe(DEFAULT_ENTITY_ID)
    expect(entityOfProject({ entities: [] }, 'rp').id).toBe(DEFAULT_ENTITY_ID)
    expect(entityOfProject({ entities }, 'nope').id).toBe('live')
    expect(entityOfProject({ entities, projectMeta: {} }, 'constructor').id).toBe('live')
  })

  it('projectMeta junk is dropped', () => {
    expect(sanitizeProjectMeta(null)).toEqual({})
    expect(sanitizeProjectMeta([{ entityId: DEFAULT_ENTITY_ID }])).toEqual({})
    expect(sanitizeProjectMeta({ a: 5, b: null, ' ': {}, c: { entityId: 7, archived: 1 } })).toEqual({ c: { entityId: '', type: '', reraNo: '', archived: false } })
  })

  // BUG entityLib.ts:63 assigns out[id] on a plain {}; the key "__proto__" (JSON.parse makes it an own key) swaps the
  // prototype of the result, so the project vanishes from Object.keys and its fields leak to every lookup. The same
  // pattern is in bookingSettingsLib.ts:142 (sanitizeMap). Fix: skip __proto__/constructor/prototype keys, or build the
  // result with Object.defineProperty / Object.create(null).
  it('a "__proto__" project key does not change the prototype of the result', () => {
    const out = sanitizeProjectMeta(JSON.parse('{"__proto__": {"entityId": "", "type": "villa"}}'))
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect((out as Record<string, unknown>).type).toBeUndefined()
  })

  // BUG entityLib.ts:69 picks the default-id entity even when it is archived and an active entity exists, so new receipts
  // fall back to a closed company. Fix: find(e => e.id === DEFAULT_ENTITY_ID && !e.archived) ?? find(e => !e.archived) ?? ...
  it('an archived default entity is not used as the fallback when an active entity exists', () => {
    const entities = sanitizeEntities([{ id: DEFAULT_ENTITY_ID, name: 'Sterlitee Developers LLP', archived: true }, { id: 'new-co', name: 'New Co' }])
    expect(defaultEntity(entities).id).toBe('new-co')
  })

  it('when every entity is archived, the first is still returned (never undefined)', () => {
    const entities = sanitizeEntities([{ id: 'a', name: 'A', archived: true }, { id: 'b', name: 'B', archived: true }])
    expect(defaultEntity(entities).id).toBe('a')
    expect(defaultEntity([]).id).toBe(DEFAULT_ENTITY_ID)
  })
})

// ---------------------------------------------------------------- P4-04 bookingSettingsLib
describe('P4-04 bookingSettingsLib edges', () => {
  const BUILTIN_IDS = BUILTIN_TEMPLATES.map(template => template.id)

  it('a built-in stored with builtIn:false stays built-in and cannot be removed', () => {
    const settings = sanitizeBookings({ templates: [{ id: 'receipt', label: 'My receipt', builtIn: false }] })
    const receipt = settings.templates.find(template => template.id === 'receipt')
    expect(receipt).toMatchObject({ builtIn: true, label: 'My receipt' })
    expect(removeTemplate(settings, 'receipt').ok).toBe(false)
  })

  it('a custom template colliding with a built-in id edits the built-in; no duplicate ids', () => {
    const settings = sanitizeBookings({ templates: [{ id: 'demand', label: 'Custom demand', body: 'x', series: 'ZZ' }, { id: 'demand', label: 'Second' }] })
    const ids = settings.templates.map(template => template.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(settings.templates.find(template => template.id === 'demand')).toMatchObject({ label: 'Custom demand', builtIn: true, series: 'ZZ' })
  })

  it('all six built-ins are always present, even when the list is junk', () => {
    for (const templates of [undefined, 'x', [null, 5], [{ id: 'possession', hidden: true }]]) {
      expect(sanitizeBookings({ templates }).templates.slice(0, 6).map(template => template.id)).toEqual(BUILTIN_IDS)
    }
  })

  it('custom templates: bad ids or blank labels are dropped; good ones are removable', () => {
    const settings = sanitizeBookings({ templates: [{ id: 'Upper', label: 'U' }, { id: 'a', label: 'Short' }, { id: 'noc', label: '  ' }, { id: ' noc-letter ', label: 'NOC' }] })
    expect(settings.templates.slice(6).map(template => template.id)).toEqual(['noc-letter'])
    const removed = removeTemplate(settings, 'noc-letter')
    expect(removed.ok && removed.settings.templates.map(template => template.id)).toEqual(BUILTIN_IDS)
  })

  it('removeTemplate on an unknown id fails and does not touch the settings', () => {
    const settings = sanitizeBookings({})
    expect(removeTemplate(settings, 'ghost')).toEqual({ ok: false, error: 'Template not found' })
    expect(removeTemplate(settings, '')).toEqual({ ok: false, error: 'Template not found' })
    expect(settings).toEqual(DEFAULT_BOOKINGS)
  })

  // BUG bookingSettingsLib.ts:174 trusts the builtIn flag of the passed settings, so unsanitized data with
  // { id: 'receipt', builtIn: false } lets a built-in be removed. Fix: if (t.builtIn || BUILTIN_TEMPLATES.some(d => d.id === id)).
  it('removeTemplate refuses a built-in id even if the flag says builtIn:false', () => {
    const settings = { ...DEFAULT_BOOKINGS, templates: DEFAULT_BOOKINGS.templates.map(template => ({ ...template, builtIn: false })) }
    expect(removeTemplate(settings, 'receipt').ok).toBe(false)
  })

  it('reminder offsets: negative and huge dropped, fractional floored, duplicates merged, sorted', () => {
    const settings = sanitizeBookings({ reminders: { before: [7, -1, 3.9, 3, 366, 365.5, 1e9, '2', 'x', null, Number.NaN], after: [0, 0, -0.5] } })
    expect(settings.reminders.before).toEqual([2, 3, 7, 365])
    expect(settings.reminders.after).toEqual([0])
  })

  it('ageing buckets: unsorted and duplicated are cleaned; 0 and > 3650 dropped', () => {
    expect(sanitizeBookings({ ageingBuckets: [90, 30, 60, 30, 0, 3651, 3650] }).ageingBuckets).toEqual([30, 60, 90, 3650])
    expect(sanitizeBookings({ ageingBuckets: 'x' }).ageingBuckets).toEqual([30, 60, 90])
  })

  it('dlpMonths: 0 kept, negative clamps to 0, 1000 clamps to 120, junk -> default', () => {
    expect(sanitizeBookings({ dlpMonths: 0 }).dlpMonths).toBe(0)
    expect(sanitizeBookings({ dlpMonths: -5 }).dlpMonths).toBe(0)
    expect(sanitizeBookings({ dlpMonths: 120 }).dlpMonths).toBe(120)
    expect(sanitizeBookings({ dlpMonths: 121 }).dlpMonths).toBe(120)
    expect(sanitizeBookings({ dlpMonths: 1000 }).dlpMonths).toBe(120)
    expect(sanitizeBookings({ dlpMonths: '18' }).dlpMonths).toBe(18)
    expect(sanitizeBookings({ dlpMonths: 'x' }).dlpMonths).toBe(12)
    expect(sanitizeBookings({ dlpMonths: '' }).dlpMonths).toBe(12)
  })

  it("allocationOrder is 'oldest-due' | 'schedule'; old or odd values fall back to 'oldest-due'", () => {
    expect(sanitizeBookings({ allocationOrder: 'schedule' }).allocationOrder).toBe('schedule')
    for (const value of ['fifo', 'manual', 'OLDEST-DUE', ' schedule', 1, null]) expect(sanitizeBookings({ allocationOrder: value }).allocationOrder).toBe('oldest-due')
  })

  it('role defaults use only real role ids; unknown ids are dropped', () => {
    expect(ROLE_IDS).toEqual(['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk'])
    for (const key of ROLE_KEYS) expect(DEFAULT_BOOKINGS.roles[key].every(role => ROLE_IDS.includes(role))).toBe(true)
    const settings = sanitizeBookings({ roles: { confirm: ['admin', 'sales-head', ' gre-desk ', 'admin', 7], certify: 'admin' } })
    expect(settings.roles.confirm).toEqual(['admin', 'gre-desk'])
    expect(settings.roles.certify).toEqual(DEFAULT_BOOKINGS.roles.certify)
    expect(Object.keys(settings.roles).sort()).toEqual([...ROLE_KEYS].sort())
  })

  it('rowTrack / rowNeedsCertification keep only valid values', () => {
    const settings = sanitizeBookings({ rowTrack: { ' r1 ': ' civil ', r2: '', r3: 5 }, rowNeedsCertification: { r1: true, r2: 'yes' } })
    expect(settings.rowTrack).toEqual({ r1: 'civil' })
    expect(settings.rowNeedsCertification).toEqual({ r1: true })
  })

  // BUG bookingSettingsLib.ts:142, same pattern as entityLib.ts:63. The values here are primitives, so the prototype is not
  // swapped, but the "__proto__" row is silently lost. Fix: Object.defineProperty(out, key, { value, enumerable: true, ... }).
  it('a "__proto__" rowTrack key stays an own key and does not change the prototype', () => {
    const settings = sanitizeBookings(JSON.parse('{"rowTrack": {"__proto__": "civil"}, "rowNeedsCertification": {"__proto__": true}}'))
    expect(Object.getPrototypeOf(settings.rowTrack)).toBe(Object.prototype)
    expect(Object.keys(settings.rowTrack)).toEqual(['__proto__'])
  })

  it('sanitize is idempotent on messy input', () => {
    const messy = {
      templates: [{ id: 'receipt', label: '  ', body: 'B', builtIn: false }, { id: 'noc-letter', label: 'NOC', title: '', series: '' }, { id: 'X' }],
      reminders: { before: [9, 1, 1, -3], after: 'x' }, ageingBuckets: [60, 30], dlpMonths: 999, allocationOrder: 'fifo',
      overdueRecipients: [' a@b.c ', 'a@b.c', ''], roles: { confirm: ['hr', 'nobody'] }, rowTrack: { ' k ': ' v ' },
    }
    const once = sanitizeBookings(messy)
    expect(sanitizeBookings(once)).toEqual(once)
    expect(sanitizeBookings(DEFAULT_BOOKINGS)).toEqual(DEFAULT_BOOKINGS)
  })

  it('sanitize never mutates DEFAULT_BOOKINGS / BUILTIN_TEMPLATES through its output', () => {
    const settings = sanitizeBookings({})
    settings.templates[0].label = 'changed'
    settings.roles.confirm.push('hr')
    settings.reminders.before.push(99)
    expect(BUILTIN_TEMPLATES[0].label).toBe('Booking confirmation')
    expect(DEFAULT_BOOKINGS.roles.confirm).toEqual(['admin', 'manager', 'accounts'])
    expect(DEFAULT_BOOKINGS.reminders.before).toEqual([1, 3, 7])
  })
})

// ---------------------------------------------------------------- P4-06 kycLib (Q3: warn only)
describe('P4-06 kycLib edges', () => {
  const docs = [
    { id: 'pan', label: 'PAN', mandatory: true },
    { id: 'aadhaar', label: 'Aadhaar', mandatory: true, buyerTypes: ['individual'] },
    { id: 'gst', label: 'GST', mandatory: true, buyerTypes: ['company'] },
    { id: 'photo', label: 'Photo', mandatory: false },
  ]

  it('a buyer type with no docs requires nothing', () => {
    expect(requiredDocs('trust', [{ id: 'gst', mandatory: true, buyerTypes: ['company'] }])).toEqual([])
    expect(missingKyc({ applicants: [{ buyerType: 'trust' }] }, [{ id: 'gst', mandatory: true, buyerTypes: ['company'] }])).toEqual([])
  })

  it('a doc with an empty buyerTypes list applies to every buyer type (no filter)', () => {
    expect(requiredDocs('nri', [{ id: 'x', mandatory: true, buyerTypes: [] }]).map(doc => doc.id)).toEqual(['x'])
  })

  it('mandatory must be exactly true', () => {
    expect(requiredDocs('individual', [{ id: 'a', mandatory: 'true' as never }, { id: 'b', mandatory: 1 as never }])).toEqual([])
  })

  it('a co-applicant missing documents is reported with a fallback name', () => {
    const customer = {
      applicants: [{ name: 'Ravi', buyerType: 'individual' }, { buyerType: 'individual' }, { name: 'Acme Pvt Ltd', buyerType: 'company' }],
      kyc: { 0: { pan: { status: 'verified' }, aadhaar: { status: 'verified' } }, 2: { pan: { status: 'verified' } } },
    }
    expect(missingKyc(customer, docs)).toEqual([
      { applicant: 1, name: 'Applicant 2', docId: 'pan', label: 'PAN' },
      { applicant: 1, name: 'Applicant 2', docId: 'aadhaar', label: 'Aadhaar' },
      { applicant: 2, name: 'Acme Pvt Ltd', docId: 'gst', label: 'GST' },
    ])
  })

  it('waiver reason limits: blank, whitespace, 300 and 301 characters', () => {
    expect(validateWaiver('').ok).toBe(false)
    expect(validateWaiver('   \n\t ').ok).toBe(false)
    expect(validateWaiver(undefined).ok).toBe(false)
    expect(validateWaiver(42).ok).toBe(false)
    expect(WAIVER_REASON_MAX).toBe(300)
    expect(validateWaiver('r'.repeat(300))).toEqual({ ok: true, reason: 'r'.repeat(300) })
    expect(validateWaiver(`  ${'r'.repeat(300)}  `).ok).toBe(true)
    expect(validateWaiver('r'.repeat(301)).ok).toBe(false)
  })

  it('a waived doc counts as done only with a valid reason', () => {
    const customer = (entry: Record<string, unknown>) => ({ applicants: [{ name: 'Ravi' }], kyc: { 0: { pan: entry } } })
    const panDoc = [docs[0]]
    expect(missingKyc(customer({ status: 'waived', reason: 'NRI, PAN pending' }), panDoc)).toEqual([])
    expect(missingKyc(customer({ status: 'waived', note: 'Old customer' }), panDoc)).toEqual([])
    expect(missingKyc(customer({ status: 'waived', reason: '   ' }), panDoc)).toHaveLength(1)
    expect(missingKyc(customer({ status: 'waived', reason: 'r'.repeat(301) }), panDoc)).toHaveLength(1)
    expect(missingKyc(customer({ status: 'pending' }), panDoc)).toHaveLength(1)
  })

  it('status in unexpected case is not treated as verified (fails safe: the doc is still warned about)', () => {
    for (const status of ['Verified', 'VERIFIED', ' verified', 'Waived']) {
      expect(missingKyc({ applicants: [{ name: 'Ravi' }], kyc: { 0: { pan: { status, reason: 'ok' } } } }, [docs[0]])).toHaveLength(1)
    }
  })

  it('Q3 warn only: the result is informational and states that booking can proceed', () => {
    const warning = kycWarning({ applicants: [{ name: 'Ravi', buyerType: 'individual' }] }, { kycDocs: docs })
    expect(warning.missing.map(item => item.docId)).toEqual(['pan', 'aadhaar'])
    expect(warning.message).toMatch(/can proceed/i)
    expect(Object.keys(warning).sort()).toEqual(['message', 'missing'])
    expect(kycWarning({ applicants: [] }, { kycDocs: docs })).toEqual({ missing: [], message: '' })
  })

  it('kycWarning does not throw on null-ish or shallow junk', () => {
    const junk: unknown[] = [null, undefined, {}, { applicants: null }, { applicants: [null, 5, 'x'] }, { applicants: [{}], kyc: null }, { applicants: [{}], kyc: { 0: null } }, { applicants: [{}], kyc: { 0: { pan: null } } }]
    for (const customer of junk) {
      expect(() => kycWarning(customer as never, { kycDocs: docs })).not.toThrow()
      expect(() => kycWarning(customer as never, null as never)).not.toThrow()
      expect(() => kycWarning(customer as never, { kycDocs: [null, undefined, 5] as never })).not.toThrow()
    }
  })

  // BUG kycLib.ts:18, 31, 45 assume arrays: `(kycDocs || []).filter`, `apps.forEach`, `d.buyerTypes.includes`. Non-array
  // Firestore data (an object, a string, a number) throws, and a throwing warning blocks the booking it must not block (Q3).
  // Fix: Array.isArray guards. kycDocs = Array.isArray(x) ? x : []; apps = Array.isArray(...) ? ... : [];
  // !Array.isArray(d.buyerTypes) || !d.buyerTypes.length || d.buyerTypes.includes(buyerType).
  it('kycWarning never throws on non-array applicants', () => {
    expect(() => kycWarning({ applicants: { 0: { name: 'Ravi' } } } as never, { kycDocs: docs })).not.toThrow()
  })
  it('kycWarning never throws on non-array kycDocs', () => {
    expect(() => kycWarning({ applicants: [{ name: 'Ravi' }] }, { kycDocs: { pan: docs[0] } } as never)).not.toThrow()
  })
  it('kycWarning never throws on non-array buyerTypes', () => {
    expect(() => kycWarning({ applicants: [{ name: 'Ravi', buyerType: 'individual' }] }, { kycDocs: [{ id: 'pan', mandatory: true, buyerTypes: 5 as never }] })).not.toThrow()
  })

  // BUG kycLib.ts:48: the message only gives counts ("2 documents missing for 1 applicant") and names no applicant or document.
  // Fix: add the list, e.g. `... missing: ${missing.map(m => `${m.name}: ${m.label}`).join('; ')}. Booking can proceed.`
  it('kycWarning message names the applicant and the document', () => {
    const warning = kycWarning({ applicants: [{ name: 'Ravi', buyerType: 'individual' }, { name: 'Sita', buyerType: 'individual' }], kyc: { 0: { pan: { status: 'verified' }, aadhaar: { status: 'verified' } }, 1: { pan: { status: 'verified' } } } }, { kycDocs: docs })
    expect(warning.message).toContain('Sita')
    expect(warning.message).toContain('Aadhaar')
  })
})
