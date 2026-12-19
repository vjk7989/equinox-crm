import { graph, GRAPH_BASE } from './graphClient'

const PAGE_ID = /^\d{1,30}$/
const TTL_MS = 50 * 60_000
const cache = new Map<string, { token: string; expires: number }>()
const keyOf = (pageId: string, sysToken: string) => `${pageId}:${sysToken}`

export const clearPageTokenCache = () => cache.clear()

// A system-user token cannot call page edges (leadgen_forms, subscribed_apps, lead reads); the page's own token comes from /{pageId}?fields=access_token.
// Any failure falls back to the given token, so a plain Page token keeps working. Neither token is logged.
export async function pageToken(sysToken: string, pageId: string, base = GRAPH_BASE): Promise<string> {
  if (!PAGE_ID.test(pageId)) return sysToken
  const hit = cache.get(keyOf(pageId, sysToken))
  if (hit && hit.expires > Date.now()) return hit.token
  try {
    const { access_token: token } = await graph<{ access_token?: unknown }>(pageId, { token: sysToken, base, query: { fields: 'access_token' } })
    if (typeof token !== 'string' || !token) return sysToken
    cache.set(keyOf(pageId, sysToken), { token, expires: Date.now() + TTL_MS })
    return token
  } catch {
    return sysToken
  }
}

export const needsPageToken = (error: unknown): boolean => error instanceof Error && /Page Access Token/i.test(error.message)

// Tries the cached Page token (else the given token); only when Meta says a Page token is required does it exchange once and retry.
export async function withPageToken<TResult>(sysToken: string, pageId: string, base: string, run: (token: string) => Promise<TResult>): Promise<TResult> {
  const key = keyOf(pageId, sysToken)
  const cached = cache.get(key)
  const first = cached && cached.expires > Date.now() ? cached.token : sysToken
  try {
    return await run(first)
  } catch (error) {
    if (!PAGE_ID.test(pageId) || !needsPageToken(error)) throw error
    // A revoked cached Page token must not stay for the rest of the TTL: drop it and exchange fresh, once.
    if (first !== sysToken) cache.delete(key)
    const exchanged = await pageToken(sysToken, pageId, base)
    if (exchanged === sysToken) throw error
    return run(exchanged)
  }
}
