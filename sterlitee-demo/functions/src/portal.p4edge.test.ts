import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

// P4-23 edge cases: portalInvite / portalRevoke. it.fails marks a confirmed bug (see the comment on each).
type User = { uid: string; email: string; disabled?: boolean; emailVerified?: boolean; customClaims?: Record<string, unknown> }
const fake = createFake()
const users = new Map<string, User>()
const notFound = () => Object.assign(new Error('none'), { code: 'auth/user-not-found' })
const byUid = (uid: string) => [...users.values()].find(user => user.uid === uid)
let nextUid = 0
const auth = {
  getUserByEmail: async (email: string) => { const user = users.get(email); if (!user) throw notFound(); return user },
  getUser: async (uid: string) => { const user = byUid(uid); if (!user) throw notFound(); return user },
  createUser: async ({ email }: { email: string }) => { const user = { uid: `u-${++nextUid}`, email, emailVerified: false }; users.set(email, user); return user },
  updateUser: async (uid: string, patch: { disabled?: boolean }) => { const user = byUid(uid); if (!user) throw notFound(); Object.assign(user, patch) },
  setCustomUserClaims: async (uid: string, claims: Record<string, unknown>) => { const user = byUid(uid); if (!user) throw notFound(); user.customClaims = claims },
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
const call = (email: string, data: unknown, extra: Record<string, unknown> = {}) => ({ auth: authed(email, extra), data })
const admin = (customerId: string) => call('adm@x.com', { customerId })
const mails = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('mail_outbox/')).map(([, data]) => data as Record<string, unknown>)
const allowlistPaths = () => [...fake.docs.keys()].filter(path => path.startsWith('allowlist/')).sort()
const customer = (id: string) => fake.docs.get(`crm_customers/${id}`) as Record<string, any>
const STAFF_ALLOWLIST = ['allowlist/acc@x.com', 'allowlist/adm@x.com', 'allowlist/desk@x.com', 'allowlist/exec@x.com', 'allowlist/hr@x.com', 'allowlist/mgr@x.com']

beforeEach(() => {
  fake.docs.clear()
  users.clear()
  nextUid = 0
  // The mail_outbox id hashes Date.now(); a moving clock keeps repeat invites from colliding inside one millisecond.
  let clock = 1_766_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
  fake.docs.set('allowlist/hr@x.com', { role: 'hr' })
  fake.docs.set('allowlist/desk@x.com', { role: 'gre-desk' })
  fake.docs.set('crm_customers/C1', { execEmail: 'exec@x.com', applicants: [{ name: 'Asha', email: 'Asha@Buyer.com' }, { name: 'Ravi', email: 'ravi@buyer.com' }] })
  fake.docs.set('crm_customers/C2', { applicants: [{ name: 'Bina', email: 'bina@buyer.com' }] })
})

