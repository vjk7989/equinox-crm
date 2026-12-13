import { createSpec, isRecord } from './spec'

export type OverlayDoc<TRecord> = { records: TRecord[] }

// Seed records live in code; the shared document only stores records that were added or edited.
export function createOverlayStore<TRecord extends { id: string }>(config: { storageKey: string; seed: TRecord[]; sanitize: (raw: unknown) => TRecord | null; maxRecords: number }) {
  const { storageKey, seed, sanitize, maxRecords } = config
  const empty: OverlayDoc<TRecord> = { records: [] }

  function fromRemote(raw: unknown): OverlayDoc<TRecord> {
    if (!isRecord(raw) || !Array.isArray(raw.records)) return empty
    const seen = new Set<string>()
    const records: TRecord[] = []
    for (const item of raw.records) {
      if (records.length >= maxRecords) break
      const record = sanitize(item)
      if (!record || seen.has(record.id)) continue
      seen.add(record.id)
      records.push(record)
    }
    return { records }
  }

  const merge = (doc: OverlayDoc<TRecord>): TRecord[] => {
    const overridden = new Set(doc.records.map(record => record.id))
    return [...doc.records, ...seed.filter(record => !overridden.has(record.id))]
  }

  const upsert = (doc: OverlayDoc<TRecord>, record: TRecord): OverlayDoc<TRecord> => {
    const clean = sanitize(record)
    if (!clean) return doc
    if (doc.records.some(item => item.id === clean.id)) return { records: doc.records.map(item => (item.id === clean.id ? clean : item)) }
    return doc.records.length >= maxRecords ? doc : { records: [clean, ...doc.records] }
  }

  // Edits start from the latest merged record so a replayed mutation never overwrites newer fields.
  const update = (doc: OverlayDoc<TRecord>, id: string, change: (current: TRecord) => TRecord | null): OverlayDoc<TRecord> => {
    const current = merge(doc).find(record => record.id === id)
    const next = current ? change(current) : null
    return next ? upsert(doc, next) : doc
  }

  const spec = createSpec<OverlayDoc<TRecord>>({
    storageKey,
    empty,
    fromRemote,
    toRemote: doc => ({ version: 1, updatedAt: Date.now(), records: doc.records }),
  })

  return { spec, merge, upsert, update }
}
