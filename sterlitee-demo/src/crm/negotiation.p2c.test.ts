import { describe, expect, it } from 'vitest'
import { checkRound, MAX_APPROVER, MAX_NOTE, roundFromDoc, sortRounds, type NegotiationRound } from './negotiation'

// OA2.9 edge cases: the round form check, ordering and reading stored rounds.
const valid = { price: '8500000', discount: '200000', approver: 'Asha', note: '' }
const round = (id: string, created: string): NegotiationRound => ({ id, price: 1, discount: 0, approver: 'A', note: '', by: 'a@x.com', created })

describe('checkRound edges', () => {
  it('reads rupee formatting: symbol, Indian commas and spaces', () => {
    expect(checkRound({ ...valid, price: '₹ 85,00,000', discount: '2,00,000' })).toEqual({ ok: true, fields: { price: 8500000, discount: 200000, approver: 'Asha', note: '' } })
  })
  it('a negative discount is rejected', () => {
    expect(checkRound({ ...valid, discount: '-1' })).toMatchObject({ ok: false, errors: { discount: expect.any(String) } })
  })
  it('discount equal to the price is allowed; one rupee more is not', () => {
    expect(checkRound({ ...valid, price: '100', discount: '100' }).ok).toBe(true)
    expect(checkRound({ ...valid, price: '100', discount: '101' })).toMatchObject({ ok: false, errors: { discount: expect.any(String) } })
  })
  it('an empty discount is 0', () => {
    expect(checkRound({ ...valid, discount: '  ' })).toMatchObject({ ok: true, fields: { discount: 0 } })
    expect(checkRound({ ...valid, discount: null })).toMatchObject({ ok: true, fields: { discount: 0 } })
  })
  it('Infinity and NaN prices are rejected', () => {
    expect(checkRound({ ...valid, price: 'Infinity' }).ok).toBe(false)
    expect(checkRound({ ...valid, price: Number.NaN }).ok).toBe(false)
    expect(checkRound({ ...valid, price: '1e400' }).ok).toBe(false)
  })
  it('a price that rounds to 0 is rejected; 0.5 rounds up to 1', () => {
    expect(checkRound({ ...valid, price: '0.4', discount: '' }).ok).toBe(false)
    expect(checkRound({ ...valid, price: '0.5', discount: '' })).toMatchObject({ ok: true, fields: { price: 1 } })
  })
  it('a huge finite price is stored as a whole number', () => {
    const result = checkRound({ ...valid, price: '1e15', discount: '' })
    expect(result).toMatchObject({ ok: true, fields: { price: 1e15 } })
  })
  it('approver and note length limits, both sides; note is trimmed first', () => {
    expect(checkRound({ ...valid, approver: 'a'.repeat(MAX_APPROVER) }).ok).toBe(true)
    expect(checkRound({ ...valid, approver: 'a'.repeat(MAX_APPROVER + 1) })).toMatchObject({ ok: false, errors: { approver: expect.any(String) } })
    expect(checkRound({ ...valid, note: 'n'.repeat(MAX_NOTE) + '   ' }).ok).toBe(true)
    expect(checkRound({ ...valid, note: 'n'.repeat(MAX_NOTE + 1) })).toMatchObject({ ok: false, errors: { note: expect.any(String) } })
  })
  it('a whitespace-only approver counts as missing', () => {
    expect(checkRound({ ...valid, approver: '   ' })).toMatchObject({ ok: false, errors: { approver: expect.any(String) } })
  })
  it('the checked fields carry only the four form keys (by and created are added by the panel)', () => {
    const result = checkRound(valid)
    expect(result.ok && Object.keys(result.fields).sort()).toEqual(['approver', 'discount', 'note', 'price'])
  })
})

describe('sortRounds / roundFromDoc edges', () => {
  it('sorts oldest first across different days and keeps stored order on ties', () => {
    const sorted = sortRounds([round('c', '2026-12-19T10:00:00.000Z'), round('a', '2026-12-18T10:00:00.000Z'), round('b1', '2026-12-19T10:00:00.000Z')])
    expect(sorted.map(item => item.id)).toEqual(['a', 'c', 'b1'])
  })
  it('does not mutate the input array', () => {
    const input = [round('b', '2026-12-19'), round('a', '2026-12-18')]
    sortRounds(input)
    expect(input.map(item => item.id)).toEqual(['b', 'a'])
  })
  it('reads a Firestore Timestamp, a string, and a missing time', () => {
    expect(roundFromDoc('r', { created: { toDate: () => new Date('2026-12-19T00:00:00Z') } }).created).toBe('2026-12-19T00:00:00.000Z')
    expect(roundFromDoc('r', { created: '2026-12-19' }).created).toBe('2026-12-19')
    expect(roundFromDoc('r', { created: null }).created).toBe('')
  })
  it('a malformed stored round reads as zeros and empty text instead of throwing', () => {
    expect(roundFromDoc('r', { price: 'abc', discount: undefined })).toEqual({ id: 'r', price: 0, discount: 0, approver: '', note: '', by: '', created: '' })
  })
})