describe('portalInvite: callers', () => {
  it('refuses every non-admin role, including manager, accounts, HR and the desk', async () => {
    for (const email of ['mgr@x.com', 'acc@x.com', 'exec@x.com', 'hr@x.com', 'desk@x.com', 'stranger@x.com']) {
      await expect(portalInvite(call(email, { customerId: 'C1' }))).rejects.toHaveProperty('code', 'permission-denied')
    }
    expect(users.size).toBe(0)
    expect(mails()).toHaveLength(0)
  })
  it('refuses an unverified admin token and a missing auth context', async () => {
    await expect(portalInvite(call('adm@x.com', { customerId: 'C1' }, { email_verified: false }))).rejects.toHaveProperty('code', 'unauthenticated')
    await expect(portalInvite({ data: { customerId: 'C1' } })).rejects.toHaveProperty('code', 'unauthenticated')
  })
  it('a portal buyer cannot invite themselves (not on the allowlist)', async () => {
    await expect(portalInvite(call('asha@buyer.com', { customerId: 'C1' }, { portalCustomerId: 'C1' }))).rejects.toHaveProperty('code', 'permission-denied')
    await expect(portalInvite(call('asha@buyer.com', { customerId: 'C2' }, { portalCustomerId: 'C1' }))).rejects.toHaveProperty('code', 'permission-denied')
    expect(users.size).toBe(0)
  })
  // BUG (defense in depth): portal.ts:15 (adminOnly -> hr/auth.ts:12 requireActor) ignores the portalCustomerId claim, so a token the
  // Firestore rules treat as "never staff" (allowed() == false) still acts as admin here. Fix: in adminOnly, throw permission-denied
  // when request.auth.token has portalCustomerId (or reject it in requireActor for every callable).
  it('a token carrying the portal claim never acts as admin, even when its email is an allowlisted admin', async () => {
    await expect(portalInvite(call('adm@x.com', { customerId: 'C2' }, { portalCustomerId: 'C9' }))).rejects.toHaveProperty('code', 'permission-denied')
  })
  it('rejects a missing, malformed or path-like customerId before reading anything', async () => {
    for (const data of [undefined, null, {}, { customerId: '' }, { customerId: 5 }, { customerId: 'a/b' }, { customerId: 'x'.repeat(81) }, { customerId: 'C 1' }]) {
      await expect(portalInvite(call('adm@x.com', data))).rejects.toHaveProperty('code', 'invalid-argument')
    }
  })
  it('accepts an 80-character customerId (upper boundary) and reports not-found when it does not exist', async () => {
    await expect(portalInvite(admin('x'.repeat(80)))).rejects.toHaveProperty('code', 'not-found')
  })
})

describe('portalInvite: email selection and normalising', () => {
  it('uses the first applicant email, not a co-applicant', async () => {
    await portalInvite(admin('C1'))
    expect(users.has('asha@buyer.com')).toBe(true)
    expect(users.has('ravi@buyer.com')).toBe(false)
    expect(mails()[0]).toMatchObject({ to: 'asha@buyer.com' })
  })
  it('lower-cases and trims an upper-case, space-padded applicant email', async () => {
    fake.docs.set('crm_customers/C3', { applicants: [{ name: 'Pad', email: '  PAD@Buyer.COM  ' }] })
    await portalInvite(admin('C3'))
    expect([...users.keys()]).toEqual(['pad@buyer.com'])
    expect(customer('C3').portal).toMatchObject({ email: 'pad@buyer.com', active: true })
  })
  it('refuses a customer with no applicants, an empty list, or only blank emails', async () => {
    fake.docs.set('crm_customers/E1', {})
    fake.docs.set('crm_customers/E2', { applicants: [] })
    fake.docs.set('crm_customers/E3', { applicants: [{ name: 'Blank', email: '   ' }, { name: 'Null', email: null }, null] })
    for (const id of ['E1', 'E2', 'E3']) await expect(portalInvite(admin(id))).rejects.toHaveProperty('code', 'failed-precondition')
    expect(users.size).toBe(0)
    expect(mails()).toHaveLength(0)
  })
  // BUG: portal.ts:35 only checks the email is non-empty; isValidEmail (lib.ts:14) is never applied. A typo'd applicant email reaches
  // getUserByEmail/createUser (which throw a raw auth/invalid-email -> "internal" in production), and an email with '/' builds a bad
  // allowlist path at portal.ts:36. Fix: `if (!email || !isValidEmail(email)) throw new HttpsError('failed-precondition', ...)`.
  it('refuses an invalid applicant email with failed-precondition and creates no user', async () => {
    fake.docs.set('crm_customers/C4', { applicants: [{ name: 'Typo', email: 'asha.buyer.com' }] })
    await expect(portalInvite(admin('C4'))).rejects.toHaveProperty('code', 'failed-precondition')
    expect(users.size).toBe(0)
  })
})

