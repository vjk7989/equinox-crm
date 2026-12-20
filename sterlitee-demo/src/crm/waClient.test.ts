import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('react', () => ({ useEffect: vi.fn(), useState: vi.fn() }))

import { countdownText, friendlySendError, isWindowOpen, parseMessage, pickableTemplates, sortMessages, tickState, windowRemainingMs } from './waClient'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const hoursAgo = (hours: number) => new Date(NOW - hours * 3600_000).toISOString()

describe('window', () => {
  it('is open inside 24 hours and closed after or when never inbound', () => {
    expect(isWindowOpen(hoursAgo(23), NOW)).toBe(true)
    expect(isWindowOpen(hoursAgo(25), NOW)).toBe(false)
    expect(isWindowOpen(undefined, NOW)).toBe(false)
    expect(windowRemainingMs(hoursAgo(20), NOW)).toBe(4 * 3600_000)
  })
  it('words the countdown', () => {
    expect(countdownText(4 * 3600_000 + 30 * 60_000)).toBe('4h 30m left to reply')
    expect(countdownText(12 * 60_000)).toBe('12m left to reply')
    expect(countdownText(0)).toBe('Reply window closed')
  })
})

describe('messages', () => {
  it('maps status to a tick state', () => {
    expect(tickState('in', 'received')).toBe('received')
    expect(tickState('out', 'sent')).toBe('sent')
    expect(tickState('out', 'delivered')).toBe('delivered')
    expect(tickState('out', 'read')).toBe('read')
    expect(tickState('out', 'failed')).toBe('failed')
    expect(tickState('out', '')).toBe('queued')
  })
  it('parses inbound text, outbound body and the failure reason', () => {
    expect(parseMessage('a', { direction: 'in', text: 'hi', at: hoursAgo(1) }).text).toBe('hi')
    expect(parseMessage('b', { direction: 'out', body: 'yo', status: 'failed', error: { code: 131047, title: 'Re-engagement message' }, at: hoursAgo(1) })).toMatchObject({ text: 'yo', error: 'Re-engagement message' })
    expect(parseMessage('c', { direction: 'out', template: 'promo', at: hoursAgo(1) }).text).toBe('Template: promo')
  })
  it('sorts oldest first', () => {
    const sorted = sortMessages([parseMessage('x', { at: hoursAgo(1) }), parseMessage('y', { at: hoursAgo(3) })])
    expect(sorted.map(item => item.id)).toEqual(['y', 'x'])
  })
})

describe('pickableTemplates', () => {
  const live = { id: '1', name: 'A', channel: 'whatsapp', api: { enabled: true, name: 'a', language: 'en' } }
  const list = [live, { ...live, id: '2', api: { enabled: true, name: 'b', language: 'en' } }, { ...live, id: '3', channel: 'email' }, { ...live, id: '4', api: { enabled: false, name: 'c' } }]
  it('keeps only approved ones when statuses are known', () => {
    expect(pickableTemplates(list, { a_en: { status: 'APPROVED' }, b_en: { status: 'PENDING' } }).map(item => item.id)).toEqual(['1'])
  })
  it('keeps every live one when statuses are unreadable', () => {
    expect(pickableTemplates(list, null).map(item => item.id)).toEqual(['1', '2'])
  })
})

describe('friendlySendError', () => {
  it('shows server messages for precondition errors and hides internals', () => {
    expect(friendlySendError({ code: 'functions/failed-precondition', message: 'WhatsApp is switched off in Settings' })).toBe('WhatsApp is switched off in Settings')
    expect(friendlySendError({ code: 'functions/internal', message: 'internal' })).toBe('Something went wrong. Try again.')
  })
})

describe('B9 bot state', () => {
  const NOW = 1_000_000
  const bot = { enabled: true, testNumbers: [] as string[] }
  it('is off when the bot is off or the lead is not a test number', async () => {
    const { botState } = await import('./waClient')
    expect(botState({ ...bot, enabled: false }, { phone: '+91 98765 43210' }, NOW)).toEqual({ kind: 'off' })
    expect(botState({ enabled: true, testNumbers: ['9000000000'] }, { phone: '+91 98765 43210' }, NOW)).toEqual({ kind: 'off' })
    expect(botState({ enabled: true, testNumbers: ['+91 98765 43210'] }, { phone: '9876543210' }, NOW)).toEqual({ kind: 'active' })
  })
  it('is paused only while the pause lasts', async () => {
    const { botState } = await import('./waClient')
    expect(botState(bot, { phone: '9876543210', waBotPausedUntil: NOW + 5 }, NOW)).toEqual({ kind: 'paused', until: NOW + 5 })
    expect(botState(bot, { phone: '9876543210', waBotPausedUntil: NOW }, NOW)).toEqual({ kind: 'active' })
    expect(botState(bot, { phone: '9876543210', waBotPausedUntil: 'x' }, NOW)).toEqual({ kind: 'active' })
  })
  it('limits Resume to the owner, admin and marketing', async () => {
    const { canResumeBot } = await import('./waClient')
    expect(canResumeBot(true, 'x@y.com', 'a@b.com')).toBe(true)
    expect(canResumeBot(false, 'Own@Sterlitee.com', 'own@sterlitee.com')).toBe(true)
    expect(canResumeBot(false, 'x@y.com', 'a@b.com')).toBe(false)
    expect(canResumeBot(false, '', '')).toBe(false)
  })
  it('turns a missing callable into a disabled state', async () => {
    const { friendlyResumeError, parseMessage } = await import('./waClient')
    expect(friendlyResumeError({ code: 'functions/not-found' }).unavailable).toBe(true)
    expect(friendlyResumeError({ code: 'functions/permission-denied' }).unavailable).toBe(false)
    expect(parseMessage('m', { direction: 'out', bot: true, body: 'hi' }).bot).toBe(true)
    expect(parseMessage('m', { direction: 'out', body: 'hi' }).bot).toBe(false)
  })
})
