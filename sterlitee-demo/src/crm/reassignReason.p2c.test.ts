import { describe, expect, it } from 'vitest'
import { DEFAULT_ASSIGN, reasonError, sanitizeAssign } from '../../functions/src/crm/assignLib'

// Dev B: the single-lead reassign on the record page asks for a reason only when the admin setting is on.
describe('reassign reason', () => {
  const on = { ...DEFAULT_ASSIGN, requireReason: true }
  const off = { ...DEFAULT_ASSIGN, requireReason: false }
  it('required by default', () => {
    expect(DEFAULT_ASSIGN.requireReason).toBe(true)
    expect(sanitizeAssign(undefined).requireReason).toBe(true)
  })
  it('setting on: empty, spaces, tabs and newlines are rejected', () => {
    for (const reason of ['', ' ', '\t', '\n \r\n']) expect(reasonError(on, reason)).not.toBe('')
  })
  it('setting on: a one-character reason is enough', () => {
    expect(reasonError(on, 'x')).toBe('')
    expect(reasonError(on, '  on leave  ')).toBe('')
  })
  it('setting off: no reason needed', () => {
    expect(reasonError(off, '')).toBe('')
  })
  it('a stored non-boolean setting falls back to required, a stored false is kept', () => {
    expect(sanitizeAssign({ requireReason: 'no' }).requireReason).toBe(true)
    expect(sanitizeAssign({ requireReason: 0 }).requireReason).toBe(true)
    expect(sanitizeAssign({ requireReason: false }).requireReason).toBe(false)
  })
})
