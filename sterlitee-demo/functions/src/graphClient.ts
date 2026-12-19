import { scrubToken } from './metaLib'

export const GRAPH_BASE = 'https://graph.facebook.com/v23.0'
const TIMEOUT_MS = 10_000
const RETRYABLE_CODES = new Set([4, 17, 32, 80008, 130429, 131056])

export type GraphOptions = {
  method?: 'GET' | 'POST' | 'DELETE'
  token: string
  body?: unknown
  query?: Record<string, string | number | boolean | undefined>
  base?: string
  timeoutMs?: number
}

export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number,
    readonly subcode: number,
    readonly title: string,
    readonly retryable: boolean,
    readonly userMsg = '',
  ) {
    super(message)
    this.name = 'GraphError'
  }
}

const num = (value: unknown): number => (typeof value === 'number' ? value : 0)

async function request<TData>(url: URL, options: GraphOptions): Promise<TData> {
  const { token } = options
  url.searchParams.set('access_token', token)
  const method = options.method ?? 'GET'
  const signal = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS)
  let response: Response
  let raw: string
  try {
    response = await fetch(url, {
      method,
      headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
    })
    raw = await response.text()
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    const text = timedOut ? 'Graph request timed out' : error instanceof Error ? error.message : String(error)
    throw new GraphError(scrubToken(text, token).slice(0, 300), 0, 0, 0, timedOut ? 'timeout' : 'network', timedOut)
  }
  let json: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>
  } catch {
    // non-JSON body: fall through with the status text
  }
  if (!response.ok) {
    const err = (json.error && typeof json.error === 'object' ? json.error : {}) as Record<string, unknown>
    const code = num(err.code)
    const message = typeof err.message === 'string' ? err.message : `Graph HTTP ${response.status}`
    const title = typeof err.error_user_title === 'string' ? err.error_user_title : typeof err.type === 'string' ? err.type : ''
    const userMsg = typeof err.error_user_msg === 'string' ? err.error_user_msg : ''
    const retryable = response.status === 429 || response.status >= 500 || RETRYABLE_CODES.has(code)
    throw new GraphError(scrubToken(message, token).slice(0, 300), response.status, code, num(err.error_subcode), scrubToken(title, token), retryable, scrubToken(userMsg, token).slice(0, 300))
  }
  return json as TData
}

export function graph<TData = Record<string, unknown>>(path: string, options: GraphOptions): Promise<TData> {
  const url = new URL(`${(options.base ?? GRAPH_BASE).replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`)
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value))
  return request<TData>(url, options)
}

// The token rides on paging.next, so only follow links on the same origin as the base.
function nextUrl(next: string, options: GraphOptions): URL {
  let url: URL
  try {
    url = new URL(next)
    if (url.origin !== new URL(options.base ?? GRAPH_BASE).origin) throw new Error('foreign')
  } catch (error) {
    const foreign = error instanceof Error && error.message === 'foreign'
    throw new GraphError(foreign ? 'paging.next points to a foreign host' : 'paging.next is not a valid URL', 0, 0, 0, foreign ? 'foreign paging host' : 'invalid paging url', false)
  }
  return url
}

type Page<TItem> = { data?: TItem[]; paging?: { next?: string } }

// Collects data[] across paging.next links, stopping at maxPages.
export async function pages<TItem = Record<string, unknown>>(path: string, options: GraphOptions, maxPages = 20): Promise<TItem[]> {
  const out: TItem[] = []
  let page = await graph<Page<TItem>>(path, options)
  for (let count = 1; ; count++) {
    out.push(...(page.data ?? []))
    const next = page.paging?.next
    if (!next || count >= maxPages) return out
    page = await request<Page<TItem>>(nextUrl(next, options), options)
  }
}
