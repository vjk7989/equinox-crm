import type { Firestore } from 'firebase-admin/firestore'

type Data = Record<string, unknown>

// Minimal in-memory Firestore for the WhatsApp callable tests.
export function makeDb(docs: Map<string, Data>) {
  let auto = 0
  const snap = (path: string) => ({ id: path.split('/').pop() as string, exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({
    path, id: path.split('/').pop() as string,
    get: async () => snap(path),
    set: async (data: Data) => void docs.set(path, structuredClone(data)),
    update: async (data: Data) => void docs.set(path, { ...(docs.get(path) ?? {}), ...structuredClone(data) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
    delete: async () => void docs.delete(path),
  })
  // Transactions run one at a time and apply their buffered writes on success, like Firestore retrying on contention.
  let chain: Promise<unknown> = Promise.resolve()
  const runTransaction = (work: (tx: unknown) => Promise<unknown>) => {
    const run = chain.then(async () => {
      const pending: Array<() => void> = []
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        set: (r: { path: string }, data: Data, options?: { merge?: boolean }) => pending.push(() => void docs.set(r.path, options?.merge ? { ...(docs.get(r.path) ?? {}), ...structuredClone(data) } : structuredClone(data))),
        update: (r: { path: string }, data: Data) => pending.push(() => void docs.set(r.path, { ...(docs.get(r.path) ?? {}), ...structuredClone(data) })),
        create: (r: { path: string }, data: Data) => pending.push(() => { if (docs.has(r.path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }); docs.set(r.path, structuredClone(data)) }),
        delete: (r: { path: string }) => pending.push(() => void docs.delete(r.path)),
      }
      const out = await work(tx)
      pending.forEach(apply => apply())
      return out
    })
    chain = run.catch(() => undefined)
    return run
  }
  type Filter = [string, unknown]
  const query = (name: string, filters: Filter[]): { where: (field: string, op: string, value: unknown) => unknown; limit: (max: number) => unknown; get: () => Promise<unknown> } => {
    let max = Infinity
    const self = {
      where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]]),
      limit: (count: number) => { max = count; return self },
      get: async () => ({ docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, value]) => data[field] === value)).slice(0, max).map(([path]) => snap(path)) }),
    }
    return self
  }
  const batches: number[] = []
  const db = {
    doc: ref,
    runTransaction,
    collection: (name: string) => ({
      doc: (id?: string) => ref(`${name}/${id ?? `auto-${++auto}`}`),
      where: (field: string, _op: string, value: unknown) => query(name, [[field, value]]),
      limit: (max: number) => ({ get: async () => ({ docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`)).slice(0, max).map(snap) }) }),
    }),
    batch: () => {
      const ops: [string, Data][] = []
      return { set: (r: { path: string }, data: Data) => void ops.push([r.path, data]), commit: async () => { batches.push(ops.length); ops.forEach(([path, data]) => docs.set(path, structuredClone(data))) } }
    },
  }
  return { db: db as unknown as Firestore, batches }
}
