import { describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn() } }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: class extends Error {}, onCall: vi.fn() }))

const { MAX_STACK, errorEvent, parseReport, scrub } = await import('./clientErrors')

describe('scrub', () => {
  it('removes emails, 10+ digit numbers and tokens', () => {
    expect(scrub('fail for ravi@sterlitee.com', 200)).toBe('fail for [email]')
    expect(scrub('call 98765 43210 or +919876543210', 200)).toBe('call [number] or [number]')
    expect(scrub('short 123456789 ok', 200)).toBe('short 123456789 ok')
    expect(scrub('Authorization: Bearer abc.def', 200)).toBe('Authorization: Bearer [token]')
    expect(scrub('jwt eyJhbGciOi.eyJzdWIiOiIx.sig_nature', 200)).toBe('jwt [token]')
    expect(scrub(`key ${'a1'.repeat(20)}`, 200)).toBe('key [token]')
  })
})

describe('parseReport', () => {
  it('requires a message and caps the stack at 4KB', () => {
    expect(parseReport({})).toBeNull()
    expect(parseReport(null)).toBeNull()
    expect(parseReport({ message: 'x', stack: 'line\n'.repeat(5000) })?.stack.length).toBe(MAX_STACK)
  })

  it('drops the query string and hash from the page and scrubs the rest', () => {
    const report = parseReport({ message: 'boom a@b.com', page: '/leads?token=secret#x', ua: 'UA', release: 'r1' })
    expect(report).toMatchObject({ message: 'boom [email]', page: '/leads', ua: 'UA', release: 'r1' })
  })
})

describe('errorEvent', () => {
  it('builds an Error Reporting payload', () => {
    const event = errorEvent({ message: 'm', stack: 's', page: '/p', ua: 'u', release: '' })
    expect(event).toMatchObject({ message: 'm\ns', serviceContext: { service: 'sterlitee-web', version: 'unknown' }, context: { httpRequest: { url: '/p', userAgent: 'u' } } })
    expect(event['@type']).toContain('ReportedErrorEvent')
  })
})
