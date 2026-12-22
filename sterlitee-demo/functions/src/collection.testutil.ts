// In-memory Firestore for the receipts and demands tests: documents, == / in queries, buffered transactions, array-union markers.
type Data = Record<string, any>
export const docs = new Map<string, Data>()
export const saved: { path: string; size: number }[] = []
let auto = 0
const snap = (path: string) => ({ id: path.split('/').pop() as string, exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined), ref: ref(path) })
const apply = (path: string, patch: Data) => {
  const next = { ...(docs.get(path) ?? {}) }
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && (value as Data).__union) next[key] = [...new Set([...(next[key] ?? []), ...(value as Data).__union])]
    else if (value === '__delete') delete next[key]
    else next[key] = structuredClone(value)
  }
  docs.set(path, next)
}
function ref(path: string): any {
  return {
    path, id: path.split('/').pop(),
    get: async () => snap(path),
    set: async (data: Data) => void docs.set(path, structuredClone(data)),
    update: async (patch: Data) => { if (!docs.has(path)) throw new Error(`no document ${path}`); apply(path, patch) },
    create: async (data: Data) => { if (docs.has(path)) throw Object.assign(new Error('exists'), { code: 6 }); docs.set(path, structuredClone(data)) },
  }
}
const query = (name: string, filters: [string, string, unknown][]): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
  get: async () => ({
    docs: [...docs.entries()]
      .filter(([path, data]) => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/') && filters.every(([field, op, value]) => (op === 'in' ? (value as unknown[]).includes(data[field]) : op === 'not-in' ? data[field] !== undefined && !(value as unknown[]).includes(data[field]) : op === 'array-contains' ? (data[field] ?? []).includes(value) : data[field] === value)))
      .map(([path]) => snap(path)),
  }),
})
let chain: Promise<unknown> = Promise.resolve()
export const db: any = {
  doc: ref,
  collection: (name: string) => ({ ...query(name, []), doc: (id?: string) => ref(`${name}/${id ?? `auto${++auto}`}`) }),
  runTransaction: (work: (tx: unknown) => Promise<unknown>) => {
    const run = chain.then(async () => {
      const pending: (() => void)[] = []
      let wrote = false
      const tx = {
        get: async (target: any) => { if (wrote) throw new Error('read after write'); return target.get() },
        set: (r: any, data: Data) => { wrote = true; pending.push(() => void docs.set(r.path, structuredClone(data))) },
        update: (r: any, patch: Data) => { wrote = true; pending.push(() => apply(r.path, patch)) },
      }
      const out = await work(tx)
      pending.forEach(fn => fn())
      return out
    })
    chain = run.catch(() => undefined)
    return run
  },
}
export const firestoreMock = { getFirestore: () => db, FieldValue: { serverTimestamp: () => '__ts', arrayUnion: (...items: unknown[]) => ({ __union: items }), delete: () => '__delete' } }
export const storageMock = { getStorage: () => ({ bucket: () => ({ name: 'b', file: (path: string) => ({ save: async (buffer: Buffer) => void saved.push({ path, size: buffer.length }), download: async () => [Buffer.from('pdf')] }) }) }) }
export const reset = () => { docs.clear(); saved.length = 0; auto = 0; batchSizes.length = 0 }
export const batchSizes: number[] = []
db.batch = () => {
  const ops: [string, Data][] = []
  return { update: (r: any, patch: Data) => void ops.push([r.path, patch]), commit: async () => { batchSizes.push(ops.length); ops.forEach(([path, patch]) => apply(path, patch)) } }
}
