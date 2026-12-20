import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LEGACY_WA_BOT as DEFAULT_WA_BOT } from './waBotLegacy.testutil'
import { makeDb } from './waFakeDb.testutil'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler }))

import { handleBotInbound } from './waBot'

type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const { db } = makeDb(docs)
const NOW = Date.parse('2026-12-21T05:00:00Z') // 10:30 IST, Monday
const KEY = '9740232626'

const setBot = (patch: Data = {}) => docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true, ...patch } } })
const msg = (text: string, extra: Data = {}) => ({ direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text, ...extra })
const pick = (id: string, title = '') => msg(title, { type: 'interactive', replyId: id, replyTitle: title })
const send = (wamid: string, message: Data, now = NOW) => handleBotInbound(db, wamid, message, now)
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/')).map(([, data]) => data)
const activities = () => [...docs.entries()].filter(([path]) => path.startsWith('lead_activities/')).map(([, data]) => data)
const session = () => docs.get(`wa_bot_sessions/${KEY}`) as Data
const texts = () => outbox().map(item => String(item.text ?? ''))

beforeEach(() => {
  docs.clear()
  setBot()
  docs.set('crm_leads/L1', { phone: '+919740232626', phoneKey: KEY, exec: 'Asha' })
})

describe('waBot engine', () => {
  it('does nothing when the bot is off, the number is not a test number, or the message is a STOP', async () => {
    setBot({ enabled: false })
    expect(await send('w1', msg('hi'))).toBe('off')
    setBot({ testNumbers: ['9000000000'] })
    expect(await send('w2', msg('hi'))).toBe('skip')
    setBot()
    expect(await send('w3', msg('stop'))).toBe('skip')
    expect(await send('w4', { ...msg('hi'), direction: 'out' })).toBe('skip')
    expect(outbox()).toHaveLength(0)
  })

  it('answers a first message with the welcome list as a service message', async () => {
    expect(await send('w1', msg('hi'))).toBe('replied')
    const [welcome] = outbox()
    expect(welcome).toMatchObject({ leadId: 'L1', category: 'service', status: 'queued', interactive: { type: 'list', header: 'Sterlitee Regal Park' } })
    expect((welcome.interactive as { rows: unknown[] }).rows).toHaveLength(4)
    expect(session()).toMatchObject({ nodeId: 'root', step: 'menu', processed: ['w1'] })
    expect(activities()[0]).toMatchObject({ kind: 'whatsapp', meta: { bot: true, nodeId: 'root', choice: 'restart' } })
  })

  it('opens a node from a list reply, a typed number and a title', async () => {
    await send('w1', msg('hi'))
    await send('w2', pick('n:info', 'More info'))
    expect(session()).toMatchObject({ nodeId: 'info' })
    await send('w3', msg('1'))
    expect(texts().some(text => text.includes('https://heyzine.com/sterliteeregalpark'))).toBe(true)
    const count = outbox().length
    await send('w4', msg('Master plan'))
    expect(outbox().length).toBeGreaterThan(count)
    expect(activities().at(-1)).toMatchObject({ meta: { choice: 'n:masterplan' } })
  })

  it('keeps stale buttons working and restarts from an unknown node', async () => {
    await send('w1', msg('hi'))
    await send('w2', pick('n:hierarchy'))
    await send('w3', pick('n:info'))
    expect(session()).toMatchObject({ nodeId: 'info' })
    await send('w4', pick('n:gone'))
    expect(session()).toMatchObject({ nodeId: 'root' })
  })

  it('restart keyword and session TTL return to root', async () => {
    await send('w1', msg('hi'))
    await send('w2', pick('n:info'))
    await send('w3', msg('Menu'))
    expect(session()).toMatchObject({ nodeId: 'root' })
    await send('w4', pick('n:info'))
    await send('w5', msg('anything'), NOW + 25 * 3600_000)
    expect(session()).toMatchObject({ nodeId: 'root' })
    expect(outbox().filter(item => (item.interactive as { type?: string } | undefined)?.type === 'list').length).toBeGreaterThanOrEqual(3)
  })

  it('sends the fallback and menu on invalid input, then hands over at maxInvalid', async () => {
    await send('w1', msg('hi'))
    const before = outbox().length
    await send('w2', msg('blah'))
    expect(texts()).toContain(DEFAULT_WA_BOT.fallbackText)
    expect(outbox().length - before).toBe(2)
    expect(session()).toMatchObject({ invalid: 1 })
    await send('w3', msg('blah again'))
    expect(session()).toMatchObject({ pausedBy: 'invalid' })
    expect(Number(session().pausedUntil)).toBeGreaterThan(NOW)
  })

  it('a handover keyword pauses and a paused chat gets no reply', async () => {
    await send('w1', msg('hi'))
    await send('w2', msg('I want an agent please'))
    expect(session()).toMatchObject({ pausedBy: 'customer' })
    const count = outbox().length
    expect(await send('w3', msg('hi'), NOW + 3600_000)).toBe('paused')
    expect(outbox()).toHaveLength(count)
    expect(await send('w4', msg('hi'), NOW + 13 * 3600_000)).toBe('replied')
    expect(session()).toMatchObject({ pausedBy: null, nodeId: 'root' })
    expect(docs.get('crm_leads/L1')).toMatchObject({ waBotPausedUntil: 0 })
  })

  it('marks every bot outbox doc with source bot', async () => {
    await send('w1', msg('hi'))
    expect(outbox().every(item => item.source === 'bot')).toBe(true)
  })

  it('the ai node shows the placeholder with options to reach a person', async () => {
    await send('w1', pick('n:ai'))
    expect(outbox()[0]).toMatchObject({ interactive: { type: 'button', body: expect.stringContaining('coming soon') } })
  })

  it('asks for opt-in once after info, and records the answer', async () => {
    await send('w1', pick('n:masterplan'))
    expect(outbox().at(-1)).toMatchObject({ interactive: { type: 'button', buttons: [{ id: 'o:yes' }, { id: 'o:no' }] } })
    expect(session()).toMatchObject({ step: 'optin', optInAsked: true })
    await send('w2', pick('o:yes'))
    expect(docs.get('crm_leads/L1')).toMatchObject({ waOptIn: true, waOptInSource: 'wa_bot' })
    expect(session()).toMatchObject({ step: 'menu', nodeId: 'info' })
    const count = outbox().length
    await send('w3', pick('n:elevations'))
    expect(outbox().slice(count).some(item => (item.interactive as { type?: string } | undefined)?.type === 'button')).toBe(false)
  })

  it('replaying a wamid creates no new docs', async () => {
    await send('w1', msg('hi'))
    const before = docs.size
    expect(await send('w1', msg('hi'))).toBe('duplicate')
    expect(docs.size).toBe(before)
  })

  it('concurrent messages are handled in order', async () => {
    await Promise.all([send('w1', msg('hi')), send('w2', pick('n:info')), send('w3', msg('1'))])
    expect(session()).toMatchObject({ lastWamid: 'w3', processed: ['w1', 'w2', 'w3'], nodeId: 'info' })
  })

  it('never replies to an opted-out customer', async () => {
    docs.set(`wa_optouts/${KEY}`, { phoneKey: KEY })
    expect(await send('w1', msg('hi'))).toBe('skip')
    docs.delete(`wa_optouts/${KEY}`)
    docs.set('crm_leads/L1', { phoneKey: KEY, waOptOut: true })
    expect(await send('w2', msg('hi'))).toBe('skip')
    expect(outbox()).toHaveLength(0)
  })
})
