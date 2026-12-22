// In-memory Firestore with optimistic transactions: writes are buffered, a read that changed before commit retries the work,
// and a read after a write throws, as in the real SDK. `beforeCommit` runs once, to slip a rival write in.
type Data = Record<string, any>
export const docs = new Map<string, Data>()
export const hooks: { beforeCommit?: () => void; retries: number } = { retries: 0 }
const MAX_ATTEMPTS = 20
let auto = 0

const isMap = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value)
const put = (into: Data, patch: Data, deep: boolean): Data => {
  const next: Data = { ...into }
  for (const [key, value] of Object.entries(patch)) {
    if (value === '__delete') delete next[key]
    else next[key] = deep && isMap(value) ? put(isMap(next[key]) ? next[key] : {}, value, true) : structuredClone(value)
  }
  return next
}
const write = {
  set: (path: string, data: Data, options?: { merge?: boolean }) => void docs.set(path, put(options?.merge ? docs.get(path) ?? {} : {}, data, !!options?.merge)),
  update: (path: string, patch: Data) => {
    if (!docs.has(path)) throw Object.assign(new Error(`no document ${path}`), { code: 5 })
    docs.set(path, put(docs.get(path)!, patch, false))
  },
}
const snap = (path: string): any => ({ id: path.split('/').pop(), ref: ref(path), exists: docs.has(path), data: () => structuredClone(docs.get(path)) })
const ref = (path: string): any => ({
  path,
  id: path.split('/').pop(),
  get: async () => snap(path),
  set: async (data: Data, options?: { merge?: boolean }) => write.set(path, data, options),
  update: async (patch: Data) => write.update(path, patch),
  create: async (data: Data) => {
    if (docs.has(path)) throw Object.assign(new Error('exists'), { code: 6 })
    write.set(path, data)
  },
  state: () => JSON.stringify(docs.get(path)),
})
const query = (name: string, tests: ((row: Data) => boolean)[] = []): any => {
  const found = () => [...docs.keys()].filter(path => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/') && tests.every(test => test(docs.get(path)!)))
  return {
    where: (field: string, op: string, value: any) => query(name, [...tests, row => (op === 'in' ? value.includes(row[field]) : op === 'not-in' ? row[field] !== undefined && !value.includes(row[field]) : op === 'array-contains' ? (row[field] ?? []).includes(value) : row[field] === value)]),
    // Descending only: the one order the callers ask for.
    orderBy: (field: string) => ({ limit: (count: number) => ({ get: async () => ({ docs: found().sort((a, b) => String(docs.get(b)![field]).localeCompare(String(docs.get(a)![field]))).slice(0, count).map(snap) }) }) }),
    get: async () => ({ docs: found().map(snap) }),
    state: () => JSON.stringify(found().map(path => [path, docs.get(path)])),
  }
}

export const db: any = {
  doc: ref,
  collection: (name: string) => ({ ...query(name), doc: (id?: string) => ref(`${name}/${id ?? `auto${++auto}`}`) }),
  runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const reads: { target: any; state: string }[] = []
      const writes: (() => void)[] = []
      const out = await work({
        get: async (target: any) => {
          if (writes.length) throw new Error('read after write')
          reads.push({ target, state: target.state() })
          return target.get()
        },
        set: (target: any, data: Data, options?: { merge?: boolean }) => void writes.push(() => write.set(target.path, data, options)),
        update: (target: any, patch: Data) => void writes.push(() => write.update(target.path, patch)),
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
export const firestoreMock = { getFirestore: () => db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }
export const reset = () => { docs.clear(); hooks.beforeCommit = undefined; hooks.retries = 0; auto = 0 }
