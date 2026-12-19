import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('react', () => ({ useEffect: vi.fn(), useState: vi.fn() }))

import { countdownText, friendlySendError, isWindowOpen, millisOf, newNonce, parseMessage, pickableTemplates, sortMessages, TICK_MARKS, tickState, windowRemainingMs } from './waClient'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const DAY = 24 * 3600_000

describe('millisOf', () => {
  it('reads ISO strings, epoch numbers and Timestamp-like objects', () => {
    expect(millisOf('2026-12-19T10:00:00Z')).toBe(NOW)
    expect(millisOf('2026-12-19T15:30:00+05:30')).toBe(NOW)
    expect(millisOf(NOW)).toBe(NOW)
    expect(millisOf({ toMillis: () => NOW })).toBe(NOW)
    expect(millisOf({ seconds: NOW / 1000, nanoseconds: 500_000_000 })).toBe(NOW)
  })
  it('prefers toMillis over seconds', () => {
    expect(millisOf({ toMillis: () => 5, seconds: 1 })).toBe(5)
  })
  it.each([
    ['garbage string', 'not a date'],
    ['empty string', ''],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['null', null],
    ['undefined', undefined],
    ['boolean', true],
    ['empty object', {}],
    ['string seconds', { seconds: '1700000000' }],
    ['admin JSON form', { _seconds: 1_700_000_000 }],
    ['array', [NOW]],
  ])('returns 0 for %s', (_label, value) => {
    expect(millisOf(value)).toBe(0)
  })
  it('never returns NaN for a Timestamp-like object', () => {
    expect(millisOf({ toMillis: () => Number.NaN })).toBe(0)
    expect(millisOf({ seconds: Number.NaN })).toBe(0)
  })
})

describe('reply window', () => {
  const at = (offsetMs: number) => new Date(NOW - offsetMs).toISOString()
  it('is open 1 ms before 24 h', () => {
    expect(isWindowOpen(at(DAY - 1), NOW)).toBe(true)
    expect(windowRemainingMs(at(DAY - 1), NOW)).toBe(1)
  })
  it('is closed at exactly 24 h and at 24 h + 1 ms', () => {
    expect(isWindowOpen(at(DAY), NOW)).toBe(false)
    expect(windowRemainingMs(at(DAY), NOW)).toBe(0)
    expect(isWindowOpen(at(DAY + 1), NOW)).toBe(false)
    expect(windowRemainingMs(at(DAY + 1), NOW)).toBe(0)
  })
  it('is open for a message that arrived this instant', () => {
    expect(windowRemainingMs(NOW, NOW)).toBe(DAY)
  })
  it('accepts every timestamp shape', () => {
    expect(isWindowOpen({ seconds: (NOW - 3600_000) / 1000 }, NOW)).toBe(true)
    expect(isWindowOpen({ toMillis: () => NOW - 3600_000 }, NOW)).toBe(true)
    expect(isWindowOpen(NOW - 3600_000, NOW)).toBe(true)
  })
  it('is closed with garbage or no inbound', () => {
    for (const value of [undefined, null, '', 'junk', Number.NaN, 0, {}]) expect(isWindowOpen(value, NOW)).toBe(false)
  })
  it('never reports more than 24 h left for a future timestamp', () => {
    expect(windowRemainingMs(NOW + 3600_000, NOW)).toBeLessThanOrEqual(DAY)
  })
})

describe('countdownText', () => {
  it.each([
    [0, 'Reply window closed'],
    [-1, 'Reply window closed'],
    [-DAY, 'Reply window closed'],
    [1, '1m left to reply'],
    [59_000, '1m left to reply'],
    [60_000, '1m left to reply'],
    [60_001, '2m left to reply'],
    [3600_000, '1h 0m left to reply'],
    [23 * 3600_000 + 59 * 60_000, '23h 59m left to reply'],
    [DAY, '24h 0m left to reply'],
  ])('%i ms reads %s', (ms, text) => {
    expect(countdownText(ms)).toBe(text)
  })
  it('never prints a negative number or a seconds fraction', () => {
    for (const ms of [1, 999, 59_999, 3599_999, DAY - 1]) expect(countdownText(ms)).toMatch(/^(\d+h )?\d+m left to reply$/)
  })
  it('handles NaN as closed', () => {
    expect(countdownText(Number.NaN)).toBe('Reply window closed')
  })
})

