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
  })
  const batches: number[] = []
  const db = {
    doc: ref,
    collection: (name: string) => ({
      doc: (id?: string) => ref(`${name}/${id ?? `auto-${++auto}`}`),
      limit: (max: number) => ({ get: async () => ({ docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`)).slice(0, max).map(snap) }) }),
    }),
    batch: () => {
      const ops: [string, Data][] = []
      return { set: (r: { path: string }, data: Data) => void ops.push([r.path, data]), commit: async () => { batches.push(ops.length); ops.forEach(([path, data]) => docs.set(path, structuredClone(data))) } }
    },
  }
  return { db: db as unknown as Firestore, batches }
}
