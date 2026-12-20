import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LEGACY_WA_BOT as DEFAULT_WA_BOT } from './waBotLegacy.testutil'
import { makeDb } from './waFakeDb.testutil'
import { computeSlots, DEFAULT_WEBSITE } from './websiteLib'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler }))

vi.mock('./leadIntake', async importOriginal => ({ ...(await importOriginal<typeof import('./leadIntake')>()), awayNames: async () => new Set<string>() }))
vi.mock('./assignStore', async () => {
  const { pickAssignee } = await import('./googleAdsLib')
  return { chooseAssignee: async (_db: unknown, assignees: unknown, next: unknown, away: Set<string>) => pickAssignee(assignees, next, away) }
})

import { handleBotInbound } from './waBot'

type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const { db } = makeDb(docs)
const NOW = Date.parse('2026-12-21T05:00:00Z') // 10:30 IST
const KEY = '9740232626'
const first = computeSlots(DEFAULT_WEBSITE.visitSlots, new Date(NOW))[0]
const DATE = first.date
const TIME = first.times[0]

let seq = 0
const msg = (text: string, extra: Data = {}) => ({ direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text, ...extra })
const pick = (id: string) => msg('', { type: 'interactive', replyId: id })
const send = (message: Data, now = NOW, wamid = `w${++seq}`) => handleBotInbound(db, wamid, message, now)
const byPrefix = (prefix: string) => [...docs.entries()].filter(([path]) => path.startsWith(prefix)).map(([, data]) => data)
const lastOutbox = () => byPrefix('wa_outbox/').at(-1) as Data
const session = () => docs.get(`wa_bot_sessions/${KEY}`) as Data
const bookVia = async (node: string) => { await send(pick(`n:${node}`)); await send(pick(`d:${DATE}`)); await send(pick(`t:${DATE}|${TIME}`)); await send(pick('c:yes')) }

const setBot = (patch: Data = {}, nodePatch: Record<string, Data> = {}) => {
  const nodes = Object.fromEntries(Object.entries(DEFAULT_WA_BOT.nodes).map(([id, node]) => [id, { ...node, ...(nodePatch[id] ?? {}) }]))
  docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true, nodes, ...patch } } })
}
const route = (node: string, mode: string, people: string[] = [], role = '') => ({ [node]: { booking: { ...DEFAULT_WA_BOT.nodes[node].booking, route: { mode, people, role } } } })

beforeEach(() => {
  seq = 0
  docs.clear()
  docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, exec: 'Asha', execEmail: 'asha@sterlitee.com', status: 'pre-fresh', project: 'Sterlitee Regal Park' })
  docs.set('shared_documents/access', { doc: { users: [
    { name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Active' }, { name: 'Ravi', email: 'ravi@sterlitee.com', roleId: 'manager', status: 'Active' },
    { name: 'Kiran', email: 'kiran@sterlitee.com', roleId: 'manager', status: 'Active' },
  ] } })
  setBot()
})

