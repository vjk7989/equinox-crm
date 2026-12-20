import { describe, expect, it } from 'vitest'
import { counterId, entityCode, nextNumber, renderNumber, seriesConfig, validateFormat, type CounterTx } from './numberingLib'

// Fake store with optimistic transactions: a commit fails and retries if a counter it read has since changed.
function fakeDb() {
  const store = new Map<string, Record<string, unknown>>()
  const version = new Map<string, number>()
  async function run<T>(body: (tx: CounterTx) => Promise<T>): Promise<T> {
    for (;;) {
      const reads = new Map<string, number>()
      const writes = new Map<string, Record<string, unknown>>()
      const tx: CounterTx = {
        async get(ref) { const id = ref as string; reads.set(id, version.get(id) ?? 0); await Promise.resolve(); const data = store.get(id); return { exists: !!data, data: () => data } },
        set(ref, data) { writes.set(ref as string, data) },
      }
      const result = await body(tx)
      if ([...reads].every(([id, v]) => (version.get(id) ?? 0) === v)) {
        writes.forEach((data, id) => { store.set(id, data); version.set(id, (version.get(id) ?? 0) + 1) })
        return result
      }
    }
  }
  return { store, run }
}
const entity = { id: 'sterlitee-developers-llp', name: 'Sterlitee Developers LLP', numbering: { receipt: { format: '{ENTITY}/RCT/{FY}/{SEQ:4}', reset: 'fy' as const } } }
const ref = (id: string) => id

describe('validateFormat', () => {
  it('accepts known tokens with one SEQ', () => {
    for (const ok of ['{ENTITY}/{PROJECT}/{FY}/{YYYY}{MM}-{SEQ:5}', '{SEQ}', 'X-{SEQ:10}']) expect(validateFormat(ok)).toEqual({ ok: true })
  })
  it('rejects missing/duplicate SEQ, unknown tokens, bad width, braces', () => {
    for (const bad of ['{ENTITY}', '{SEQ}{SEQ}', '{FOO}-{SEQ}', '{SEQ:0}', '{SEQ:11}', '{SEQ', 'a}{SEQ}', '', 5, '{seq}']) expect(validateFormat(bad).ok).toBe(false)
  })
})

describe('renderNumber', () => {
  it('fills tokens in IST', () => {
    expect(renderNumber('{ENTITY}/{PROJECT}/{FY}/{YYYY}{MM}/{SEQ:4}', { entity: 'SDL', project: 'LNJ', at: '2027-03-31', seq: 7 })).toBe('SDL/LNJ/2026-27/202703/0007')
    expect(renderNumber('{SEQ:2}', { entity: 'E', at: '2026-04-01', seq: 123 })).toBe('123')
  })
  it('throws on invalid format', () => expect(() => renderNumber('{X}', { entity: 'E', at: '2026-04-01', seq: 1 })).toThrow())
})

describe('config', () => {
  it('derives entity code and falls back to a default format', () => {
    expect(entityCode(entity)).toBe('SDL')
    expect(entityCode({ id: 'abc-d', code: 'zz' })).toBe('ZZ')
    expect(seriesConfig(entity, 'booking')).toEqual({ format: '{ENTITY}/BOOKING/{FY}/{SEQ:4}', reset: 'fy' })
    expect(seriesConfig({ id: 'e', numbering: { x: { format: 'bad' } } }, 'x').format).toBe('{ENTITY}/X/{FY}/{SEQ:4}')
  })
  it('counterId follows the reset setting', () => {
    expect(counterId('e', 'receipt', '2026-12-20', 'fy')).toBe('e_receipt_2026-27')
    expect(counterId('e', 'receipt', '2026-12-20', 'never')).toBe('e_receipt_all')
  })
})

describe('nextNumber', () => {
  it('increments sequentially', async () => {
    const db = fakeDb()
    const a = await db.run(tx => nextNumber(tx, ref, entity, 'receipt', '2026-12-20'))
    const b = await db.run(tx => nextNumber(tx, ref, entity, 'receipt', '2026-12-21'))
    expect([a, b]).toEqual(['SDL/RCT/2026-27/0001', 'SDL/RCT/2026-27/0002'])
  })
  it('two concurrent calls never get the same number', async () => {
    const db = fakeDb()
    const results = await Promise.all(Array.from({ length: 10 }, () => db.run(tx => nextNumber(tx, ref, entity, 'receipt', '2026-12-20'))))
    expect(new Set(results).size).toBe(10)
    expect(db.store.get('sterlitee-developers-llp_receipt_2026-27')?.seq).toBe(10)
  })
  it('resets per financial year, never when reset is never', async () => {
    const db = fakeDb()
    await db.run(tx => nextNumber(tx, ref, entity, 'receipt', '2027-03-31'))
    expect(await db.run(tx => nextNumber(tx, ref, entity, 'receipt', '2027-04-01'))).toBe('SDL/RCT/2027-28/0001')
    const forever = { ...entity, numbering: { receipt: { format: '{SEQ:3}', reset: 'never' as const } } }
    await db.run(tx => nextNumber(tx, ref, forever, 'receipt', '2027-03-31'))
    expect(await db.run(tx => nextNumber(tx, ref, forever, 'receipt', '2028-05-01'))).toBe('002')
  })
  it('keeps counters separate per entity and series', async () => {
    const db = fakeDb()
    await db.run(tx => nextNumber(tx, ref, entity, 'receipt', '2026-12-20'))
    expect(await db.run(tx => nextNumber(tx, ref, entity, 'demand', '2026-12-20'))).toBe('SDL/DEMAND/2026-27/0001')
    expect(await db.run(tx => nextNumber(tx, ref, { id: 'other' }, 'receipt', '2026-12-20'))).toBe('OTHER/RECEIPT/2026-27/0001')
  })
})
