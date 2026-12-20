import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))

import { findMergeCandidates, mergePreview } from './mergeLeadsClient'

describe('mergePreview', () => {
  it('keeps the primary value unless it is blank and skips bookkeeping keys', () => {
    const rows = mergePreview({ id: 'A', name: 'Ravi', email: '', status: 'new' }, { id: 'B', name: 'R', email: 'r@x.com', phone: '98', status: 'lost' })
    expect(rows.map(row => [row.key, row.winner])).toEqual([['name', 'primary'], ['email', 'other'], ['phone', 'other']])
  })
})

describe('findMergeCandidates', () => {
  const leads = [{ id: 'A', name: 'Ravi' }, { id: 'B', name: 'Ravi Kumar', phone: '98765 43210' }, { id: 'C', name: 'Ravi X', archived: true }, { id: 'D', name: 'Ravi Y', mergedInto: 'A' }]
  it('excludes the kept, archived and merged leads', () => expect(findMergeCandidates(leads, 'A', 'ravi').map(lead => lead.id)).toEqual(['B']))
  it('matches phone digits and ignores one-letter searches', () => {
    expect(findMergeCandidates(leads, 'A', '98765').map(lead => lead.id)).toEqual(['B'])
    expect(findMergeCandidates(leads, 'A', 'r')).toEqual([])
  })
})
