import { createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export type RecordedRequest = { method: string; path: string; query: Record<string, string>; body: unknown }
export type Injection = { status?: number; code?: number; subcode?: number; delay?: number; times?: number }

// Route names double as keys for inject() and set(). Order matters: /:leadgenId is the catch-all.
const ROUTES: { name: string; method: string; pattern: RegExp; field?: string }[] = [
  { name: 'messages', method: 'POST', pattern: /^\/[^/]+\/messages$/ },
  { name: 'templates.get', method: 'GET', pattern: /^\/[^/]+\/message_templates$/ },
  { name: 'templates.post', method: 'POST', pattern: /^\/[^/]+\/message_templates$/ },
  { name: 'templates.delete', method: 'DELETE', pattern: /^\/[^/]+\/message_templates$/ },
  { name: 'leads', method: 'GET', pattern: /^\/[^/]+\/leads$/ },
  { name: 'forms', method: 'GET', pattern: /^\/[^/]+\/leadgen_forms$/ },
  { name: 'insights', method: 'GET', pattern: /^\/act_[^/]+\/insights$/ },
  { name: 'subscribed_apps', method: 'POST', pattern: /^\/[^/]+\/subscribed_apps$/ },
  { name: 'pageToken', method: 'GET', pattern: /^\/[^/]+$/, field: 'access_token' },
  { name: 'lead', method: 'GET', pattern: /^\/[^/]+$/ },
]

const DEFAULTS: Record<string, unknown> = {
  messages: { messaging_product: 'whatsapp', messages: [{ id: 'wamid.FAKE' }] },
  'templates.get': { data: [] },
  'templates.post': { id: '1', status: 'PENDING' },
  'templates.delete': { success: true },
  leads: { data: [] },
  forms: { data: [] },
  insights: { data: [] },
  subscribed_apps: { success: true },
  pageToken: { access_token: 'PAGE-TOKEN-FAKE', id: '555' },
  lead: {
    id: 'lead-1',
    created_time: '2026-01-01T00:00:00+0000',
    field_data: [
      { name: 'full_name', values: ['Test Lead'] },
      { name: 'phone_number', values: ['+919999999999'] },
      { name: 'email', values: ['test@example.com'] },
    ],
  },
}

// Same scheme metaLib.verifySignature checks.
export const signWebhook = (rawBody: string | Buffer, appSecret: string): string =>
  'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex')

export function createGraphFake() {
  const requests: RecordedRequest[] = []
  const canned = new Map<string, unknown>()
  const pageSets = new Map<string, unknown[][]>()
  const injections = new Map<string, Injection>()
  let server: Server | undefined
  let base = ''

  const handle = async (name: string, query: Record<string, string>, origin: string, path: string) => {
    const injection = injections.get(name)
    if (injection) {
      if (injection.times !== undefined && --injection.times <= 0) injections.delete(name)
      if (injection.delay) await new Promise((resolve) => setTimeout(resolve, injection.delay))
      if (injection.status && injection.status >= 400) {
        const error = { message: `Fake Graph error for token ${query.access_token ?? ''}`, type: 'GraphMethodException', code: injection.code ?? 1, error_subcode: injection.subcode ?? 0, error_user_title: 'Fake error' }
        return { status: injection.status, json: { error } }
      }
    }
    const sets = pageSets.get(name)
    if (sets) {
      const index = Number(query.page ?? 0)
      const next = index + 1 < sets.length ? `${origin}${path}?${new URLSearchParams({ ...query, page: String(index + 1) })}` : undefined
      return { status: 200, json: { data: sets[index] ?? [], ...(next ? { paging: { next } } : {}) } }
    }
    return { status: 200, json: canned.has(name) ? canned.get(name) : DEFAULTS[name] }
  }

  return {
    requests,
    get base() { return base },
    async start(): Promise<string> {
      server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          const url = new URL(req.url ?? '/', 'http://fake')
          const query = Object.fromEntries(url.searchParams)
          const text = Buffer.concat(chunks).toString('utf8')
          let body: unknown = text || undefined
          try { if (text) body = JSON.parse(text) } catch { /* keep raw text */ }
          requests.push({ method: req.method ?? '', path: url.pathname, query, body })
          const route = ROUTES.find((r) => r.method === req.method && r.pattern.test(url.pathname) && (!r.field || query.fields === r.field))
          if (!route) { res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'no route', code: 100 } })); return }
          void handle(route.name, query, base, url.pathname).then(({ status, json }) => {
            res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json))
          })
        })
      })
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      return base
    },
    async stop(): Promise<void> {
      server?.closeAllConnections()
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    },
    // Fixed JSON body for a route.
    set(name: string, body: unknown) { canned.set(name, body) },
    // Paged { data, paging.next } responses, one array per page.
    setPages(name: string, pages: unknown[][]) { pageSets.set(name, pages) },
    inject(name: string, injection: Injection) { injections.set(name, { ...injection }) },
    reset() { requests.length = 0; canned.clear(); pageSets.clear(); injections.clear() },
    signWebhook,
  }
}
