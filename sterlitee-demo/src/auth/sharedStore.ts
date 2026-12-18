import { collection, doc, documentId, getDocs, query, runTransaction, where } from 'firebase/firestore'
import { DOCUMENT_IDS, type DocumentId } from '../config'
import { db } from '../firebase'

const TIMEOUT_MS = 8000
// Firestore's hard limit is 1 MiB per document; leave room for the wrapper fields.
const MAX_DOCUMENT_BYTES = 900 * 1024
let lastError = ''

export const getLastSyncError = () => lastError

function fail(operation: string, detail: string) {
  lastError = `${operation} ${detail}`
  console.warn(`Shared store ${lastError}`)
}

const describe = (error: unknown) => {
  if (error instanceof Error && error.message === 'timed out') return 'timed out'
  return (error as { code?: string } | null)?.code === 'permission-denied' ? 'not permitted' : 'offline or blocked'
}

export function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

export type RemoteDocument = { ok: true; doc: unknown; version: string } | { ok: false }
export type SaveResult = 'saved' | 'conflict' | 'failed'
export type LoadResult = { ok: true; docs: Record<DocumentId, RemoteDocument> } | { ok: false }

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length

export async function loadAll(ids: readonly DocumentId[] = DOCUMENT_IDS): Promise<LoadResult> {
  try {
    const snapshot = await withTimeout(getDocs(query(collection(db, 'shared_documents'), where(documentId(), 'in', [...ids]))))
    const rows = new Map(snapshot.docs.map(row => [row.id, row.data() as { doc?: unknown; updatedAt?: unknown }]))
    const problems: string[] = []
    const docs = {} as Record<DocumentId, RemoteDocument>
    for (const id of ids) {
      const row = rows.get(id)
      if (!row) docs[id] = { ok: true, doc: null, version: '' }
      else if (bytes(row.doc ?? null) > MAX_DOCUMENT_BYTES) {
        problems.push(`${id} document too large`)
        docs[id] = { ok: false }
      } else docs[id] = { ok: true, doc: row.doc ?? null, version: String(row.updatedAt ?? '') }
    }
    lastError = problems.join(', ')
    if (problems.length) console.warn(`Shared store ${lastError}`)
    return { ok: true, docs }
  } catch (error) {
    fail('read', describe(error))
    return { ok: false }
  }
}

// expectedVersion makes the write conditional, so concurrent edits are retried instead of overwritten.
export async function saveDocument(id: DocumentId, document: object, expectedVersion?: string): Promise<SaveResult> {
  try {
    if (bytes(document) > MAX_DOCUMENT_BYTES) {
      fail(`save ${id}`, 'document too large')
      return 'failed'
    }
    const ref = doc(db, 'shared_documents', id)
    return await withTimeout(
      runTransaction(db, async transaction => {
        if (expectedVersion !== undefined) {
          const current = await transaction.get(ref)
          const version = current.exists() ? String((current.data() as { updatedAt?: unknown }).updatedAt ?? '') : ''
          if (version !== expectedVersion) return 'conflict' as const
        }
        transaction.set(ref, { doc: document, updatedAt: new Date().toISOString() })
        return 'saved' as const
      }),
    )
  } catch (error) {
    fail(`save ${id}`, describe(error))
    return 'failed'
  }
}
