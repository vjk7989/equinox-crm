import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildDirectory, sanitizeAccessData } from '../auth/directory'
import { assigneePatch, assigneeValue, pickableStaff } from './staff'

// QA-01: every staff picker keeps Active and Invited users, drops Deactivated, and matches email case-insensitively.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const user = (email: string, status: string, name = email.split('@')[0]) => ({ email, name, status })

describe('QA-01 pickableStaff', () => {
  it('keeps Active and Invited, drops Deactivated', () => {
    expect(pickableStaff([user('a@x.com', 'Active'), user('i@x.com', 'Invited'), user('d@x.com', 'Deactivated')]).map(s => s.email)).toEqual(['a@x.com', 'i@x.com'])
  })

  it('empty list gives no staff', () => expect(pickableStaff([])).toEqual([]))

  it('all Deactivated gives no staff', () => expect(pickableStaff([user('d@x.com', 'Deactivated'), user('e@x.com', 'Deactivated')])).toEqual([]))

  it('keeps input order (Invited first stays first)', () => {
    expect(pickableStaff([user('i@x.com', 'Invited'), user('a@x.com', 'Active')]).map(s => s.email)).toEqual(['i@x.com', 'a@x.com'])
  })

  it('unknown / missing / blank statuses are not pickable', () => {
    expect(pickableStaff([user('s@x.com', 'Suspended'), user('b@x.com', ''), { email: 'm@x.com', name: 'M', status: undefined as unknown as string }])).toEqual([])
  })

  it('upper-case and padded emails come out trimmed and lower-case', () => {
    expect(pickableStaff([user('  Ravi.K@X.COM ', 'Active', 'Ravi')])).toEqual([{ email: 'ravi.k@x.com', name: 'Ravi' }])
  })

  it('an Invited person can be assigned by a mixed-case pick', () => {
    const staff = pickableStaff([user('Meera@X.com', 'Invited', 'Meera')])
    expect(assigneePatch(staff, 'MEERA@x.COM')).toEqual({ exec: 'Meera', execEmail: 'meera@x.com' })
    expect(assigneeValue({ execEmail: 'meera@x.com' }, staff)).toBe('meera@x.com')
  })

  it('a Deactivated person cannot be assigned even by exact email', () => {
    const staff = pickableStaff([user('gone@x.com', 'Deactivated', 'Gone')])
    expect(assigneePatch(staff, 'gone@x.com')).toEqual({})
  })

  it('the same person stored twice with different email case is listed once', () => {
    const staff = pickableStaff([user('Ravi@x.com', 'Active', 'Ravi'), user('ravi@X.com', 'Invited', 'Ravi')])
    expect(staff.map(s => s.email)).toEqual(['ravi@x.com'])
  })
})

describe('QA-01 directory pipeline into pickableStaff', () => {
  it('stored Invited users survive sanitize + buildDirectory and are pickable', () => {
    const data = sanitizeAccessData({ users: [{ name: 'Neha', email: 'NEHA@x.com', roleId: 'executive', status: 'Invited' }, { name: 'Old', email: 'old@x.com', roleId: 'executive', status: 'Deactivated' }] })
    const staff = pickableStaff(buildDirectory(data).users)
    expect(staff).toContainEqual({ email: 'neha@x.com', name: 'Neha' })
    expect(staff.some(s => s.email === 'old@x.com')).toBe(false)
  })

  it('duplicate stored users that differ only by email case do not produce duplicate picker entries', () => {
    const data = sanitizeAccessData({ users: [{ name: 'Ravi', email: 'Ravi@x.com', roleId: 'executive', status: 'Active' }, { name: 'Ravi', email: 'ravi@x.com', roleId: 'executive', status: 'Invited' }] })
    const emails = pickableStaff(buildDirectory(data).users).map(s => s.email).filter(email => email === 'ravi@x.com')
    expect(emails).toHaveLength(1)
  })
})

describe('QA-01 every picker draws from pickableStaff', () => {
  const app = read('../App.tsx')
  it('App builds staff from pickableStaff(directory.users)', () => expect(app).toMatch(/const staff\s*:\s*Staff\[\]\s*=\s*pickableStaff\(directory\.users\)/))
  it('names for Sales Team / schedule "For" / visit exec are derived from that staff list', () => {
    expect(app).toMatch(/const EN = staff\.map\(person => person\.name\)/)
    expect(app).toMatch(/<Team store=\{store\} names=\{EN\} \/>/)
    expect(app).toMatch(/<ScheduleModal[^\n]*staffNames=\{EN\}/)
    expect(app).toMatch(/withExecs\(baseCfg, staff\)/)
  })
  it('no picker in App filters users by status === \'Active\' alone', () => expect(app).not.toMatch(/status === 'Active'(?! \|\| [a-z.]*status === 'Invited')/))

  const homes = read('../pages/Homes.tsx')
  const offboardOptions = homes.split('\n').find(line => /const options = users\.filter/.test(line)) ?? ''
  it('offboard reassign list excludes Deactivated users and the leaving person', () => {
    expect(offboardOptions).toMatch(/status !== 'Deactivated'/)
    expect(offboardOptions).toMatch(/item\.email !== user\.email|toLowerCase/)
  })
  it('offboard reassign list compares the leaving person\'s email case-insensitively', () => expect(offboardOptions).toMatch(/toLowerCase\(\)/))
})
