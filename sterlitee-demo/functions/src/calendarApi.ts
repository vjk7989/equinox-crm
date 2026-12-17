import { applicationDefault } from 'firebase-admin/app'

const SERVICE_ACCOUNT = 'crm-functions@regal-park-crm.iam.gserviceaccount.com'
const SCOPE = 'https://www.googleapis.com/auth/calendar.events'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SIGN_URL = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SERVICE_ACCOUNT}:signJwt`
const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const TOKEN_TTL_MS = 50 * 60 * 1000
const MAX_PAGES = 20

export type CalendarEvent = {
  id?: string
  etag?: string
  status?: string
  summary?: string
  description?: string
  updated?: string
  start?: { dateTime?: string; date?: string; timeZone?: string }
  end?: { dateTime?: string; date?: string; timeZone?: string }
  extendedProperties?: { private?: Record<string, string> }
  [field: string]: unknown
}

// permanent = retrying cannot help (not delegated, no calendar, bad request); the caller records it and moves on.
export class CalendarError extends Error {
  constructor(message: string, readonly permanent: boolean, readonly status = 0) {
    super(message)
    this.name = 'CalendarError'
  }
}

const tokens = new Map<string, { token: string; expiresAt: number }>()
export const clearTokenCache = () => tokens.clear()

async function readError(response: Response): Promise<{ reason: string; message: string }> {
  const body = (await response.json().catch(() => null)) as { error?: unknown; error_description?: string } | null
  const error = body?.error
  if (typeof error === 'string') return { reason: error, message: body?.error_description ?? error }
  const detail = error as { message?: string; errors?: { reason?: string }[] } | undefined
  return { reason: detail?.errors?.[0]?.reason ?? '', message: detail?.message ?? `HTTP ${response.status}` }
}

// 429, 5xx and rate-limit 403s are worth retrying on the next run; everything else is a configuration problem.
export async function fail(response: Response, what: string): Promise<never> {
  const { reason, message } = await readError(response)
  const rateLimited = /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/.test(reason)
  const transient = response.status === 429 || response.status >= 500 || rateLimited
  throw new CalendarError(`${what}: ${message}`, !transient, response.status)
}

export async function send(url: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (error) {
    throw new CalendarError(`${what}: network error (${(error as Error).message})`, false)
  }
}

// Tokens are cached per mailbox and scope, so Calendar and Gmail never share one.
const cacheKey = (email: string, scope: string) => `${email}|${scope}`
export const forgetToken = (email: string, scope = SCOPE) => tokens.delete(cacheKey(email, scope))

export async function accessTokenFor(email: string, scope = SCOPE): Promise<string> {
  const cached = tokens.get(cacheKey(email, scope))
  if (cached && cached.expiresAt > Date.now()) return cached.token

  const adc = await applicationDefault().getAccessToken()
  const now = Math.floor(Date.now() / 1000)
  const claims = { iss: SERVICE_ACCOUNT, sub: email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 }
  const signed = await send(
    SIGN_URL,
    { method: 'POST', headers: { Authorization: `Bearer ${adc.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: JSON.stringify(claims) }) },
    'Signing the delegation JWT',
  )
  if (!signed.ok) return fail(signed, 'Signing the delegation JWT')
  const { signedJwt } = (await signed.json()) as { signedJwt: string }

  const exchanged = await send(
    TOKEN_URL,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedJwt }).toString() },
    'Exchanging the delegation JWT',
  )
  if (!exchanged.ok) {
    const { reason, message } = await readError(exchanged.clone())
    // Not delegated, or the user does not exist in the Workspace: permanent for this user.
    if (reason === 'invalid_grant' || reason === 'unauthorized_client') throw new CalendarError(`Calendar access denied for ${email}: ${message}`, true, exchanged.status)
    return fail(exchanged, 'Exchanging the delegation JWT')
  }
  const { access_token: token, expires_in: expiresIn } = (await exchanged.json()) as { access_token: string; expires_in?: number }
  tokens.set(cacheKey(email, scope), { token, expiresAt: Date.now() + Math.min(TOKEN_TTL_MS, Math.max(0, (expiresIn ?? 3600) - 60) * 1000) })
  return token
}

// A 401 can mean the cached token was revoked: drop it and retry once with a fresh one before giving up.
async function callApi(email: string, url: string, init: { method?: string; body?: string }, what: string): Promise<Response> {
  const attempt = async () => {
    const token = await accessTokenFor(email)
    return send(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } }, what)
  }
  const first = await attempt()
  if (first.status !== 401) return first
  forgetToken(email)
  return attempt()
}

export async function upsertEvent(email: string, id: string, body: CalendarEvent): Promise<CalendarEvent> {
  const event = JSON.stringify({ status: 'confirmed', ...body, id })
  const inserted = await callApi(email, `${EVENTS_URL}?sendUpdates=none`, { method: 'POST', body: event }, 'Creating the event')
  if (inserted.ok) return (await inserted.json()) as CalendarEvent
  if (inserted.status !== 409) return fail(inserted, 'Creating the event')
  // 409 means the id exists (also when it was cancelled earlier); a full update revives it.
  const updated = await callApi(email, `${EVENTS_URL}/${encodeURIComponent(id)}?sendUpdates=none`, { method: 'PUT', body: event }, 'Updating the event')
  if (!updated.ok) return fail(updated, 'Updating the event')
  return (await updated.json()) as CalendarEvent
}

export async function deleteEvent(email: string, id: string): Promise<void> {
  const response = await callApi(email, `${EVENTS_URL}/${encodeURIComponent(id)}?sendUpdates=none`, { method: 'DELETE' }, 'Deleting the event')
  if (response.ok || response.status === 404 || response.status === 410) return
  return fail(response, 'Deleting the event')
}

// Only CRM-created events carry crmApp=sterlitee; deleted ones come back as status 'cancelled'.
// truncated is set when MAX_PAGES was hit with more pages left, so the caller must not advance its cursor.
export async function listChanged(email: string, updatedMin: string): Promise<CalendarEvent[] & { truncated?: boolean }> {
  const events: CalendarEvent[] = []
  let pageToken = ''
  let truncated = false
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ updatedMin, showDeleted: 'true', privateExtendedProperty: 'crmApp=sterlitee', maxResults: '250' })
    if (pageToken) query.set('pageToken', pageToken)
    const response = await callApi(email, `${EVENTS_URL}?${query.toString()}`, {}, 'Listing changed events')
    if (!response.ok) return fail(response, 'Listing changed events')
    const body = (await response.json()) as { items?: CalendarEvent[]; nextPageToken?: string }
    events.push(...(body.items ?? []))
    if (!body.nextPageToken) break
    pageToken = body.nextPageToken
    truncated = page === MAX_PAGES - 1
  }
  return truncated ? Object.assign(events, { truncated }) : events
}
