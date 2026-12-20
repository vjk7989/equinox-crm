import { describe, expect, it } from 'vitest'
import { reassignOutcome } from './bulkActions'
import { DEFAULT_ASSIGN } from '../../functions/src/crm/assignLib'

const person = { email: 'asha@sterlitee.com', name: 'Asha' }

describe('reassignOutcome (single lead reassignment)', () => {
  it('refuses a blank reason when one is required', () => {
    expect(reassignOutcome({ ...DEFAULT_ASSIGN, requireReason: true }, person, '   ')).toEqual({ error: expect.stringMatching(/reason/i) })
  })
  it('writes owner and reassignReason exactly like bulk assign', () => {
    const out = reassignOutcome({ ...DEFAULT_ASSIGN, requireReason: true }, person, '  Asha owns this area  ')
    expect(out).toEqual({ changes: { exec: 'Asha', execEmail: 'asha@sterlitee.com', reassignReason: 'Asha owns this area' } })
  })
  it('allows an empty reason when not required and writes none', () => {
    expect(reassignOutcome({ ...DEFAULT_ASSIGN, requireReason: false }, person, '')).toEqual({ changes: { exec: 'Asha', execEmail: 'asha@sterlitee.com' } })
  })
  it('trims the reason to 300 characters', () => {
    const out = reassignOutcome(DEFAULT_ASSIGN, person, 'x'.repeat(400)) as { changes: { reassignReason: string } }
    expect(out.changes.reassignReason).toHaveLength(300)
  })
})
