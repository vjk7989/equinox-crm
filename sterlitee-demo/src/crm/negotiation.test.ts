import { describe, expect, it } from 'vitest'
import { checkRound, MAX_NOTE, roundFromDoc, sortRounds, type NegotiationRound } from './negotiation'

const valid = { price: '85,00,000', discount: '2,00,000', approver: ' Asha ', note: ' ok ' }

describe('checkRound', () => {
  it('cleans a valid round', () => {
    expect(checkRound(valid)).toEqual({ ok: true, fields: { price: 8500000, discount: 200000, approver: 'Asha', note: 'ok' } })
  })
  it('treats an empty discount as zero', () => {
    expect(checkRound({ ...valid, discount: '' })).toMatchObject({ ok: true, fields: { discount: 0 } })
  })
  it('requires price and approver', () => {
    const result = checkRound({ price: '', discount: '', approver: '', note: '' })
    expect(result).toMatchObject({ ok: false, errors: { price: expect.any(String), approver: expect.any(String) } })
  })
  it('rejects negative, non-numeric and oversized values', () => {
    expect(checkRound({ ...valid, discount: 'abc' })).toMatchObject({ ok: false, errors: { discount: expect.any(String) } })
    expect(checkRound({ ...valid, price: '-5' })).toMatchObject({ ok: false, errors: { price: expect.any(String) } })
    expect(checkRound({ ...valid, discount: '9000000' })).toMatchObject({ ok: false, errors: { discount: expect.any(String) } })
    expect(checkRound({ ...valid, note: 'x'.repeat(MAX_NOTE + 1) })).toMatchObject({ ok: false, errors: { note: expect.any(String) } })
  })
})

describe('sortRounds', () => {
  const round = (id: string, created: string): NegotiationRound => ({ id, price: 1, discount: 0, approver: 'a', note: '', by: 'x', created })
  it('lists oldest first and keeps ties stable', () => {
    const list = [round('c', '2026-12-03T00:00:00Z'), round('a', '2026-12-01T00:00:00Z'), round('b', '2026-12-01T00:00:00Z')]
    expect(sortRounds(list).map(item => item.id)).toEqual(['a', 'b', 'c'])
    expect(list[0].id).toBe('c')
  })
})

describe('roundFromDoc', () => {
  it('turns a server timestamp into ISO text', () => {
    const doc = roundFromDoc('r1', { price: 5, discount: 1, approver: 'A', note: 'n', by: 'x@y.z', created: { toDate: () => new Date('2026-12-01T00:00:00Z') } })
    expect(doc).toMatchObject({ id: 'r1', price: 5, created: '2026-12-01T00:00:00.000Z' })
  })
})
