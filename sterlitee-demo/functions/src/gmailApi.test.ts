import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase-admin/app', () => ({ applicationDefault: () => ({ getAccessToken: async () => ({ access_token: 'adc-token' }) }) }))

import { CalendarError, clearTokenCache } from './calendarApi'
import { buildMime, sendMail } from './gmailApi'

const SA = 'crm-functions@regal-park-crm.iam.gserviceaccount.com'
const SIGN_URL = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA}:signJwt`
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
const FROM = 'info@sterlitee.com'
const TO = 'emp@example.com'

type Call = { url: string; init: RequestInit }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const googleError = (status: number, reason = '') => json({ error: { code: status, message: 'nope', errors: [{ reason }] } }, status)

let calls: Call[] = []
let tokens = 0
let sendHandler: () => Response = () => json({ id: 'msg-1' })

beforeEach(() => {
  clearTokenCache()
  calls = []
  tokens = 0
  sendHandler = () => json({ id: 'msg-1' })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init })
    if (url === SIGN_URL) return json({ signedJwt: 'signed' })
    if (url === TOKEN_URL) return json({ access_token: `token-${++tokens}`, expires_in: 3600 })
    return sendHandler()
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const sendCalls = () => calls.filter(call => call.url === SEND_URL)
const decodeRaw = (call: Call) => Buffer.from(JSON.parse(String(call.init.body)).raw, 'base64url').toString('utf8')
const caught = async (promise: Promise<unknown>): Promise<CalendarError> => {
  try {
    await promise
  } catch (error) {
    return error as CalendarError
  }
  throw new Error('expected a rejection')
}

describe('buildMime', () => {
  const mime = buildMime(FROM, TO, 'Payslip for 2026-11', '<p>Hello</p>', [{ filename: 'payslip.pdf', contentType: 'application/pdf', data: Buffer.from('%PDF-1.7') }], 'B1')
  const lines = mime.split('\r\n')

  it('has the headers and a multipart/mixed body with CRLF line endings', () => {
    expect(lines.slice(0, 5)).toEqual([`From: ${FROM}`, `To: ${TO}`, 'Subject: Payslip for 2026-11', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="B1"'])
    expect(lines[5]).toBe('')
    expect(mime).not.toMatch(/[^\r]\n/)
    expect(mime.endsWith('--B1--\r\n')).toBe(true)
  })

  it('html part is base64 and decodes back', () => {
    const start = lines.indexOf('Content-Type: text/html; charset="UTF-8"')
    expect(lines[start + 1]).toBe('Content-Transfer-Encoding: base64')
    expect(Buffer.from(lines[start + 3], 'base64').toString('utf8')).toBe('<p>Hello</p>')
  })

  it('attachments are base64 with filename and content type', () => {
    expect(mime).toContain('Content-Type: application/pdf; name="payslip.pdf"')
    expect(mime).toContain('Content-Disposition: attachment; filename="payslip.pdf"')
    const index = lines.indexOf('Content-Disposition: attachment; filename="payslip.pdf"')
    expect(Buffer.from(lines[index + 2], 'base64').toString()).toBe('%PDF-1.7')
  })

  it('base64 bodies wrap at 76 characters', () => {
    const big = buildMime(FROM, TO, 's', 'x'.repeat(1000), [{ filename: 'a.bin', contentType: 'application/octet-stream', data: new Uint8Array(2000) }], 'B2')
    const bodyLines = big.split('\r\n').filter(line => /^[A-Za-z0-9+/=]+$/.test(line) && line.length > 10)
    expect(bodyLines.length).toBeGreaterThan(10)
    expect(bodyLines.every(line => line.length <= 76)).toBe(true)
  })

  it('non-ASCII subjects and file names use RFC 2047 encoded words', () => {
    const encoded = buildMime(FROM, TO, 'Salary ₹ slip', '<p/>', [{ filename: 'pay₹.pdf', contentType: 'application/pdf', data: new Uint8Array(1) }], 'B3')
    const word = `=?UTF-8?B?${Buffer.from('Salary ₹ slip').toString('base64')}?=`
    expect(encoded).toContain(`Subject: ${word}`)
    expect(encoded).toContain(`filename="=?UTF-8?B?${Buffer.from('pay₹.pdf').toString('base64')}?="`)
  })

  it('CR/LF in header values cannot inject extra headers', () => {
    const injected = buildMime(FROM, 'a@example.com\r\nBcc: evil@example.com', 'Hi\r\nBcc: evil@example.com', '<p/>', [{ filename: 'a\r\nX-Evil: 1.pdf', contentType: 'application/pdf\r\nX-Evil: 2', data: new Uint8Array(1) }], 'B4')
    expect(injected.split('\r\n').filter(line => /^(Bcc|X-Evil):/i.test(line))).toEqual([])
  })

  it('no attachments → only the html part', () => {
    const plain = buildMime(FROM, TO, 's', '<p/>', [], 'B5')
    expect(plain.split('\r\n').filter(line => line === '--B5')).toHaveLength(1)
  })

  it('default boundaries are unique per message', () => {
    expect(buildMime(FROM, TO, 's', 'h')).not.toBe(buildMime(FROM, TO, 's', 'h'))
  })
})

describe('sendMail', () => {
  it('posts base64url raw MIME as the sender with a gmail.send token and returns the id', async () => {
    const id = await sendMail(FROM, TO, 'Subject', '<p>Body</p>', [{ filename: 'a.pdf', contentType: 'application/pdf', data: Buffer.from('%PDF') }])
    expect(id).toBe('msg-1')
    const [call] = sendCalls()
    expect(call.init.method).toBe('POST')
    expect((call.init.headers as Record<string, string>).Authorization).toBe('Bearer token-1')
    const raw = JSON.parse(String(call.init.body)).raw as string
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeRaw(call)).toContain(`From: ${FROM}`)
    expect(decodeRaw(call)).toContain('filename="a.pdf"')
    const claims = JSON.parse(JSON.parse(String(calls.find(item => item.url === SIGN_URL)!.init.body)).payload)
    expect(claims).toMatchObject({ sub: FROM, scope: 'https://www.googleapis.com/auth/gmail.send' })
  })

  it('gmail and calendar tokens are cached separately for the same user', async () => {
    const { accessTokenFor } = await import('./calendarApi')
    await accessTokenFor(FROM)
    await sendMail(FROM, TO, 's', 'h')
    expect(calls.filter(call => call.url === TOKEN_URL)).toHaveLength(2)
  })

  it('reuses the cached token for a second email', async () => {
    await sendMail(FROM, TO, 's', 'h')
    await sendMail(FROM, TO, 's', 'h')
    expect(calls.filter(call => call.url === TOKEN_URL)).toHaveLength(1)
  })

  it('401 once → fresh token and one retry', async () => {
    let attempt = 0
    sendHandler = () => (++attempt === 1 ? googleError(401, 'authError') : json({ id: 'msg-2' }))
    expect(await sendMail(FROM, TO, 's', 'h')).toBe('msg-2')
    expect(sendCalls().map(call => (call.init.headers as Record<string, string>).Authorization)).toEqual(['Bearer token-1', 'Bearer token-2'])
  })

  it('401 twice → permanent error', async () => {
    sendHandler = () => googleError(401, 'authError')
    const error = await caught(sendMail(FROM, TO, 's', 'h'))
    expect(error).toBeInstanceOf(CalendarError)
    expect(error.permanent).toBe(true)
    expect(sendCalls()).toHaveLength(2)
  })

  it.each([[429, '', false], [500, '', false], [403, 'rateLimitExceeded', false], [403, 'dailyLimitExceeded', true], [400, 'invalidArgument', true]])('HTTP %d %s → permanent=%s', async (status, reason, permanent) => {
    sendHandler = () => googleError(status, reason)
    const error = await caught(sendMail(FROM, TO, 's', 'h'))
    expect(error.permanent).toBe(permanent)
    expect(error.message).toMatch(/^Sending the email/)
  })

  it('network failure → transient', async () => {
    sendHandler = () => { throw new TypeError('fetch failed') }
    expect((await caught(sendMail(FROM, TO, 's', 'h'))).permanent).toBe(false)
  })

  it('sender not delegated (invalid_grant) → permanent, no send attempted', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), init })
      if (url === SIGN_URL) return json({ signedJwt: 'signed' })
      return json({ error: 'unauthorized_client', error_description: 'Client is unauthorized' }, 401)
    }))
    const error = await caught(sendMail(FROM, TO, 's', 'h'))
    expect(error.permanent).toBe(true)
    expect(sendCalls()).toEqual([])
  })

  it('a success response without JSON returns an empty id', async () => {
    sendHandler = () => new Response('', { status: 200 })
    expect(await sendMail(FROM, TO, 's', 'h')).toBe('')
  })
})

describe('buildMime options', () => {
  it('is unchanged without options', () => {
    const mime = buildMime(FROM, TO, 'Hello', '<p>x</p>', [], 'B')
    expect(mime).toContain(`From: ${FROM}\r\nTo: ${TO}\r\nSubject: Hello\r\nMIME-Version: 1.0`)
    expect(mime).not.toContain('Reply-To')
  })
  it('adds a quoted from name, reply-to and safe custom headers', () => {
    const mime = buildMime(FROM, TO, 'Hello', '<p>x</p>', [], 'B', { fromName: 'Sterlitee, Regal "Park"', replyTo: 'r@x.co\r\nBcc: z', headers: { 'List-Unsubscribe': '<https://u>', 'Bad Name': 'x', 'X-A': 'v\r\nBcc: y' } })
    expect(mime).toContain('From: "Sterlitee, Regal Park" <info@sterlitee.com>')
    expect(mime).toContain('Reply-To: r@x.co Bcc: z\r\n')
    expect(mime).toContain('List-Unsubscribe: <https://u>')
    expect(mime).toContain('X-A: v Bcc: y')
    expect(mime).not.toContain('Bad Name')
    expect(mime).not.toMatch(/\r\nBcc:/)
  })
  it('encodes a non-ASCII from name', () => {
    expect(buildMime(FROM, TO, 's', 'h', [], 'B', { fromName: 'स्टर्लाइट' })).toMatch(/From: =\?UTF-8\?B\?.+\?= <info@sterlitee.com>/)
  })
})
