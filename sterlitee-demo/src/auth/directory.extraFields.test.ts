import { describe, expect, it } from 'vitest'
import { buildDirectory, sanitizeAccessData, setUserStatus, addUser } from './directory'

const raw = { roles: [], overrides: {}, removed: [], users: [
  { name: 'QA One', email: 'qa1@sterlitee.com', roleId: 'admin', status: 'Active', qaTest: true },
  { name: 'QA Two', email: 'qa2@sterlitee.com', roleId: 'admin', status: 'Invited', qaTest: true, note: 'x' },
] }

describe('access users keep extra fields', () => {
  it('sanitize keeps unknown fields but still normalises known ones', () => {
    const data = sanitizeAccessData({ ...raw, users: [{ ...raw.users[0], email: ' QA1@Sterlitee.com ' }] })
    expect(data.users[0]).toMatchObject({ email: 'qa1@sterlitee.com', qaTest: true })
  })
  it('invite then deactivate keeps qaTest on every entry', () => {
    let data = sanitizeAccessData(raw)
    data = addUser(data, { name: 'New', email: 'new@sterlitee.com', roleId: 'admin', status: 'Invited' })
    const target = buildDirectory(data).users.find(u => u.email === 'qa2@sterlitee.com')!
    data = sanitizeAccessData(JSON.parse(JSON.stringify(setUserStatus(data, target, 'Deactivated'))))
    expect(data.users.find(u => u.email === 'qa2@sterlitee.com')).toMatchObject({ status: 'Deactivated', qaTest: true, note: 'x' })
    expect(data.users.find(u => u.email === 'qa1@sterlitee.com')?.qaTest).toBe(true)
  })
})
