import { SHARED_STORE_URL } from '../config'
import { EMPTY_DATA, sanitizeAccessData, type AccessData } from './directory'

const TIMEOUT_MS = 8000
const MAX_DOCUMENT_CHARS = 200 * 1024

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
    if (!response.ok) return { ok: false }
    const text = await response.text()
    if (text.length > MAX_DOCUMENT_CHARS) return { ok: false }
    if (!text.trim()) return { ok: true, data: EMPTY_DATA }
    try {
      return { ok: true, data: sanitizeAccessData(JSON.parse(text)) }
    } catch {
      return { ok: true, data: EMPTY_DATA }
    }
  } catch {
    return { ok: false }
  }
}

export async function save(next: AccessData): Promise<boolean> {
  try {
    const body = JSON.stringify({ version: 1, updatedAt: Date.now(), roles: next.roles, users: next.users, overrides: next.overrides, removed: next.removed })
    if (body.length > MAX_DOCUMENT_CHARS) return false
    const response = await request({ method: 'PUT', body })
    return response.ok
  } catch {
    return false
  }
}
