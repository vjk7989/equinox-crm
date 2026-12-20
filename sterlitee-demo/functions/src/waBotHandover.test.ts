import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LEGACY_WA_BOT as DEFAULT_WA_BOT } from './waBotLegacy.testutil'
import { makeDb } from './waFakeDb.testutil'

const actor = vi.hoisted(() => ({ current: { email: 'admin@sterlitee.com', isAdmin: true, isHr: true, role: 'admin' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))

import { handleBotInbound } from './waBot'
import { extendPause, hoursState, resumeBot } from './waBotHandover'

type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const { db } = makeDb(docs)
const IST = (date: string, time: string) => Date.parse(`${date}T${time}:00+05:30`)
const MON_1030 = IST('2026-12-21', '10:30')
const KEY = '9740232626'
const HOURS = DEFAULT_WA_BOT.businessHours

let seq = 0
const msg = (text: string) => ({ direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text })
const send = (text: string, now = MON_1030) => handleBotInbound(db, `w${++seq}`, msg(text), now)
const byPrefix = (prefix: string) => [...docs.entries()].filter(([path]) => path.startsWith(prefix)).map(([, data]) => data)
const session = () => docs.get(`wa_bot_sessions/${KEY}`) as Data
const setBot = (patch: Data = {}) => docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true, ...patch } } })

