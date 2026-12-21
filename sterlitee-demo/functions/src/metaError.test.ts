import { describe, expect, it } from 'vitest'
import { HttpsError } from 'firebase-functions/v2/https'
import { GraphError } from './graphClient'
import { APP_BLOCKED_MESSAGE, AD_ACCOUNT_MESSAGE, metaHttpsError, TOKEN_EXPIRED_MESSAGE } from './metaError'

const graphError = (message: string, code: number, subcode = 0) => new GraphError(message, 400, code, subcode, '', false)
const caught = (error: unknown, ...rest: [string?, boolean?]): HttpsError => {
  try { metaHttpsError(error, ...rest) } catch (thrown) { return thrown as HttpsError }
  throw new Error('did not throw')
}

describe('metaHttpsError', () => {
  it('maps subcode 5258005 to the blocked-app message', () => {
    const error = caught(graphError('x', 200, 5258005))
    expect(error).toMatchObject({ code: 'failed-precondition', message: APP_BLOCKED_MESSAGE })
  })
  it('maps an "API access blocked" message to the blocked-app message', () => {
    expect(caught(graphError('API access blocked.', 1))).toMatchObject({ code: 'failed-precondition', message: APP_BLOCKED_MESSAGE })
  })
  it('maps code 190 to the reconnect message', () => {
    expect(caught(graphError('Invalid OAuth access token', 190))).toMatchObject({ code: 'failed-precondition', message: TOKEN_EXPIRED_MESSAGE })
  })
  it('keeps the ad-account message for codes 200 and 10', () => {
    for (const code of [200, 10]) expect(caught(graphError('denied', code))).toMatchObject({ code: 'permission-denied', message: AD_ACCOUNT_MESSAGE })
  })
  it('leaves 200/10 generic when the caller is not ad related', () => {
    expect(caught(graphError('denied', 200), undefined, false)).toMatchObject({ code: 'unavailable', message: 'Meta: denied' })
  })
  it('leaves other Graph errors unavailable, with optional detail', () => {
    expect(caught(graphError('boom', 1))).toMatchObject({ code: 'unavailable', message: 'Meta: boom' })
    expect(caught(graphError('boom', 1), 'boom - more')).toMatchObject({ code: 'unavailable', message: 'Meta: boom - more' })
  })
  it('rethrows non-Graph errors untouched', () => {
    const plain = new Error('plain')
    expect(caught(plain)).toBe(plain)
  })
})
