// In-memory Firestore for the marketing edge tests: range queries, conflict retries, no read after write, no undefined values.
type Data = Record<string, any>
export const docs = new Map<string, Data>()
export const hooks: { beforeCommit?: () => void; retries: number } = { retries: 0 }
let auto = 0

const copy = (value: any): any => (Array.isArray(value) ? value.map(copy) : value && typeof value === 'object' && !(value instanceof Date) && typeof value.toDate !== 'function' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) : value)
const checked = (data: Data) => {
  for (const [key, value] of Object.entries(data)) if (value === undefined) throw new Error(`undefined value in ${key}`)
  return copy(data)
}
const write = {
  set: (path: string, data: Data) => void docs.set(path, data),
  update: (path: string, patch: Data) => {
    if (!docs.has(path)) throw Object.assign(new Error(`no document ${path}`), { code: 5 })
    docs.set(path, { ...docs.get(path), ...patch })
  },
}
const snap = (path: string): any => ({ id: path.split('/').pop(), ref: ref(path), exists: docs.has(path), data: () => copy(docs.get(path)) })
const ref = (path: string): any => ({
  path,
  id: path.split('/').pop(),
  get: async () => snap(path),
  set: async (data: Data) => write.set(path, checked(data)),
  update: async (patch: Data) => write.update(path, checked(patch)),
  state: () => JSON.stringify(docs.get(path)),
})
const OPS: Record<string, (stored: any, value: any) => boolean> = {
  '==': (stored, value) => stored === value,
  '>=': (stored, value) => typeof stored === typeof value && stored >= value,
  '<=': (stored, value) => typeof stored === typeof value && stored <= value,
  in: (stored, value) => value.includes(stored),
}
const query = (name: string, tests: ((row: Data) => boolean)[] = []): any => {
  const found = () => [...docs.keys()].filter(path => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/') && tests.every(test => test(docs.get(path)!)))
  return {
    where: (field: string, op: string, value: any) => {
      if (!OPS[op]) throw new Error(`operator ${op} is not in this fake`)
      return query(name, [...tests, row => OPS[op](row[field], value)])
    },
    get: async () => ({ docs: found().map(snap) }),
    state: () => JSON.stringify(found().map(path => [path, docs.get(path)])),
  }
}

export const db: any = {
  doc: ref,
  collection: (name: string) => ({ ...query(name), doc: (id?: string) => ref(`${name}/${id ?? `auto${++auto}`}`) }),
  runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const reads: { target: any; state: string }[] = []
      const writes: (() => void)[] = []
      const out = await work({
        get: async (target: any) => {
          if (writes.length) throw new Error('read after write')
          reads.push({ target, state: target.state() })
          return target.get()
        },
        set: (target: any, data: Data) => { const next = checked(data); writes.push(() => write.set(target.path, next)) },
        update: (target: any, patch: Data) => { const next = checked(patch); writes.push(() => write.update(target.path, next)) },
      })
      const rival = hooks.beforeCommit
      hooks.beforeCommit = undefined
      rival?.()
      if (reads.every(read => read.target.state() === read.state)) {
        writes.forEach(run => run())
        return out
      }
      hooks.retries += 1
    }
    throw Object.assign(new Error('contention'), { code: 10 })
  },
}
export const firestoreMock = { getFirestore: () => db, FieldValue: { serverTimestamp: () => '__ts' } }

export const call = (fn: unknown, email: string, data: unknown, token: object = {}) =>
  (fn as (request: unknown) => Promise<any>)({ auth: { token: { email, email_verified: true, ...token } }, data })
export const rowsOf = (name: string): Data[] => [...docs].filter(([path]) => path.startsWith(`${name}/`)).map(([path, data]) => ({ ...data, id: path.split('/').pop() }))
export const frozen = () => JSON.stringify([...docs])
export const settings = (doc: Data) => docs.set('shared_documents/crm_settings', { doc })
export const PROJECT = 'Sterlitee Heights'
export const ADMIN = 'adm@x.com'
export const MARKETER = 'mkt@x.com'

// An admin, one listed marketing role, one role that is both marketing and finance, and roles that are neither.
export const reset = () => {
  docs.clear()
  hooks.beforeCommit = undefined
  hooks.retries = 0
  auto = 0
  for (const [email, role] of [[ADMIN, 'admin'], [MARKETER, 'marketing'], ['both@x.com', 'accounts'], ['exe@x.com', 'executive'], ['hr@x.com', 'hr'], ['desk@x.com', 'gre-desk'], ['none@x.com', '']]) docs.set(`allowlist/${email}`, { role })
  settings({ permissions: { marketingRoles: ['marketing', 'accounts', 'gre-desk'], financeRoles: ['accounts'] } })
}