describe('portalInvite: refusals', () => {
  it('refuses the owner email in any case or padding', async () => {
    fake.docs.set('crm_customers/C5', { applicants: [{ name: 'Owner', email: ' INFO@Sterlitee.com ' }] })
    await expect(portalInvite(admin('C5'))).rejects.toHaveProperty('code', 'failed-precondition')
    expect(users.size).toBe(0)
  })
  it('refuses an allowlisted staff email even when written in upper case', async () => {
    fake.docs.set('crm_customers/C6', { applicants: [{ name: 'Staff', email: 'MGR@X.com' }] })
    await expect(portalInvite(admin('C6'))).rejects.toHaveProperty('code', 'failed-precondition')
    expect(users.size).toBe(0)
  })
  it('refuses an email linked to another customer and leaves that link untouched', async () => {
    users.set('asha@buyer.com', { uid: 'u-other', email: 'asha@buyer.com', customClaims: { portalCustomerId: 'C2', x: 1 } })
    await expect(portalInvite(admin('C1'))).rejects.toHaveProperty('code', 'already-exists')
    expect(users.get('asha@buyer.com')?.customClaims).toEqual({ portalCustomerId: 'C2', x: 1 })
    expect(customer('C1').portal).toBeUndefined()
    expect(mails()).toHaveLength(0)
  })
  it('no refusal path writes to the allowlist', async () => {
    fake.docs.set('crm_customers/C6', { applicants: [{ email: 'mgr@x.com' }] })
    await portalInvite(admin('C6')).catch(() => undefined)
    await portalInvite(admin('nope')).catch(() => undefined)
    await portalInvite(call('mgr@x.com', { customerId: 'C1' })).catch(() => undefined)
    expect(allowlistPaths()).toEqual(STAFF_ALLOWLIST)
  })
})

describe('portalInvite: linking', () => {
  it('is idempotent for an email already linked to the same customer', async () => {
    const first = await portalInvite(admin('C1'))
    const second = await portalInvite(admin('C1'))
    expect(second.uid).toBe(first.uid)
    expect(users.size).toBe(1)
    expect(users.get('asha@buyer.com')?.customClaims).toEqual({ portalCustomerId: 'C1' })
    expect(customer('C1').portal).toMatchObject({ uid: first.uid, active: true })
    expect(allowlistPaths()).toEqual(STAFF_ALLOWLIST)
  })
  it('links an existing enabled user without a claim and keeps its other claims', async () => {
    users.set('asha@buyer.com', { uid: 'u-7', email: 'asha@buyer.com', customClaims: { mustChangePassword: true } })
    const result = await portalInvite(admin('C1'))
    expect(result.uid).toBe('u-7')
    expect(users.get('asha@buyer.com')).toMatchObject({ customClaims: { mustChangePassword: true, portalCustomerId: 'C1' } })
    expect(users.get('asha@buyer.com')?.disabled).toBeUndefined()
  })
  it('queues the link only through mail_outbox, addressed to the normalised email', async () => {
    await portalInvite(admin('C1'))
    const mail = mails()
    expect(mail).toHaveLength(1)
    expect(mail[0]).toMatchObject({ to: 'asha@buyer.com', customerId: 'C1', status: 'queued', sendAfter: 0 })
    expect(String(mail[0].body)).toContain('https://link.test/?e=asha@buyer.com')
  })
})