beforeEach(() => {
  seq = 0
  docs.clear()
  setBot()
  actor.current = { email: 'admin@sterlitee.com', isAdmin: true, isHr: true, role: 'admin' }
  docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, exec: 'Asha', execEmail: 'asha@sterlitee.com', project: 'Sterlitee Regal Park' })
  docs.set('shared_documents/access', { doc: { users: [{ name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Active' }, { name: 'Boss', email: 'boss@sterlitee.com', roleId: 'admin', status: 'Active' }] } })
})

describe('hoursState', () => {
  it('opens at 10:00 sharp and closes at the end time', () => {
    expect(hoursState(IST('2026-12-21', '09:59'), HOURS)).toMatchObject({ open: false, next: IST('2026-12-21', '10:00') })
    expect(hoursState(IST('2026-12-21', '10:00'), HOURS).open).toBe(true)
    expect(hoursState(IST('2026-12-21', '18:59'), HOURS).open).toBe(true)
    expect(hoursState(IST('2026-12-21', '19:00'), HOURS)).toMatchObject({ open: false, next: IST('2026-12-22', '10:00') })
  })
  it('skips a closed day', () => {
    expect(hoursState(IST('2026-12-26', '20:00'), HOURS).next).toBe(IST('2026-12-28', '10:00'))
    expect(hoursState(IST('2026-12-27', '12:00'), HOURS)).toMatchObject({ open: false, next: IST('2026-12-28', '10:00') })
  })
})

describe('hand-over', () => {
  it('in hours: pauses, notifies the owner once, logs the activity and replies', async () => {
    await send('hi')
    await send('please connect me to a person')
    expect(session()).toMatchObject({ pausedBy: 'customer', pausedUntil: MON_1030 + 12 * 3600_000 })
    expect(byPrefix('notifications/')).toMatchObject([{ toEmail: 'asha@sterlitee.com', kind: 'wa_handover' }])
    expect(byPrefix('lead_activities/').some(item => item.body === 'Customer asked for a person')).toBe(true)
    expect(byPrefix('wa_outbox/').at(-1)).toMatchObject({ text: DEFAULT_WA_BOT.handover.replyText })
    expect(byPrefix('crm_tasks/')).toHaveLength(0)
    expect(docs.get('crm_leads/L1')).toMatchObject({ waBotPausedUntil: MON_1030 + 12 * 3600_000 })
    expect(await send('hello again')).toBe('paused')
    expect(await send('hello again')).toBe('paused')
    expect(byPrefix('notifications/')).toHaveLength(1)
  })

  it('the handover node and maxInvalid also hand over', async () => {
    await send('hi')
    await handleBotInbound(db, 'node', { ...msg(''), type: 'interactive', replyId: 'n:advisor' }, MON_1030)
    expect(session()).toMatchObject({ pausedBy: 'customer' })
    docs.delete(`wa_bot_sessions/${KEY}`)
    await send('hi'); await send('xx'); await send('yy')
    expect(session()).toMatchObject({ pausedBy: 'invalid' })
  })

  it('off hours: sends the off-hours text and a call task at the next opening', async () => {
    const sunday = IST('2026-12-20', '12:00')
    await send('hi', sunday)
    await send('agent', sunday)
    expect(byPrefix('wa_outbox/').at(-1)).toMatchObject({ text: DEFAULT_WA_BOT.offHoursText })
    const [task] = byPrefix('crm_tasks/')
    expect(task).toMatchObject({ kind: 'call', leadId: 'L1', exec: 'Asha', status: 'Open', start: new Date(IST('2026-12-21', '10:00')).toISOString() })
  })

  it('owner_admins notifies the owner and every admin, including the owner account', async () => {
    setBot({ handover: { ...DEFAULT_WA_BOT.handover, notify: 'owner_admins' } })
    await send('hi'); await send('agent')
    expect(byPrefix('notifications/').map(item => item.toEmail).sort()).toEqual(['asha@sterlitee.com', 'boss@sterlitee.com', 'info@sterlitee.com'])
  })
})

describe('resume and staff replies', () => {
  const request = (leadId = 'L1') => ({ data: { leadId }, auth: { token: {} } }) as never
  const pause = async () => { await send('hi'); await send('agent') }

  it('admin, marketing and the lead owner can resume; others are denied', async () => {
    await pause()
    actor.current = { email: 'rep@sterlitee.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(resumeBot(db, request(), MON_1030)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(session()).toMatchObject({ pausedBy: 'customer' })
    actor.current = { email: 'dev@sterlitee.com', isAdmin: false, isHr: false, role: 'manager' }
    await expect(resumeBot(db, request(), MON_1030)).rejects.toMatchObject({ code: 'permission-denied' })
    for (const next of [{ email: 'm@sterlitee.com', role: 'marketing' }, { email: 'asha@sterlitee.com', role: 'executive' }, { email: 'a@sterlitee.com', role: 'admin' }]) {
      await pause().catch(() => undefined)
      docs.set(`wa_bot_sessions/${KEY}`, { ...session(), pausedUntil: MON_1030 + 3600_000, pausedBy: 'customer' })
      actor.current = { ...next, isAdmin: next.role === 'admin', isHr: false }
      expect(await resumeBot(db, request(), MON_1030)).toEqual({ ok: true })
      expect(session()).toMatchObject({ pausedUntil: 0, pausedBy: null })
      expect(docs.get('crm_leads/L1')).toMatchObject({ waBotPausedUntil: 0 })
    }
    expect(await send('hi', MON_1030 + 1000)).toBe('replied')
    expect(session()).toMatchObject({ nodeId: 'root' })
  })

  it('a manual send extends the pause and never shortens a longer one', async () => {
    await pause()
    const later = MON_1030 + 10 * 3600_000
    await extendPause(db, { ...(docs.get('crm_leads/L1') as Data), id: 'L1' }, later)
    expect(session()).toMatchObject({ pausedBy: 'staff', pausedUntil: later + 12 * 3600_000 })
    expect(docs.get('crm_leads/L1')).toMatchObject({ waBotPausedUntil: later + 12 * 3600_000 })
    await extendPause(db, { ...(docs.get('crm_leads/L1') as Data), id: 'L1' }, MON_1030)
    expect(Number(session().pausedUntil)).toBe(later + 12 * 3600_000)
  })

  it('a manual send with the bot off or no session changes nothing', async () => {
    await extendPause(db, { ...(docs.get('crm_leads/L1') as Data), id: 'L1' }, MON_1030)
    expect(docs.has(`wa_bot_sessions/${KEY}`)).toBe(false)
    setBot({ enabled: false })
    docs.set(`wa_bot_sessions/${KEY}`, { pausedUntil: 5 })
    await extendPause(db, { ...(docs.get('crm_leads/L1') as Data), id: 'L1' }, MON_1030)
    expect(session()).toMatchObject({ pausedUntil: 5 })
  })
})