describe('tickState', () => {
  const RANK = { queued: 0, sent: 1, delivered: 2, read: 3 } as const
  it('maps the four outbound statuses and queues everything else', () => {
    for (const status of ['sent', 'delivered', 'read', 'failed'] as const) expect(tickState('out', status)).toBe(status)
    for (const status of ['', 'queued', 'accepted', 'pending', 'unknown', 'deleted']) expect(tickState('out', status)).toBe('queued')
  })
  it('always shows received for inbound regardless of status', () => {
    expect(tickState('in', 'failed')).toBe('received')
    expect(tickState('in', 'read')).toBe('received')
  })
  it('ranks queued < sent < delivered < read, with read and delivered sharing the double tick', () => {
    const order = ['', 'sent', 'delivered', 'read'].map(status => RANK[tickState('out', status) as keyof typeof RANK])
    expect(order).toEqual([0, 1, 2, 3])
    expect(TICK_MARKS.read).toBe(TICK_MARKS.delivered)
  })
  it('treats mixed-case statuses like lowercase so the display never moves backwards', () => {
    expect(tickState('out', 'Delivered')).toBe('delivered')
    expect(tickState('out', 'READ')).toBe('read')
  })
  it('an error object with status sent still shows sent (the error is only surfaced by parseMessage)', () => {
    const message = parseMessage('m', { direction: 'out', status: 'sent', body: 'x', error: { title: 'Rate limit' } })
    expect(tickState(message.direction, message.status)).toBe('sent')
    expect(message.error).toBe('Rate limit')
  })
})

describe('parseMessage', () => {
  it('inbound media with no text shows [media]', () => {
    expect(parseMessage('m', { direction: 'in', type: 'image', at: NOW })).toMatchObject({ direction: 'in', text: '[media]', template: '', error: '' })
  })
  it('outbound with no body or template gives empty text', () => {
    expect(parseMessage('o', { direction: 'out', status: 'sent', at: NOW }).text).toBe('')
  })
  it('defaults an unknown or missing direction to out', () => {
    expect(parseMessage('a', {}).direction).toBe('out')
    expect(parseMessage('b', { direction: 'IN', text: 'hi' }).direction).toBe('out')
  })
  it('keeps very long text intact', () => {
    const long = 'x'.repeat(100_000)
    expect(parseMessage('l', { direction: 'in', text: long }).text).toHaveLength(100_000)
  })
  it('ignores non-string text, body and template', () => {
    expect(parseMessage('n', { direction: 'out', body: 42, template: { name: 'promo' } })).toMatchObject({ text: '', template: '' })
  })
  it('reads the error from a string or an object title', () => {
    expect(parseMessage('e1', { error: 'boom' }).error).toBe('boom')
    expect(parseMessage('e2', { error: { title: 7 } }).error).toBe('')
    expect(parseMessage('e3', { error: null }).error).toBe('')
  })
  it('uses 0 for a missing or garbage time', () => {
    expect(parseMessage('t', { at: 'soon' }).at).toBe(0)
  })
})

describe('sortMessages', () => {
  const make = (id: string, at: unknown) => parseMessage(id, { at })
  it('sorts oldest first and breaks equal times by id', () => {
    expect(sortMessages([make('b', NOW), make('a', NOW), make('c', NOW - 1)]).map(item => item.id)).toEqual(['c', 'a', 'b'])
  })
  it('puts missing timestamps first, ordered by id', () => {
    expect(sortMessages([make('z', NOW), make('y', undefined), make('x', 'junk')]).map(item => item.id)).toEqual(['x', 'y', 'z'])
  })
  it('gives the same order for every input permutation', () => {
    const list = [make('a', NOW), make('b', NOW), make('c', undefined), make('d', NOW - 5)]
    const expected = sortMessages(list).map(item => item.id)
    expect(sortMessages([...list].reverse()).map(item => item.id)).toEqual(expected)
    expect(sortMessages([list[2], list[0], list[3], list[1]]).map(item => item.id)).toEqual(expected)
  })
  it('does not mutate the input and handles the empty list', () => {
    const list = [make('b', NOW), make('a', NOW - 1)]
    sortMessages(list)
    expect(list.map(item => item.id)).toEqual(['b', 'a'])
    expect(sortMessages([])).toEqual([])
  })
})

