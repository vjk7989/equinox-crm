import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = createFake()
const users = new Map<string, { uid: string; email: string; disabled?: boolean; customClaims?: Record<string, unknown> }>()
const auth = {
  getUserByEmail: async (email: string) => { const user = users.get(email); if (!user) throw Object.assign(new Error('none'), { code: 'auth/user-not-found' }); return user },
  getUser: async (uid: string) => [...users.values()].find(user => user.uid === uid)!,
  createUser: async ({ email }: { email: string }) => { const user = { uid: `u-${users.size + 1}`, email }; users.set(email, user); return user },
  updateUser: async (uid: string, patch: { disabled?: boolean }) => { Object.assign([...users.values()].find(user => user.uid === uid)!, patch) },
  setCustomUserClaims: async (uid: string, claims: Record<string, unknown>) => { [...users.values()].find(user => user.uid === uid)!.customClaims = claims },
  generateSignInWithEmailLink: async (email: string) => `https://link.test/?e=${email}`,
}
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})

const { portalInvite, portalRevoke } = (await import('./portal')) as unknown as Record<'portalInvite' | 'portalRevoke', (r: unknown) => Promise<any>>
const call = (email: string, data: unknown) => ({ auth: authed(email), data })
const mails = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('mail_outbox/')).map(([, data]) => data)

beforeEach(() => {
  fake.docs.clear()
  users.clear()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Asha', email: 'Asha@Buyer.com' }] })
})

describe('portalInvite', () => {
  it('creates the user, sets the claim, queues the link mail and never touches the allowlist', async () => {
    const result = await portalInvite(call('adm@x.com', { customerId: 'C1' }))
    expect(users.get('asha@buyer.com')?.customClaims).toEqual({ portalCustomerId: 'C1' })
    expect(result.uid).toBe('u-1')
    expect(mails()).toHaveLength(1)
    expect(mails()[0]).toMatchObject({ to: 'asha@buyer.com', customerId: 'C1', status: 'queued', category: 'utility' })
    expect(String((mails()[0] as { body: string }).body)).toContain('https://link.test/?e=asha@buyer.com')
    expect(fake.docs.has('allowlist/asha@buyer.com')).toBe(false)
    expect(fake.docs.get('crm_customers/C1')?.portal).toMatchObject({ uid: 'u-1', active: true, invitedBy: 'adm@x.com' })
  })
  it('links an existing user, keeps other claims and re-enables a disabled one', async () => {
    users.set('asha@buyer.com', { uid: 'u-9', email: 'asha@buyer.com', disabled: true, customClaims: { x: 1 } })
    await portalInvite(call('adm@x.com', { customerId: 'C1' }))
    expect(users.get('asha@buyer.com')).toMatchObject({ disabled: false, customClaims: { x: 1, portalCustomerId: 'C1' } })
  })
  it('refuses non-admins, staff emails, other customers, and missing emails', async () => {
    await expect(portalInvite(call('exec@x.com', { customerId: 'C1' }))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(portalInvite({ data: { customerId: 'C1' } })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(portalInvite(call('adm@x.com', { customerId: '../x' }))).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(portalInvite(call('adm@x.com', { customerId: 'nope' }))).rejects.toMatchObject({ code: 'not-found' })
    fake.docs.set('allowlist/asha@buyer.com', { role: 'executive' })
    await expect(portalInvite(call('adm@x.com', { customerId: 'C1' }))).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.docs.delete('allowlist/asha@buyer.com')
    users.set('asha@buyer.com', { uid: 'u-9', email: 'asha@buyer.com', customClaims: { portalCustomerId: 'C2' } })
    await expect(portalInvite(call('adm@x.com', { customerId: 'C1' }))).rejects.toMatchObject({ code: 'already-exists' })
    fake.docs.set('crm_customers/C3', { applicants: [{ name: 'No mail' }] })
    await expect(portalInvite(call('adm@x.com', { customerId: 'C3' }))).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(mails()).toHaveLength(0)
  })
})

describe('portalRevoke', () => {
  it('removes the claim, disables the user and keeps the record', async () => {
    await portalInvite(call('adm@x.com', { customerId: 'C1' }))
    await portalRevoke(call('adm@x.com', { customerId: 'C1' }))
    expect(users.get('asha@buyer.com')).toMatchObject({ disabled: true, customClaims: {} })
    expect(fake.docs.get('crm_customers/C1')?.portal).toMatchObject({ active: false, revokedBy: 'adm@x.com' })
  })
  it('is admin only and needs an invited customer', async () => {
    await expect(portalRevoke(call('exec@x.com', { customerId: 'C1' }))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(portalRevoke(call('adm@x.com', { customerId: 'C1' }))).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})
