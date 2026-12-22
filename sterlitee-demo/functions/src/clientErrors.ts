import './options'
import { logger } from 'firebase-functions/v2'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { isPortalToken } from './hr/auth'
import { googleBlocked, isOwnerEmail, normaliseEmail } from './lib'

export const MAX_STACK = 4096
const MAX_MESSAGE = 500
const MAX_FIELD = 300

// Order matters: tokens go before digit runs so a token containing digits is removed whole.
export function scrub(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/Bearer\s+\S+/gi, 'Bearer [token]')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[token]')
    .replace(/\+?\d(?:[\s-]?\d){9,}/g, '[number]')
    .slice(0, max)
}

export type ClientErrorReport = { message: string; stack: string; page: string; ua: string; release: string }

const pathOf = (value: string): string => {
  try {
    return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(value) ? new URL(value.startsWith('//') ? `https:${value}` : value).pathname : value.split(/[?#]/)[0]
  } catch {
    return ''
  }
}

export function parseReport(data: unknown): ClientErrorReport | null {
  const input = data as Record<string, unknown> | null
  if (!input || typeof input !== 'object' || typeof input.message !== 'string' || !input.message) return null
  // Query strings and hashes can carry tokens, so only the path is kept for the page.
  const page = scrub(typeof input.page === 'string' ? pathOf(input.page) : '', MAX_FIELD)
  return {
    message: scrub(input.message, MAX_MESSAGE),
    stack: scrub(typeof input.stack === 'string' ? input.stack : '', MAX_STACK),
    page,
    ua: scrub(input.ua, MAX_FIELD),
    release: scrub(input.release, 60),
  }
}

// Payload shape that Cloud Error Reporting groups automatically.
export function errorEvent(report: ClientErrorReport) {
  return {
    '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent',
    serviceContext: { service: 'sterlitee-web', version: report.release || 'unknown' },
    message: report.stack ? `${report.message}\n${report.stack}` : report.message,
    context: { httpRequest: { url: report.page, userAgent: report.ua } },
  }
}

export const logClientError = onCall(async request => {
  const token = request.auth?.token
  const email = normaliseEmail(token?.email)
  if (!token || token.email_verified !== true || !email || isPortalToken(token) || googleBlocked(token)) throw new HttpsError('permission-denied', 'Sign in required')
  if (!isOwnerEmail(email) && !(await getFirestore().doc(`allowlist/${email}`).get()).exists) throw new HttpsError('permission-denied', 'Not on the invite list')
  const report = parseReport(request.data)
  if (!report) throw new HttpsError('invalid-argument', 'A message is required')
  logger.error(report.message, errorEvent(report))
  return { ok: true }
})
