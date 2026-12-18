import { describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: vi.fn() }))

const { activateInvited } = await import('./accessSync')

const doc = { roles: [], users: [{ name: 'A', email: 'a@x.com', roleId: 'sales', status: 'Invited' }, { name: 'D', email: 'd@x.com', roleId: 'sales', status: 'Deactivated' }], overrides: { 'admin@x.com': { status: 'Invited' }, 'off@x.com': { status: 'Deactivated' } }, removed: [] }

describe('activateInvited', () => {
  it('flips an invited custom user to Active', () => {
    const next = activateInvited(doc, 'a@x.com') as typeof doc
    expect(next.users[0].status).toBe('Active')
    expect(next.users[1].status).toBe('Deactivated')
    expect(doc.users[0].status).toBe('Invited')
  })

  it('flips an invited built-in override', () => {
    const next = activateInvited(doc, 'admin@x.com') as typeof doc
    expect(next.overrides['admin@x.com']).toEqual({ status: 'Active' })
  })

  it('never reactivates a Deactivated user', () => {
    expect(activateInvited(doc, 'd@x.com')).toBeNull()
    expect(activateInvited(doc, 'off@x.com')).toBeNull()
  })

  it('is idempotent and ignores unknown emails and bad documents', () => {
    const once = activateInvited(doc, 'a@x.com')
    expect(activateInvited(once, 'a@x.com')).toBeNull()
    expect(activateInvited(doc, 'nobody@x.com')).toBeNull()
    expect(activateInvited(undefined, 'a@x.com')).toBeNull()
    expect(activateInvited('x', 'a@x.com')).toBeNull()
    expect(activateInvited({}, 'a@x.com')).toBeNull()
  })
})
