import { SHARED_DOCUMENT_ID, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config'
import { EMPTY_DATA, sanitizeAccessData, type AccessData } from './directory'

const TIMEOUT_MS = 8000
const MAX_DOCUMENT_CHARS = 200 * 1024
let lastError = ''

export const getLastSyncError = () => lastError

function fail(operation: string, detail: string) {
  lastError = `${operation} ${detail}`
  console.warn(`Shared store ${lastError}`)
}

const describe = (error: unknown) => (error instanceof DOMException && error.name === 'AbortError' ? 'timed out' : 'blocked (network or CORS)')

export type LoadResult = { ok: true; data: AccessData } | { ok: false }

export const isSharedStoreConfigured = SUPABASE_URL !== '' && SUPABASE_PUBLISHABLE_KEY !== ''

const DOCUMENT_URL = `${SUPABASE_URL}/rest/v1/shared_documents?id=eq.${SHARED_DOCUMENT_ID}`

async function request(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: controller.signal, headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json', Accept: 'application/json', Prefer: 'return=representation' } })
  } finally {
    clearTimeout(timer)
  }
}

export async function load(): Promise<LoadResult> {
  try {
    const response = await request(`${DOCUMENT_URL}&select=doc`, { method: 'GET' })
    if (!response.ok) {
      fail('read', `HTTP ${response.status}`)
      return { ok: false }
    }
    const text = await response.text()
    if (text.length > MAX_DOCUMENT_CHARS) {
      fail('read', 'document too large')
      return { ok: false }
    }
    const rows: unknown = JSON.parse(text)
    if (!Array.isArray(rows) || rows.length !== 1) {
      fail('read', 'shared row missing')
      return { ok: false }
    }
    let data: AccessData
    try {
      data = sanitizeAccessData((rows[0] as { doc?: unknown }).doc)
    } catch {
      data = EMPTY_DATA
    }
    lastError = ''
    return { ok: true, data }
  } catch (error) {
    fail('read', describe(error))
    return { ok: false }
  }
}

export async function save(next: AccessData): Promise<boolean> {
  try {
    const doc = { version: 1, updatedAt: Date.now(), roles: next.roles, users: next.users, overrides: next.overrides, removed: next.removed }
    const body = JSON.stringify({ doc, updated_at: new Date().toISOString() })
    if (body.length > MAX_DOCUMENT_CHARS) {
      fail('save', 'document too large')
      return false
    }
    const response = await request(DOCUMENT_URL, { method: 'PATCH', body })
    if (!response.ok) {
      fail('save', `HTTP ${response.status}`)
      return false
    }
    const rows: unknown = await response.json()
    if (!Array.isArray(rows) || rows.length !== 1) {
      fail('save', 'not permitted (row not updated)')
      return false
    }
    lastError = ''
    return true
  } catch (error) {
    fail('save', describe(error))
    return false
  }
}