describe('portalRevoke', () => {
  it('refuses non-admins, including manager and the buyer', async () => {
    await portalInvite(admin('C1'))
    for (const request of [call('mgr@x.com', { customerId: 'C1' }), call('acc@x.com', { customerId: 'C1' }), call('asha@buyer.com', { customerId: 'C1' }, { portalCustomerId: 'C1' })]) {
      await expect(portalRevoke(request)).rejects.toHaveProperty('code', 'permission-denied')
    }
    expect(users.get('asha@buyer.com')).toMatchObject({ customClaims: { portalCustomerId: 'C1' } })
  })
  it('refuses a customer that was never invited, or does not exist, and changes nothing', async () => {
    await expect(portalRevoke(admin('C2'))).rejects.toHaveProperty('code', 'failed-precondition')
    await expect(portalRevoke(admin('nope'))).rejects.toHaveProperty('code', 'failed-precondition')
    await expect(portalRevoke(call('adm@x.com', { customerId: '../C1' }))).rejects.toHaveProperty('code', 'invalid-argument')
    expect(customer('C2').portal).toBeUndefined()
  })
  it('keeps other claims and the whole customer record (portal.uid kept, active=false)', async () => {
    users.set('asha@buyer.com', { uid: 'u-7', email: 'asha@buyer.com', customClaims: { x: 1 } })
    await portalInvite(admin('C1'))
    await portalRevoke(admin('C1'))
    expect(users.get('asha@buyer.com')).toMatchObject({ disabled: true, customClaims: { x: 1 } })
    expect(customer('C1')).toMatchObject({ execEmail: 'exec@x.com', applicants: [{ name: 'Asha' }, { name: 'Ravi' }] })
    expect(customer('C1').portal).toMatchObject({ uid: 'u-7', email: 'asha@buyer.com', active: false, revokedBy: 'adm@x.com' })
    expect(allowlistPaths()).toEqual(STAFF_ALLOWLIST)
  })
  it('a second revoke is harmless', async () => {
    await portalInvite(admin('C1'))
    await portalRevoke(admin('C1'))
    await expect(portalRevoke(admin('C1'))).resolves.toEqual({ ok: true })
    expect(customer('C1').portal).toMatchObject({ active: false })
  })
  it('invite, revoke, invite again restores the same user: enabled, claim back, active=true', async () => {
    const first = await portalInvite(admin('C1'))
    await portalRevoke(admin('C1'))
    const again = await portalInvite(admin('C1'))
    expect(again.uid).toBe(first.uid)
    expect(users.size).toBe(1)
    expect(users.get('asha@buyer.com')).toMatchObject({ disabled: false, customClaims: { portalCustomerId: 'C1' } })
    expect(customer('C1').portal).toMatchObject({ uid: first.uid, active: true })
    expect(mails()).toHaveLength(2)
  })
  // BUG: portal.ts:70-73 strips the claim and disables whatever user portal.uid names, without checking that the user's claim is still
  // this customer. Revoked from C1, the same email can be invited for C2 (portal.ts:44 only refuses a live claim); revoking C1 again then
  // removes C2's claim and disables C2's buyer. Fix: only remove the claim and disable when user.customClaims?.portalCustomerId === customerId;
  // otherwise just mark this record inactive.
  it('revoking an old customer never strips a claim the same user now holds for another customer', async () => {
    await portalInvite(admin('C1'))
    await portalRevoke(admin('C1'))
    fake.docs.set('crm_customers/C2', { applicants: [{ name: 'Asha', email: 'asha@buyer.com' }] })
    await portalInvite(admin('C2'))
    await portalRevoke(admin('C1'))
    expect(users.get('asha@buyer.com')).toMatchObject({ disabled: false, customClaims: { portalCustomerId: 'C2' } })
  })
  // BUG: portal.ts:47-58 overwrites portal.uid when the applicant email changed, but never removes the claim from the previous user.
  // That old login keeps reading this customer's records and portalRevoke (which only sees the new uid) can no longer reach it.
  // Fix: before linking, if customer.portal?.uid exists and differs from user.uid, strip portalCustomerId from that old user (and disable it).
  it('re-inviting after the applicant email changed removes the claim from the previous login', async () => {
    await portalInvite(admin('C1'))
    fake.docs.set('crm_customers/C1', { ...customer('C1'), applicants: [{ name: 'Asha', email: 'asha.new@buyer.com' }] })
    await portalInvite(admin('C1'))
    expect(users.get('asha@buyer.com')?.customClaims?.portalCustomerId).toBeUndefined()
  })
  // BUG: portal.ts:70 lets auth/user-not-found escape (e.g. the Auth user was removed with adminDeleteUser), so the record stays
  // portal.active=true forever and revoke can never succeed. Fix: catch auth/user-not-found, skip the claim/disable calls, still write active=false.
  it('revoking after the Auth user was deleted still marks the record inactive', async () => {
    await portalInvite(admin('C1'))
    users.delete('asha@buyer.com')
    await expect(portalRevoke(admin('C1'))).resolves.toEqual({ ok: true })
    expect(customer('C1').portal).toMatchObject({ active: false })
  })
})