describe('booking in chat', () => {
  it('walks date, time, confirm and creates one visit for the lead owner', async () => {
    await send(pick('n:visit'))
    const dates = (lastOutbox().interactive as { rows: { id: string }[] }).rows
    expect(dates.length).toBeLessThanOrEqual(10)
    expect(dates[0].id).toBe(`d:${DATE}`)
    await send(pick(`d:${DATE}`))
    expect(session()).toMatchObject({ step: 'pick_time' })
    await send(pick(`t:${DATE}|${TIME}`))
    expect(lastOutbox()).toMatchObject({ interactive: { type: 'button', buttons: [{ id: 'c:yes' }, { id: 'c:change' }, { id: 'n:root' }] } })
    await send(pick('c:yes'))
    const visits = byPrefix('crm_visits/')
    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ leadId: 'L1', exec: 'Asha', execEmail: 'asha@sterlitee.com', status: 'Scheduled', when: new Date(`${DATE}T${TIME}:00+05:30`).toISOString() })
    expect([...docs.keys()].some(path => path.startsWith('crm_visits/V-WA-'))).toBe(true)
    expect(docs.get('crm_leads/L1')).toMatchObject({ status: 'sm-sv-scheduled' })
    expect(byPrefix('notifications/')).toMatchObject([{ toEmail: 'asha@sterlitee.com', leadId: 'L1' }])
    expect(byPrefix('lead_activities/').some(item => String(item.body).includes('Site visit booked on WhatsApp'))).toBe(true)
    const texts = byPrefix('wa_outbox/').map(item => String(item.text ?? ''))
    expect(texts.some(text => text.includes('is booked for'))).toBe(true)
    expect(session()).toMatchObject({ step: 'optin', nodeId: 'root' })
  })

  it('creates a call task with the label, times and the owner', async () => {
    await bookVia('call')
    const [task] = byPrefix('crm_tasks/')
    expect(task).toMatchObject({ title: 'Call: Call with Expert Advisor — Meera', kind: 'call', leadId: 'L1', exec: 'Asha', status: 'Open', notes: 'Booked on WhatsApp', start: new Date(`${DATE}T${TIME}:00+05:30`).toISOString() })
    expect(Date.parse(String(task.end)) - Date.parse(String(task.start))).toBe(15 * 60_000)
    expect(byPrefix('crm_visits/')).toHaveLength(0)
  })

  it('routes to people in rotation, advancing once per booking', async () => {
    setBot({}, route('rm', 'people', ['Ravi', 'Kiran']))
    await bookVia('rm')
    expect(byPrefix('crm_tasks/')[0]).toMatchObject({ exec: 'Ravi', execEmail: 'ravi@sterlitee.com' })
    expect(docs.get('integrations/waBot')).toMatchObject({ rotation: { rm: 1 } })
    await bookVia('rm')
    const execs = byPrefix('crm_tasks/').map(task => task.exec)
    expect(execs.sort()).toEqual(['Kiran', 'Ravi'])
    expect(docs.get('integrations/waBot')).toMatchObject({ rotation: { rm: 2 } })
    expect(docs.get('crm_leads/L1')).toMatchObject({ exec: 'Asha' })
  })

  it('routes by role', async () => {
    setBot({}, route('leaders', 'role', [], 'manager'))
    await bookVia('leaders')
    expect(['Ravi', 'Kiran']).toContain(byPrefix('crm_tasks/')[0].exec)
    expect(Date.parse(String(byPrefix('crm_tasks/')[0].end)) - Date.parse(String(byPrefix('crm_tasks/')[0].start))).toBe(20 * 60_000)
  })

  it('gives an owner-less lead a round-robin owner and records it on the lead', async () => {
    docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, status: 'pre-fresh' })
    docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true }, website: { assignees: ['Kiran', 'Ravi'] } } })
    await bookVia('visit')
    expect(byPrefix('crm_visits/')[0]).toMatchObject({ exec: 'Kiran', execEmail: 'kiran@sterlitee.com' })
    expect(docs.get('crm_leads/L1')).toMatchObject({ exec: 'Kiran', status: 'sm-sv-scheduled' })
    expect(docs.get('integrations/waBot')).toMatchObject({ rotation: { visit: 1 } })
  })

  it('says the slot just filled and shows the times again', async () => {
    await send(pick('n:visit'))
    await send(pick(`d:${DATE}`))
    await send(pick(`t:${DATE}|${TIME}`))
    docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true }, website: { visitSlots: { ...DEFAULT_WEBSITE.visitSlots, times: [first.times.at(-1)] } } } })
    await send(pick('c:yes'))
    expect(byPrefix('crm_visits/')).toHaveLength(0)
    expect(session()).toMatchObject({ step: 'pick_time' })
    expect(byPrefix('wa_outbox/').some(item => (item.interactive as { body?: string } | undefined)?.body?.includes('just filled'))).toBe(true)
  })

  it('a stale time id for a closed slot shows the times again', async () => {
    await send(pick('n:visit'))
    await send(pick(`d:${DATE}`))
    await send(pick('t:2020-01-01|10:00'))
    expect(lastOutbox()).toMatchObject({ interactive: { body: expect.stringContaining('just filled') } })
    expect(session()).toMatchObject({ step: 'pick_time' })
  })

  it('change returns to the dates; invalid input re-prompts then hands over', async () => {
    await send(pick('n:visit'))
    await send(pick(`d:${DATE}`))
    await send(pick(`t:${DATE}|${TIME}`))
    await send(pick('c:change'))
    expect(session()).toMatchObject({ step: 'pick_date' })
    await send(msg('banana'))
    expect(session()).toMatchObject({ step: 'pick_date', invalid: 1 })
    expect(lastOutbox()).toMatchObject({ interactive: { type: 'list' } })
    await send(msg('banana'))
    expect(session()).toMatchObject({ pausedBy: 'invalid' })
  })

  it('typed numbers pick the row, Main menu leaves, and the website row replies with the URL', async () => {
    setBot({ websiteBookingUrl: 'https://sterlitee.com/book' })
    await send(pick('n:visit'))
    await send(msg('1'))
    expect(session()).toMatchObject({ step: 'pick_time' })
    await send(msg('menu'))
    expect(session()).toMatchObject({ step: 'menu', nodeId: 'root' })
    await send(pick('n:visit'))
    await send(pick('d:web'))
    expect(lastOutbox()).toMatchObject({ text: expect.stringContaining('https://sterlitee.com/book') })
  })

  it('shows later times as a page and handles no open slots', async () => {
    await send(pick('n:visit'))
    await send(pick(`d:${DATE}`))
    const rows = (lastOutbox().interactive as { rows: { id: string }[] }).rows
    expect(rows.length).toBeLessThanOrEqual(10)
    if (rows.at(-1)?.id === 'p:1') {
      await send(pick('p:1'))
      expect(session()).toMatchObject({ step: 'pick_time', draft: { page: 1 } })
    }
    docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true, callSlots: { ...DEFAULT_WA_BOT.callSlots, enabled: false } } } })
    await send(pick('n:call'))
    expect(lastOutbox()).toMatchObject({ text: expect.stringContaining('No slots') })
  })

  it('replaying the confirm creates no second visit', async () => {
    await send(pick('n:visit')); await send(pick(`d:${DATE}`)); await send(pick(`t:${DATE}|${TIME}`))
    await send(pick('c:yes'), NOW, 'confirm-1')
    const before = docs.size
    expect(await send(pick('c:yes'), NOW, 'confirm-1')).toBe('duplicate')
    expect(docs.size).toBe(before)
    expect(byPrefix('crm_visits/')).toHaveLength(1)
  })
})
