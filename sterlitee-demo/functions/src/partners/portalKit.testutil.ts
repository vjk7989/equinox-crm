// Shared set-up for the partner login, portal and agency edge tests: Firebase Auth in memory over the optimistic Firestore fake.
import * as occ from './occFirestore.testutil'

type Data = Record<string, any>
type User = Data & { uid: string; email: string; password: string; customClaims: Data; disabled: boolean; revoked: number }
export type Fn = (request: unknown) => Promise<any>

export const docs = occ.docs
export const hooks = occ.hooks
// Run once, when the named operation starts: 'get|set|update|create <path or prefix>' or the name of an Auth method.
export const before: { on: string; run: () => unknown }[] = []
const fire = async (operation: string) => {
  const index = before.findIndex(item => operation.startsWith(item.on))
  if (index >= 0) await before.splice(index, 1)[0].run()
}

const wrap = (ref: any): any => ({
  ...ref,
  get: async () => { await fire(`get ${ref.path}`); return ref.get() },
  set: async (data: Data, options?: object) => { await fire(`set ${ref.path}`); return ref.set(data, options) },
  update: async (patch: Data) => { await fire(`update ${ref.path}`); return ref.update(patch) },
  create: async (data: Data) => { await fire(`create ${ref.path}`); return ref.create(data) },
  delete: async () => void docs.delete(ref.path),
})
const wrapQuery = (query: any): any => ({
  ...query,
  where: (...test: unknown[]) => wrapQuery(query.where(...test)),
  get: async () => ({ docs: (await query.get()).docs.map((doc: any) => ({ ...doc, ref: wrap(doc.ref) })) }),
})
export const db: any = {
  ...occ.db,
  doc: (path: string) => wrap(occ.db.doc(path)),
  collection: (name: string) => ({ ...wrapQuery(occ.db.collection(name)), doc: (id?: string) => wrap(occ.db.collection(name).doc(id)) }),
}
export const firestoreMock = { ...occ.firestoreMock, getFirestore: () => db }

export const users = new Map<string, User>()
let next = 0
const userOf = (uid: string): User => {
  const user = users.get(uid)
  if (!user) throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' })
  return user
}
const copy = (user: User) => ({ ...structuredClone(user), providerData: [] })
export const auth = {
  createUser: async (data: Data) => {
    await fire('createUser')
    const uid = `u${++next}`
    users.set(uid, { customClaims: {}, disabled: false, revoked: 0, ...data, uid } as User)
    return copy(userOf(uid))
  },
  getUser: async (uid: string) => copy(userOf(uid)),
  getUserByEmail: async (email: string) => {
    const user = [...users.values()].find(item => item.email === email)
    return copy(userOf(user?.uid ?? ''))
  },
  updateUser: async (uid: string, data: Data) => { await fire('updateUser'); Object.assign(userOf(uid), data) },
  setCustomUserClaims: async (uid: string, claims: Data) => { await fire('setCustomUserClaims'); userOf(uid).customClaims = structuredClone(claims) },
  revokeRefreshTokens: async (uid: string) => { await fire('revokeRefreshTokens'); userOf(uid).revoked += 1 },
  deleteUser: async (uid: string) => void users.delete(uid),
  createCustomToken: async (uid: string) => `token-${uid}`,
}
export const authMock = { getAuth: () => auth }

export const NOW = new Date('2026-12-22T05:00:00Z')
export const seconds = (date: Date = new Date()) => Math.floor(date.getTime() / 1000)
export const PASSWORD = 'twelve-characters'
export const row = (path: string) => docs.get(path) as Data
export const all = (name: string): Data[] => [...docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value)

// Tests run the real firebase-functions, whose callables expose the handler as run.
const runOf = (fn: unknown) => (fn as { run: Fn }).run
export const staff = (email: string, data: unknown = {}, uid = `staff-${email}`) => ({ auth: { uid, token: { email, email_verified: true, auth_time: seconds() } }, data })
export const call = (fn: unknown, email: string, data: unknown = {}) => runOf(fn)(staff(email, data))
// A request as the signed-in partner: the token carries the claims the account holds now, which a kept request does not refresh.
export const session = (uid: string, token: object = {}) => ({ uid, token: { ...structuredClone(userOf(uid).customClaims), email: userOf(uid).email, email_verified: false, auth_time: seconds(), firebase: { sign_in_provider: 'custom' }, ...token } as Data })
export const send = (fn: unknown, who: ReturnType<typeof session>, data: unknown = {}) => runOf(fn)({ auth: who, data })

export const partner = (id: string, patch: Data = {}) => docs.set(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1, ...patch })
export const settings = (extra: Data = {}) => docs.set('shared_documents/crm_settings', { doc: { lists: { channelPartners: [{ id: 'c-aaa111', label: 'c-aaa111 Realty', active: true }, { id: 'c-bbb222', label: 'c-bbb222 Realty', active: true }] }, ...extra } })

export function start(): void {
  occ.reset()
  before.length = 0
  users.clear()
  next = 0
  docs.set('allowlist/adm@x.com', { role: 'admin' })
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  settings()
  partner('c-aaa111')
  partner('c-bbb222')
  partner('ag-1', { kind: 'agency', listItemId: '', vendorId: 'V1' })
  partner('ag-2', { kind: 'agency', listItemId: '', vendorId: 'V2' })
}
