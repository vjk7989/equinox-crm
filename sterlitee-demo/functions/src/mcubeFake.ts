// In-memory Firestore for the MCube tests: transactions buffer writes until the callback resolves.
export type Data = Record<string, any>

export function makeFake() {
  const docs = new Map<string, Data>()
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop() as string, data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const put = (path: string, data: Data, merge = false) => docs.set(path, merge ? { ...(docs.get(path) ?? {}), ...data } : data)
  const ref = (path: string) => ({
    path, id: path.split('/').pop() as string,
    get: async () => snapshot(path),
    set: async (data: Data, options?: { merge?: boolean }) => { put(path, data, options?.merge) },
    update: async (data: Data) => { if (!docs.has(path)) throw new Error('NOT_FOUND'); put(path, data, true) },
  })
  const db = {
    fail: null as null | Error,
    doc: ref,
    collection: (name: string) => {
      const query = (filters: [string, unknown][]) => ({
        where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
        get: async () => ({ docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/') && filters.every(([field, value]) => data[field] === value)).map(([path]) => snapshot(path)) }),
      })
      return { doc: (id?: string) => ref(`${name}/${id ?? `auto-${++autoId}`}`), ...query([]) }
    },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      if (db.fail) throw db.fail
      const pending: Array<() => void> = []
      const tx = {
        get: async (target: { path: string }) => snapshot(target.path),
        set: (target: { path: string }, data: Data, options?: { merge?: boolean }) => { pending.push(() => put(target.path, data, options?.merge)) },
        create: (target: { path: string }, data: Data) => { pending.push(() => { if (docs.has(target.path)) throw new Error('ALREADY_EXISTS'); docs.set(target.path, data) }) },
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  return { docs, db, reset: () => { docs.clear(); autoId = 0; db.fail = null } }
}
