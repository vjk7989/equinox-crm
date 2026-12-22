// In-memory stand-in for the parts of Firestore these callables use. Transactions run one at a time.
type Row = Record<string, any>

export function fakeDb() {
  const rows = new Map<string, Row>()
  let auto = 0
  let queue: Promise<unknown> = Promise.resolve()
  const doc = (path: string) => ({
    path,
    id: path.split('/').pop()!,
    get: async () => snap(path),
    set: async (data: Row) => void rows.set(path, structuredClone(data)),
    update: async (data: Row) => void rows.set(path, { ...rows.get(path), ...data }),
  })
  const snap = (path: string) => ({ id: path.split('/').pop()!, ref: doc(path), exists: rows.has(path), data: () => rows.get(path) && structuredClone(rows.get(path)!) })
  const collection = (name: string, filter: (row: Row) => boolean = () => true) => ({
    doc: (id = `auto${++auto}`) => doc(`${name}/${id}`),
    where: (field: string, _op: string, value: unknown) => collection(name, row => row[field] === value),
    get: async () => ({ docs: [...rows.keys()].filter(key => key.startsWith(`${name}/`) && !key.slice(name.length + 1).includes('/') && filter(rows.get(key)!)).map(snap) }),
  })
  const writer = () => ({
    get: (ref: { get: () => unknown }) => ref.get(),
    set: (ref: { set: (data: Row) => unknown }, data: Row) => void ref.set(data),
    update: (ref: { update: (data: Row) => unknown }, data: Row) => void ref.update(data),
    commit: async () => {},
  })
  const runTransaction = (work: (tx: ReturnType<typeof writer>) => Promise<unknown>) => {
    const next = queue.then(() => work(writer()))
    queue = next.catch(() => {})
    return next
  }
  return { rows, doc, collection, batch: writer, runTransaction, list: (name: string) => [...rows].filter(([key]) => key.startsWith(`${name}/`)).map(([, row]) => row) }
}
