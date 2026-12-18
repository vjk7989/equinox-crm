import { describe, expect, it } from 'vitest'
import { assigneePatch, assigneeValue } from './staff'

const staff = [{ email: 'ravi@x.com', name: 'Ravi' }, { email: 'meera@x.com', name: 'Meera' }]

describe('assignee by email, shown by name (#15, #21)', () => {
  it('uses execEmail when it is a current staff member', () => {
    expect(assigneeValue({ exec: 'Old Name', execEmail: 'Meera@X.com' }, staff)).toBe('meera@x.com')
  })

  it('falls back to matching the stored name for older records', () => {
    expect(assigneeValue({ exec: 'Ravi' }, staff)).toBe('ravi@x.com')
  })

  it('keeps an unknown legacy name as its own value', () => {
    expect(assigneeValue({ exec: 'Gone Person' }, staff)).toBe('Gone Person')
  })

  it('picking a person sets exec and execEmail together; an unknown value changes nothing', () => {
    expect(assigneePatch(staff, 'meera@x.com')).toEqual({ exec: 'Meera', execEmail: 'meera@x.com' })
    expect(assigneePatch(staff, 'Gone Person')).toEqual({})
  })
})
