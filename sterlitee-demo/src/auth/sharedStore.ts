import { DOCUMENT_IDS, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, type DocumentId } from '../config'

const TIMEOUT_MS = 8000
const MAX_DOCUMENT_CHARS = 200 * 1024
let lastError = ''

export const getLastSyncError = () => lastError

function fail(operation: string, detail: string) {
  lastError = `${operation} ${detail}`
  console.warn(`Shared store ${lastError}`)
}

const describe = (error: unknown) => (error instanceof DOMException && error.name === 'AbortError' ? 'timed out' : 'blocked (network or CORS)')

export type RemoteDocument = { ok: true; doc: unknown; version: string } | { ok: false; missing?: boolean }
export type SaveResult = 'saved' | 'conflict' | 'failed'
export type LoadResult = { ok: true; docs: Record<DocumentId, RemoteDocument> } | { ok: false }

const OPTIONAL_IDS: readonly DocumentId[] = ['templates', 'lead_settings', 'cp_empanelments', 'cp_registrations']

export const isSharedStoreConfigured = SUPABASE_URL !== '' && SUPABASE_PUBLISHABLE_KEY !== ''

const TABLE_URL = `${SUPABASE_URL}/rest/v1/shared_documents`
const LOAD_URL = `${TABLE_URL}?id=in.(${DOCUMENT_IDS.join(',')})&select=id,doc,updated_at`

async function request(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: controller.signal, headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json', Accept: 'application/json', Prefer: 'return=representation' } })
  } finally {
    clearTimeout(timer)
  }
}

export async function loadAll(): Promise<LoadResult> {
  try {
    const response = await request(LOAD_URL, { method: 'GET' })
    if (!response.ok) {
      fail('read', `HTTP ${response.status}`)
      return { ok: false }
    }
    const text = await response.text()
    if (text.length > MAX_DOCUMENT_CHARS * DOCUMENT_IDS.length) {
      fail('read', 'response too large')
      return { ok: false }
    }
    const rows: unknown = JSON.parse(text)
    if (!Array.isArray(rows)) {
      fail('read', 'unexpected response')
      return { ok: false }
    }
    const problems: string[] = []
    const docs = {} as Record<DocumentId, RemoteDocument>
    for (const id of DOCUMENT_IDS) {
      const row = rows.find(item => item && typeof item === 'object' && item.id === id)
      if (!row) {
        if (OPTIONAL_IDS.includes(id)) docs[id] = { ok: false, missing: true }
        else {
          problems.push(`${id} row missing`)
          docs[id] = { ok: false }
        }
      } else if (JSON.stringify(row.doc ?? null).length > MAX_DOCUMENT_CHARS) {
        problems.push(`${id} document too large`)
        docs[id] = { ok: false }
      } else {
        docs[id] = { ok: true, doc: row.doc, version: String(row.updated_at ?? '') }
      }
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
export async function saveDocument(id: DocumentId, doc: object, expectedVersion?: string): Promise<SaveResult> {
  try {
    const body = JSON.stringify({ doc, updated_at: new Date().toISOString() })
    if (body.length > MAX_DOCUMENT_CHARS) {
      fail(`save ${id}`, 'document too large')
      return 'failed'
    }
    const condition = expectedVersion === undefined ? '' : `&updated_at=eq.${encodeURIComponent(expectedVersion)}`
    const response = await request(`${TABLE_URL}?id=eq.${id}${condition}`, { method: 'PATCH', body })
    if (!response.ok) {
      fail(`save ${id}`, `HTTP ${response.status}`)
      return 'failed'
    }
    const rows: unknown = await response.json()
    if (Array.isArray(rows) && rows.length === 1) return 'saved'
    if (expectedVersion !== undefined) return 'conflict'
    fail(`save ${id}`, 'not permitted (row not updated)')
    return 'failed'
  } catch (error) {
    fail(`save ${id}`, describe(error))
    return 'failed'
  }
}
