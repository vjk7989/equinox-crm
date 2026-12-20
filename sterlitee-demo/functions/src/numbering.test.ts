import { describe, expect, it, vi } from 'vitest'

const doc = vi.fn((id: string) => ({ id }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({ collection: (name: string) => ({ doc: (id: string) => doc(`${name}/${id}`) }) }) }))

import { COUNTERS, nextNumber } from './numbering'

describe('numbering binding', () => {
  it('uses number_counters docs inside the given transaction', async () => {
    const set = vi.fn()
    const tx = { get: vi.fn(async () => ({ exists: true, data: () => ({ seq: 41 }) })), set }
    const number = await nextNumber(tx as never, { id: 'sterlitee-developers-llp', name: 'Sterlitee Developers LLP' }, 'receipt', '2026-12-20')
    expect(COUNTERS).toBe('number_counters')
    expect(number).toBe('SDL/RECEIPT/2026-27/0042')
    expect(doc).toHaveBeenCalledWith('number_counters/sterlitee-developers-llp_receipt_2026-27')
    expect(set).toHaveBeenCalledWith({ id: 'number_counters/sterlitee-developers-llp_receipt_2026-27' }, expect.objectContaining({ seq: 42 }))
  })
})
