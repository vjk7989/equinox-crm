import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { GraphError, graph, pages } from './graphClient'
import { createGraphFake } from './graphFake'
import { verifySignature } from './metaLib'

const fake = createGraphFake()
const TOKEN = 'EAAB+secret/token=1'
let base = ''

beforeAll(async () => { base = await fake.start() })
afterAll(() => fake.stop())
beforeEach(() => fake.reset())

const fail = async (promise: Promise<unknown>): Promise<GraphError> => {
  try { await promise } catch (error) { return error as GraphError }
  throw new Error('expected rejection')
}

describe('graph', () => {
  it('sends the token and body, and returns JSON', async () => {
    const out = await graph<{ messages: { id: string }[] }>('123/messages', { method: 'POST', token: TOKEN, base, body: { to: '1' }, query: { x: 1 } })
    expect(out.messages[0].id).toBe('wamid.FAKE')
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/123/messages', body: { to: '1' }, query: { access_token: TOKEN, x: '1' } })
  })

  it('serves the lead and template routes', async () => {
    const lead = await graph<{ field_data: unknown[] }>('999', { token: TOKEN, base })
    expect(lead.field_data).toHaveLength(3)
    await graph('55/message_templates', { method: 'DELETE', token: TOKEN, base, query: { name: 'a' } })
    expect(fake.requests[1]).toMatchObject({ method: 'DELETE', query: { name: 'a' } })
  })

  it('follows paging.next over 3 pages', async () => {
    fake.setPages('leads', [[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }], [{ id: 'd' }]])
    const out = await pages<{ id: string }>('form1/leads', { token: TOKEN, base })
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(fake.requests).toHaveLength(3)
    expect(fake.requests.every((r) => r.query.access_token === TOKEN)).toBe(true)
  })

  it('caps pages', async () => {
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }], [{ id: 'c' }]])
    expect(await pages('form1/leads', { token: TOKEN, base }, 2)).toHaveLength(2)
  })

  it('times out as retryable', async () => {
    fake.inject('messages', { delay: 300 })
    const error = await fail(graph('1/messages', { method: 'POST', token: TOKEN, base, timeoutMs: 50 }))
    expect(error).toMatchObject({ retryable: true, title: 'timeout' })
  })

  it.each([
    [429, 4, true],
    [400, 130429, true],
    [400, 131056, true],
    [500, 1, true],
    [503, 1, true],
    [400, 100, false],
    [401, 190, false],
  ])('status %i code %i retryable=%s', async (status, code, retryable) => {
    fake.inject('forms', { status, code, subcode: 7 })
    const error = await fail(graph('p/leadgen_forms', { token: TOKEN, base }))
    expect(error).toBeInstanceOf(GraphError)
    expect(error).toMatchObject({ status, code, subcode: 7, retryable })
  })

  it('never leaks the token in error text', async () => {
    fake.inject('forms', { status: 400, code: 190 })
    const error = await fail(graph('p/leadgen_forms', { token: TOKEN, base }))
    for (const text of [error.message, error.title, String(error), JSON.stringify(error)]) {
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(encodeURIComponent(TOKEN))
    }
    const network = await fail(graph('x', { token: TOKEN, base: 'http://127.0.0.1:1' }))
    expect(network.message).not.toContain(TOKEN)
    expect(network.retryable).toBe(false)
  })
})

describe('signWebhook', () => {
  it('round-trips through metaLib.verifySignature', () => {
    const raw = JSON.stringify({ object: 'page', entry: [] })
    const header = fake.signWebhook(raw, 'app-secret')
    expect(verifySignature(Buffer.from(raw), header, 'app-secret')).toBe(true)
    expect(verifySignature(Buffer.from(raw + ' '), header, 'app-secret')).toBe(false)
    expect(verifySignature(Buffer.from(raw), header, 'other')).toBe(false)
  })
})
