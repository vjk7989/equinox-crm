import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AssigneeOptions, assigneePatch, assigneeValue, pickableStaff, type Staff } from './staff'

// A6: assignee options are active users by email (lower-case) labelled by name; picking one sets exec + execEmail.
const staff: Staff[] = [{ email: 'ravi@x.com', name: 'Ravi Kumar' }, { email: 'meera@x.com', name: 'Meera' }]
const options = (record: Record<string, unknown>, people: Staff[] = staff) =>
  [...renderToStaticMarkup(createElement('select', null, createElement(AssigneeOptions, { record, staff: people }))).matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map(match => ({ value: match[1], label: match[2] }))

describe('A6 assignee options', () => {
  it('value is the email, label is the name', () => {
    expect(options({ execEmail: 'ravi@x.com' })).toEqual([{ value: 'ravi@x.com', label: 'Ravi Kumar' }, { value: 'meera@x.com', label: 'Meera' }])
  })

  it('legacy name-only exec not in staff still displays as an extra option', () => {
    const list = options({ exec: 'Old Exec' })
    expect(list[0]).toEqual({ value: 'Old Exec', label: 'Old Exec' })
    expect(list).toHaveLength(3)
  })

  it('legacy name-only exec that matches a staff name resolves to that email, no extra option', () => {
    expect(assigneeValue({ exec: 'Meera' }, staff)).toBe('meera@x.com')
    expect(options({ exec: 'Meera' })).toHaveLength(2)
  })

  it('a deactivated person (execEmail not in staff) still shows the stored name, never the bare email', () => {
    const list = options({ exec: 'Gone Person', execEmail: 'gone@x.com' })
    expect(list.some(option => option.label === 'Gone Person')).toBe(true)
  })

  it('unassigned record: no blank extra option', () => {
    expect(options({})).toHaveLength(2)
    expect(assigneeValue({}, staff)).toBe('')
  })

  it('execEmail in mixed case matches the staff member', () => {
    expect(assigneeValue({ execEmail: '  RAVI@X.COM' .trim() }, staff)).toBe('ravi@x.com')
  })

  it('empty staff list: legacy assignee still shown', () => {
    expect(options({ exec: 'Ravi' }, [])).toEqual([{ value: 'Ravi', label: 'Ravi' }])
  })

  it('names with HTML are escaped', () => {
    expect(renderToStaticMarkup(createElement(AssigneeOptions, { record: {}, staff: [{ email: 'a@x.com', name: '<b>A</b>' }] }))).not.toContain('<b>')
  })
})

describe('A6 assigneePatch', () => {
  it('sets both exec and execEmail', () => expect(assigneePatch(staff, 'meera@x.com')).toEqual({ exec: 'Meera', execEmail: 'meera@x.com' }))
  it('unknown email changes nothing', () => expect(assigneePatch(staff, 'nobody@x.com')).toEqual({}))
  it('a legacy name value (from the extra option) changes nothing', () => expect(assigneePatch(staff, 'Old Exec')).toEqual({}))
  it('upper-case pick still resolves', () => expect(assigneePatch(staff, 'MEERA@X.COM')).toEqual({ exec: 'Meera', execEmail: 'meera@x.com' }))
})

describe('A6 staff list is built from pickable (Active or Invited) users with lower-case emails', () => {
  const app = readFileSync(fileURLToPath(new URL('../App.tsx', import.meta.url)), 'utf8')
  const line = app.split('\n').find(text => /const staff\s*:\s*Staff\[\]/.test(text)) ?? ''
  it('uses pickableStaff, which keeps Active and Invited', () => expect(line).toMatch(/pickableStaff\(directory\.users\)/))
  it('pickableStaff lower-cases the email used as the option value', () => expect(pickableStaff([{ email: ' A@X.com', name: 'A', status: 'Invited' }])[0].email).toBe('a@x.com'))
})
