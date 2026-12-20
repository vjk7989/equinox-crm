import { describe, expect, it } from 'vitest'
import { authSignedIn, buildPlan, flipInvited } from '../m10-access-activate.mjs'

const access = () => ({ doc: { users: [
  { email: 'a@x.com', status: 'Invited' }, { email: ' B@X.com ', status: 'Invited' }, { email: 'c@x.com', status: 'Deactivated' }, { email: 'd@x.com', status: 'Invited' }, { email: 'e@x.com', status: 'Active' },
], overrides: { 'F@x.com': { status: 'Invited' } } } })

describe('m10 flipInvited', () => {
  it('flips signed-in Invited users, case/space-insensitive, incl. overrides', () => {
    const { doc, flipped } = flipInvited(access().doc, new Set(['a@x.com', 'b@x.com', 'f@x.com']))
    expect(doc.users.map(u => u.status)).toEqual(['Active', 'Active', 'Deactivated', 'Invited', 'Active'])
    expect(doc.overrides['F@x.com'].status).toBe('Active')
    expect(flipped).toHaveLength(3)
  })
  it('never touches Deactivated or never-signed-in users', () => {
    const { doc } = flipInvited(access().doc, new Set(['c@x.com']))
    expect(doc).toBeNull()
  })
  it('handles junk input', () => {
    expect(flipInvited(null, new Set(['a@x.com'])).doc).toBeNull()
    expect(flipInvited({ users: 'x' }, new Set(['a@x.com'])).doc).toBeNull()
  })
})

describe('m10 buildPlan', () => {
  it('uses login log entries and Auth sign-ins; a re-run finds 0', () => {
    const logs = [{ id: '1', data: { event: 'login', email: 'A@x.com' } }, { id: '2', data: { event: 'logout', email: 'd@x.com' } }]
    const plan = buildPlan({ access: access(), logs, authEmails: ['b@x.com'] })
    expect(plan.report.flipped).toHaveLength(2)
    expect(plan.writes).toHaveLength(1)
    const again = buildPlan({ access: { doc: { users: [{ email: 'a@x.com', status: 'Active' }] } }, logs, authEmails: [] })
    expect(again.writes).toHaveLength(0)
  })
  it('authSignedIn pages and skips never-signed-in accounts', async () => {
    const pages = [{ users: [{ email: 'A@x.com', lastLoginAt: '5' }, { email: 'n@x.com' }], nextPageToken: 't' }, { users: [{ email: 'z@x.com', lastLoginAt: '0' }, { email: 'b@x.com', lastLoginAt: '9' }] }]
    let i = 0
    expect(await authSignedIn(async () => pages[i++])).toEqual(['a@x.com', 'b@x.com'])
  })
})