describe('pickableTemplates', () => {
  const base = { id: '1', name: 'A', channel: 'whatsapp', api: { enabled: true, name: 'a', language: 'en' } }
  it('drops non-whatsapp, disabled, nameless and api-less templates', () => {
    const list = [
      base,
      { ...base, id: 'email', channel: 'email' },
      { ...base, id: 'caps', channel: 'WhatsApp' },
      { ...base, id: 'off', api: { enabled: false, name: 'a' } },
      { ...base, id: 'truthy', api: { enabled: 'true' as unknown as boolean, name: 'a' } },
      { ...base, id: 'noname', api: { enabled: true, name: '' } },
      { id: 'noapi', name: 'X', channel: 'whatsapp' },
    ]
    expect(pickableTemplates(list, null).map(item => item.id)).toEqual(['1'])
  })
  it('matches statuses by name_language and defaults language to en', () => {
    const list = [base, { ...base, id: 'hi', api: { enabled: true, name: 'a', language: 'hi' } }, { ...base, id: 'nolang', api: { enabled: true, name: 'b' } }]
    expect(pickableTemplates(list, { a_en: { status: 'APPROVED' }, b_en: { status: 'APPROVED' } }).map(item => item.id)).toEqual(['1', 'nolang'])
  })
  it('keeps only exact APPROVED', () => {
    for (const status of ['PENDING', 'REJECTED', 'approved', '', 'PAUSED']) expect(pickableTemplates([base], { a_en: { status } })).toEqual([])
  })
  it('an empty statuses map offers nothing, null offers every live template', () => {
    expect(pickableTemplates([base], {})).toEqual([])
    expect(pickableTemplates([base], null)).toEqual([base])
  })
  it('handles the empty list', () => {
    expect(pickableTemplates([], null)).toEqual([])
  })
})

describe('friendlySendError', () => {
  const GENERIC = 'Something went wrong. Try again.'
  it('shows the server message for permission-denied, or a default', () => {
    expect(friendlySendError({ code: 'functions/permission-denied', message: 'Not your lead' })).toBe('Not your lead')
    expect(friendlySendError({ code: 'permission-denied' })).toBe('You cannot send WhatsApp messages on this lead.')
  })
  it('asks to sign in again for unauthenticated, ignoring the message', () => {
    expect(friendlySendError({ code: 'functions/unauthenticated', message: 'token expired abc' })).toBe('Please sign in again.')
  })
  it.each(['failed-precondition', 'invalid-argument', 'not-found', 'resource-exhausted'])('shows the message for %s with and without the functions/ prefix', code => {
    expect(friendlySendError({ code, message: 'Fix it' })).toBe('Fix it')
    expect(friendlySendError({ code: `functions/${code}`, message: 'Fix it' })).toBe('Fix it')
    expect(friendlySendError({ code: `functions/${code}` })).toBe('Check the message and try again.')
  })
  it.each(['internal', 'unavailable', 'deadline-exceeded', 'already-exists', 'aborted', 'cancelled', 'unknown', 'data-loss', 'out-of-range', 'unimplemented'])('hides the message for %s', code => {
    expect(friendlySendError({ code: `functions/${code}`, message: 'stack trace /srv/x.js' })).toBe(GENERIC)
  })
  it.each([
    ['string', 'boom'],
    ['number', 42],
    ['null', null],
    ['undefined', undefined],
    ['plain Error', new Error('permission-denied')],
    ['numeric code', { code: 7, message: 'x' }],
  ])('falls back to the generic text for a %s throw', (_label, value) => {
    expect(friendlySendError(value)).toBe(GENERIC)
  })
})

describe('newNonce', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('is unique across 1000 calls', () => {
    const values = Array.from({ length: 1000 }, newNonce)
    expect(new Set(values).size).toBe(1000)
    for (const value of values) expect(value).toMatch(/^[\w-]{8,}$/)
  })
  it('is unique across 1000 calls without crypto.randomUUID', () => {
    vi.stubGlobal('crypto', {})
    const values = Array.from({ length: 1000 }, newNonce)
    expect(new Set(values).size).toBe(1000)
  })
})
