import { SHARED_STORE_URL } from '../config'
import { EMPTY_DATA, sanitizeAccessData, type AccessData } from './directory'

const TIMEOUT_MS = 8000
const MAX_DOCUMENT_CHARS = 200 * 1024
// jsonblob deletes a blob 3 days after its last write, so visits refresh it early.
const KEEP_ALIVE_THRESHOLD_MS = 48 * 60 * 60 * 1000
let keepAliveSent = false
let lastError = ''

export const getLastSyncError = () => lastError

function fail(operation: string, detail: string) {
  lastError = `${operation} ${detail}`
  console.warn(`Shared store ${lastError}`)
}

const describe = (error: unknown) => (error instanceof DOMException && error.name === 'AbortError' ? 'timed out' : 'blocked (network or CORS)')

function refreshIfExpiringSoon(response: Response, data: AccessData) {
  if (keepAliveSent) return
  const expiresAt = Date.parse(response.headers.get('X-jsonblob-expires-at') ?? '')
  if (Number.isNaN(expiresAt) || expiresAt - Date.now() > KEEP_ALIVE_THRESHOLD_MS) return
  keepAliveSent = true
  void save(data)
}

export type LoadResult = { ok: true; data: AccessData } | { ok: false }

export const isSharedStoreConfigured = SHARED_STORE_URL !== ''

async function request(init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(SHARED_STORE_URL, { ...init, cache: 'no-store', signal: controller.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' } })
  } finally {
    clearTimeout(timer)
  }
}

export async function load(): Promise<LoadResult> {
  try {
    const response = await request({ method: 'GET' })
    if (!response.ok) {
      fail('read', `HTTP ${response.status}`)
      return { ok: false }
    }
    const text = await response.text()
    if (text.length > MAX_DOCUMENT_CHARS) {
      fail('read', 'document too large')
      return { ok: false }
    }
    if (!text.trim()) return { ok: true, data: EMPTY_DATA }
    let data: AccessData
    try {
      data = sanitizeAccessData(JSON.parse(text))
    } catch {
      data = EMPTY_DATA
    }
    lastError = ''
    refreshIfExpiringSoon(response, data)
    return { ok: true, data }
  } catch (error) {
    fail('read', describe(error))
    return { ok: false }
  }
}

export async function save(next: AccessData): Promise<boolean> {
  try {
    const body = JSON.stringify({ version: 1, updatedAt: Date.now(), roles: next.roles, users: next.users, overrides: next.overrides, removed: next.removed })
    if (body.length > MAX_DOCUMENT_CHARS) {
      fail('save', 'document too large')
      return false
    }
    const response = await request({ method: 'PUT', body })
    if (!response.ok) {
      fail('save', `HTTP ${response.status}`)
      return false
    }
    lastError = ''
    return true
  } catch (error) {
    fail('save', describe(error))
    return false
  }
}
