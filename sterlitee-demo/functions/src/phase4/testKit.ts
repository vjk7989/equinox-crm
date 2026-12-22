// In-memory Firestore, Storage and function wrappers for the phase 4 server tests. Not part of the build (tests only).
type Data = Record<string, unknown>
type Filter = [string, string, unknown]

export function createFake() {
  const docs = new Map<string, Data>()
  const files = new Map<string, { data: Buffer; options: Record<string, unknown> }>()
  let auto = 0
  const failSave = { on: false }
  const snap = (path: string) => ({ id: path.split('/').pop() as string, ref: { path }, exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const matches = (data: Data, [field, op, value]: Filter) => {
    const actual = data[field]
    if (op === '==') return (actual ?? null) === value
    if (op === '!=') return (actual ?? null) !== value
    if (op === '<') return actual !== undefined && (actual as number) < (value as number)
    if (op === '<=') return actual !== undefined && (actual as number) <= (value as number)
    if (op === '>') return actual !== undefined && (actual as number) > (value as number)
    if (op === '>=') return actual !== undefined && (actual as number) >= (value as number)
    if (op === 'in') return (value as unknown[]).includes(actual)
    throw new Error(`fake: unsupported operator ${op}`)
  }
  const query = (name: string, filters: Filter[]) => ({
    name, filters,
    where(field: string, op: string, value: unknown) { return query(name, [...filters, [field, op, value]]) },
    limit() { return this },
    select() { return this },
    // Paging by document id: the only order the fake knows.
    orderBy() {
      return paged(() => run(name, filters).docs)
    },
    async get() { return run(name, filters) },
  })
  const run = (name: string, filters: Filter[]) => ({
    docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/') && filters.every(f => matches(data, f))).map(([path]) => snap(path)),
  })
  // after: an id, as the callers of one collection pass, or the last document of a page.
  type Snap = ReturnType<typeof snap>
  const paged = (all: () => Snap[], after: string | Snap = '', size = Infinity) => {
    const past = (doc: Snap) => (typeof after === 'string' ? doc.id > after : doc.ref.path > after.ref.path)
    return {
      limit: (count: number) => paged(all, after, count),
      startAfter: (last: string | Snap) => paged(all, last, size),
      async get() { return { docs: all().filter(past).sort((a, b) => (a.ref.path < b.ref.path ? -1 : 1)).slice(0, size) } },
    }
  }
  const write = {
    create(path: string, data: Data) { if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }); docs.set(path, structuredClone(data)) },
    set(path: string, data: Data) { docs.set(path, structuredClone(data)) },
    update(path: string, data: Data) {
      if (!docs.has(path)) throw new Error('NOT_FOUND')
      const next: Data = { ...docs.get(path) }
      for (const [field, value] of Object.entries(data)) {
        const [first, inner] = field.split('.')
        if (inner === undefined) { next[first] = structuredClone(value); continue }
        // A dotted path reaches into a map; the only such write here takes a field out.
        const map = { ...(next[first] as Data) }
        delete map[inner]
        next[first] = map
      }
      docs.set(path, next)
    },
    delete(path: string) { docs.delete(path) },
  }
  const ref = (path: string) => ({
    path, id: path.split('/').pop() as string,
    get: async () => snap(path),
    create: async (data: Data) => write.create(path, data),
    set: async (data: Data) => write.set(path, data),
    update: async (data: Data) => write.update(path, data),
    delete: async () => write.delete(path),
  })
  const db = {
    doc: ref,
    collectionGroup: (name: string) => ({ select() { return this }, orderBy: () => paged(() => [...docs.keys()].filter(path => path.split('/').slice(-2)[0] === name).map(snap)) }),
    collection: (name: string) => ({ ...query(name, []), doc: (id?: string) => ref(`${name}/${id ?? `auto${++auto}`}`) }),
    batch: () => {
      const writes: (() => void)[] = []
      return {
        set: (r: { path: string }, data: Data) => { writes.push(() => write.set(r.path, data)) },
        update: (r: { path: string }, data: Data) => { writes.push(() => write.update(r.path, data)) },
        delete: (r: { path: string }) => { writes.push(() => write.delete(r.path)) },
        commit: async () => { for (const apply of writes) apply() },
      }
    },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      let wrote = false
      return work({
        get: async (target: { path?: string; name?: string; filters?: Filter[] }) => {
          if (wrote) throw new Error('fake: all reads must come before the first write')
          return target.path ? snap(target.path) : run(target.name as string, target.filters ?? [])
        },
        create: (r: { path: string }, data: Data) => { wrote = true; write.create(r.path, data) },
        set: (r: { path: string }, data: Data) => { wrote = true; write.set(r.path, data) },
        update: (r: { path: string }, data: Data) => { wrote = true; write.update(r.path, data) },
      })
    },
  }
  const bucket = {
    name: 'test-bucket',
    file: (path: string) => ({ save: async (data: Buffer, options: Record<string, unknown>) => { if (failSave.on) throw new Error('storage down'); files.set(path, { data, options }) } }),
  }
  return { docs, files, db, bucket, failSave }
}

export const authed = (email: string, extra: Record<string, unknown> = {}) => ({ token: { email, email_verified: true, ...extra } })

// vi.mock factories for the wrappers every module under test imports.
export const httpsMock = () => ({
  HttpsError: class extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code } },
  onCall: (_options: unknown, handler: unknown) => handler,
})
export const schedulerMock = () => ({ onSchedule: (_options: unknown, handler: unknown) => handler })
