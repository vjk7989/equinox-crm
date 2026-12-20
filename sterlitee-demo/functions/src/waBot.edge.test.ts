import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'
import { BOT_LIMITS, renderNode, sanitizeBot, type BotNode } from './waBotLib'
import { LEGACY_WA_BOT as DEFAULT_WA_BOT } from './waBotLegacy.testutil'
import { makeDb } from './waFakeDb.testutil'
import { DEFAULT_WHATSAPP } from './waSettings'
import { computeSlots, DEFAULT_WEBSITE, visitDoc } from './websiteLib'

const actor = vi.hoisted(() => ({ current: { email: 'admin@sterlitee.com', isAdmin: true, isHr: true, role: 'admin' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler, onDocumentUpdated: (_options: unknown, handler: unknown) => handler, onDocumentWritten: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))
vi.mock('./leadIntake', async importOriginal => ({ ...(await importOriginal<typeof import('./leadIntake')>()), awayNames: async () => new Set<string>() }))
vi.mock('./assignStore', async () => {
  const { pickAssignee } = await import('./googleAdsLib')
  return { chooseAssignee: async (_db: unknown, assignees: unknown, next: unknown, away: Set<string>) => pickAssignee(assignees, next, away) }
})

import { handleBotInbound } from './waBot'
import { extendPause, hoursState, resumeBot } from './waBotHandover'
import { ingestInbound } from './waInbound'
import { sendManual } from './waManual'
import { processOutbox, type WaEnv } from './waSend'

type Data = Record<string, unknown>
type Row = { id: string; title: string; description?: string }
const docs = new Map<string, Data>()
const { db } = makeDb(docs)
const IST = (date: string, time: string) => Date.parse(`${date}T${time}:00+05:30`)
const NOW = IST('2026-12-21', '10:30') // Monday
const HOUR = 3600_000
const KEY = '9740232626'

let seq = 0
const msg = (text: string, extra: Data = {}) => ({ direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text, ...extra })
const pick = (id: string, title = '') => msg(title, { type: 'interactive', replyId: id, replyTitle: title })
const send = (message: Data, now = NOW, wamid = `w${++seq}`) => handleBotInbound(db, wamid, message, now)
const byPrefix = (prefix: string) => [...docs.entries()].filter(([path]) => path.startsWith(prefix)).map(([, data]) => data)
const outbox = () => byPrefix('wa_outbox/')
const lastOutbox = () => outbox().at(-1) as Data
const texts = () => outbox().map(item => String(item.text ?? ''))
const rowsOf = (item: Data): Row[] => {
  const ui = item.interactive as { rows?: Row[]; buttons?: Row[] } | undefined
  return ui?.rows ?? ui?.buttons ?? []
}
const session = () => docs.get(`wa_bot_sessions/${KEY}`) as Data
const lead = () => docs.get('crm_leads/L1') as Data

let settingsDoc: Data = {}
const setBot = (patch: Data = {}, nodePatch: Record<string, Data | null> = {}, extra: Data = {}) => {
  const nodes = Object.fromEntries(Object.entries(DEFAULT_WA_BOT.nodes).filter(([id]) => nodePatch[id] !== null).map(([id, node]) => [id, { ...node, ...(nodePatch[id] ?? {}) }]))
  settingsDoc = { waBot: { ...DEFAULT_WA_BOT, enabled: true, nodes, ...patch }, ...extra }
  docs.set('shared_documents/crm_settings', { doc: settingsDoc })
}
const route = (node: string, mode: string, people: string[] = [], role = '') => ({ [node]: { booking: { ...DEFAULT_WA_BOT.nodes[node].booking, route: { mode, people, role } } } })
const firstSlot = (now = NOW, slots = DEFAULT_WEBSITE.visitSlots) => computeSlots(slots, new Date(now))[0]
const bookVia = async (node: string, now = NOW) => {
  const { date, times } = firstSlot(now)
  await send(pick(`n:${node}`), now)
  await send(pick(`d:${date}`), now)
  await send(pick(`t:${date}|${times[0]}`), now)
  return send(pick('c:yes'), now)
}

beforeEach(() => {
  seq = 0
  docs.clear()
  actor.current = { email: 'admin@sterlitee.com', isAdmin: true, isHr: true, role: 'admin' }
  docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, exec: 'Asha', execEmail: 'asha@sterlitee.com', status: 'pre-fresh', project: 'Sterlitee Regal Park' })
  docs.set('shared_documents/access', { doc: { users: [
    { name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Active' },
    { name: 'Ravi', email: 'ravi@sterlitee.com', roleId: 'manager', status: 'Active' },
    { name: 'Kiran', email: 'kiran@sterlitee.com', roleId: 'manager', status: 'Active' },
    { name: 'Boss', email: 'boss@sterlitee.com', roleId: 'admin', status: 'Active' },
  ] } })
  setBot()
})

describe('input parsing: forged and odd reply ids', () => {
  it('n:../root and unknown prefixes restart from root without crashing', async () => {
    await send(msg('hi'))
    await send(pick('n:info'))
    for (const id of ['n:../root', 'x:foo', 'zz', 'n:', 'n:ROOT']) {
      expect(await send(pick(id))).toBe('replied')
      expect(session()).toMatchObject({ nodeId: 'root', step: 'menu' })
    }
  })

  // BUG waBot.ts:54 - nodes is a plain object, so prototype keys resolve to Object.prototype / Function and renderNode throws on `.text`.
  it.each(['n:__proto__', 'n:constructor', 'n:toString', 'n:hasOwnProperty'])('forged %s restarts from root instead of throwing', async id => {
    await send(msg('hi'))
    expect(await send(pick(id))).toBe('replied')
    expect(session()).toMatchObject({ nodeId: 'root' })
  })

  it('c:maybe / c:yes outside a question are harmless and restart from root', async () => {
    await send(msg('hi'))
    await send(pick('n:info'))
    await send(pick('c:maybe'))
    expect(session()).toMatchObject({ nodeId: 'root', step: 'menu' })
    await send(pick('c:yes'))
    expect(lead().waOptIn).toBeUndefined()
    expect(session()).toMatchObject({ nodeId: 'root' })
  })

  it('d:/t:/p: ids outside a booking restart from root and book nothing', async () => {
    const { date, times } = firstSlot()
    await send(msg('hi'))
    for (const id of [`d:${date}`, `t:${date}|${times[0]}`, 'p:1']) await send(pick(id))
    expect(byPrefix('crm_visits/')).toHaveLength(0)
    expect(session()).toMatchObject({ nodeId: 'root', step: 'menu' })
  })

  it('typed numbers: 0, 11, 1.5 are invalid; " 2 " picks the second row; 10 picks the tenth of ten', async () => {
    await send(msg('hi'))
    for (const typed of ['0', '11', '1.5']) {
      await send(msg(typed))
      expect(session()).toMatchObject({ nodeId: 'root' })
    }
    // two invalid inputs already handed over (maxInvalid 2); start clean
    docs.delete(`wa_bot_sessions/${KEY}`)
    await send(msg('hi'))
    await send(msg(' 2 '))
    expect(session()).toMatchObject({ step: 'pick_date' })
    const kids = Array.from({ length: 10 }, (_, i) => `k${i}`)
    setBot({}, { root: { children: kids } }, {})
    const nodes = { ...(settingsDoc.waBot as { nodes: Data }).nodes, ...Object.fromEntries(kids.map(id => [id, { kind: 'message', title: `Kid ${id}`, text: `text ${id}` }])) }
    setBot({ nodes })
    docs.delete(`wa_bot_sessions/${KEY}`)
    await send(msg('hi'))
    await send(msg('10'))
    expect(lastOutbox()).toMatchObject({ text: 'text k9' })
  })

  it('emoji-only and 100k-character text get the fallback, not a crash', async () => {
    setBot({ maxInvalid: 5 })
    await send(msg('hi'))
    expect(await send(msg('🙏🙏🙏'))).toBe('replied')
    expect(await send(msg('x'.repeat(100_000)))).toBe('replied')
    expect(session()).toMatchObject({ invalid: 2, nodeId: 'root' })
    expect(texts().filter(text => text === DEFAULT_WA_BOT.fallbackText)).toHaveLength(2)
    for (const activity of byPrefix('lead_activities/')) expect(String(activity.body).length).toBeLessThan(200)
  })

  it('title match ignores case and outer spaces; inner extra spaces do not match', async () => {
    setBot({ maxInvalid: 5 })
    await send(msg('hi'))
    await send(msg('   mORE inFO  '))
    expect(session()).toMatchObject({ nodeId: 'info' })
    await send(msg('masterplan'))
    await send(msg('MENU'))
    await send(msg('more   info'))
    expect(session()).toMatchObject({ nodeId: 'root', invalid: 1 })
  })

  it('a restart keyword inside a sentence does not restart; alone and in lower case it does', async () => {
    setBot({ maxInvalid: 5 })
    await send(msg('hi'))
    await send(pick('n:info'))
    await send(msg('hi there, what is the price'))
    expect(session()).toMatchObject({ nodeId: 'info', invalid: 1 })
    await send(msg('menu'))
    expect(session()).toMatchObject({ nodeId: 'root', invalid: 0 })
  })

  it('STOP and stop are never handled by the bot', async () => {
    await send(msg('hi'))
    const before = outbox().length
    expect(await send(msg('STOP'))).toBe('skip')
    expect(await send(msg('  stop '))).toBe('skip')
    expect(outbox()).toHaveLength(before)
  })

  // BUG waBot.ts:138 (and waInbound.ts:107): keywords match the whole text exactly, so "Stop." gets the bot fallback instead of being left to the opt-out flow.
  it('"Stop." is never handled by the bot', async () => {
    await send(msg('hi'))
    expect(await send(msg('Stop.'))).toBe('skip')
  })
})

describe('session', () => {
  it('TTL: exactly sessionTtlHours old keeps the menu; one ms more restarts', async () => {
    await send(msg('hi'))
    await send(pick('n:info'))
    const updatedAt = Number(session().updatedAt)
    await send(msg('1'), updatedAt + 24 * HOUR)
    expect(lastOutbox()).toMatchObject({ category: 'service' })
    expect(texts().some(text => text.includes('heyzine'))).toBe(true)
    docs.set(`wa_bot_sessions/${KEY}`, { ...session(), nodeId: 'info', step: 'menu' })
    const at = Number(session().updatedAt)
    await send(msg('1'), at + 24 * HOUR + 1)
    expect(session()).toMatchObject({ nodeId: 'root' })
  })

  it('a stale button for a node the admin deleted restarts from root', async () => {
    await send(msg('hi'))
    setBot({}, { root: { children: ['info', 'call', 'visit'] }, hierarchy: null, rm: null, leaders: null })
    expect(await send(pick('n:hierarchy'))).toBe('replied')
    expect(session()).toMatchObject({ nodeId: 'root' })
    expect(rowsOf(lastOutbox()).map(row => row.id)).toEqual(['n:info', 'n:call', 'n:visit'])
  })

  it('processed keeps the last 20 wamids; a recent replay is a duplicate', async () => {
    setBot({ maxInvalid: 5 })
    for (let i = 1; i <= 21; i++) await send(msg('menu'), NOW + i, `m${i}`)
    const processed = session().processed as string[]
    expect(processed).toHaveLength(20)
    expect(processed[0]).toBe('m2')
    const count = outbox().length
    expect(await send(msg('menu'), NOW + 100, 'm21')).toBe('duplicate')
    expect(outbox()).toHaveLength(count)
  })

  it('replaying a wamid that fell out of processed creates no new outbox or activity docs', async () => {
    for (let i = 1; i <= 21; i++) await send(msg('menu'), NOW + i, `m${i}`)
    const counts = [outbox().length, byPrefix('lead_activities/').length]
    await send(msg('menu'), NOW + 100, 'm1').catch(() => 'error')
    expect([outbox().length, byPrefix('lead_activities/').length]).toEqual(counts)
  })

  it('replaying the same wamid after a session reset creates no new outbox or activity docs', async () => {
    await send(msg('hi'), NOW, 'same')
    const counts = [outbox().length, byPrefix('lead_activities/').length]
    docs.delete(`wa_bot_sessions/${KEY}`)
    await send(msg('hi'), NOW + 1, 'same').catch(() => 'error')
    expect([outbox().length, byPrefix('lead_activities/').length]).toEqual(counts)
  })

  // BUG waBot.ts:163/165 - spec 1.4 says ALREADY_EXISTS means "the step already ran", but the create error escapes the transaction and the trigger fails.
  it('replaying a wamid after a session reset resolves as duplicate instead of throwing', async () => {
    await send(msg('hi'), NOW, 'same')
    docs.delete(`wa_bot_sessions/${KEY}`)
    expect(await send(msg('hi'), NOW + 1, 'same')).toBe('duplicate')
  })

  it('two inbound messages at once are both handled, in arrival order', async () => {
    await send(msg('hi'), NOW, 'a0')
    const results = await Promise.all([send(pick('n:info'), NOW + 1, 'a1'), send(msg('1'), NOW + 2, 'a2')])
    expect(results).toEqual(['replied', 'replied'])
    expect(session().processed).toEqual(['a0', 'a1', 'a2'])
    // a2 saw the info menu written by a1, so "1" opened the brochure
    expect(texts().some(text => text.includes('heyzine'))).toBe(true)
  })

  it('the invalid counter resets after a valid choice', async () => {
    await send(msg('hi'))
    await send(msg('garbage'))
    expect(session()).toMatchObject({ invalid: 1 })
    await send(msg('1'))
    expect(session()).toMatchObject({ invalid: 0, nodeId: 'info' })
    await send(msg('garbage again'))
    expect(session()).toMatchObject({ invalid: 1 })
    expect(session().pausedBy ?? null).toBeNull()
  })
})

describe('booking edges', () => {
  it('the date list never shows a closed day', async () => {
    setBot({}, {}, { website: { ...DEFAULT_WEBSITE, visitSlots: { ...DEFAULT_WEBSITE.visitSlots, days: [1, 2, 3, 4, 5, 6] } } })
    await send(pick('n:visit'))
    const dates = rowsOf(lastOutbox()).map(row => row.id.slice(2))
    expect(dates.length).toBeGreaterThan(0)
    for (const date of dates) expect(new Date(`${date}T00:00:00Z`).getUTCDay()).not.toBe(0)
  })

  it('uses the IST date, not the UTC date, just after IST midnight', async () => {
    const justAfter = Date.parse('2026-12-21T19:00:00Z') // 00:30 IST Tuesday 22nd, still the 21st in UTC
    await send(pick('n:visit'), justAfter)
    const dates = rowsOf(lastOutbox()).map(row => row.id)
    expect(dates).not.toContain('d:2026-12-21')
    expect(dates[0]).toBe('d:2026-12-22')
  })

  it('a 23:59 slot picked before midnight and confirmed after it says the slot filled and books nothing', async () => {
    const slots = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], times: ['23:59'], daysAhead: 3, minLeadHours: 0 }
    setBot({}, {}, { website: { ...DEFAULT_WEBSITE, visitSlots: slots } })
    const before = IST('2026-12-21', '23:58')
    await send(pick('n:visit'), before)
    await send(pick('d:2026-12-21'), before)
    await send(pick('t:2026-12-21|23:59'), before)
    expect(session()).toMatchObject({ step: 'confirm' })
    await send(pick('c:yes'), IST('2026-12-22', '00:00') + 30_000)
    expect(byPrefix('crm_visits/')).toHaveLength(0)
    expect(JSON.stringify(lastOutbox())).toContain('That slot just filled')
  })

  it('forged dates: past, beyond the window and malformed are rejected at the date step', async () => {
    setBot({ maxInvalid: 5 })
    await send(pick('n:visit'))
    for (const id of ['d:2026-12-01', 'd:2027-02-28', 'd:2026-13-40', 'd:']) {
      await send(pick(id))
      expect(session()).toMatchObject({ step: 'pick_date' })
    }
    expect(byPrefix('crm_visits/')).toHaveLength(0)
  })

  it('a forged time t:2026-13-40|25:99 books nothing and re-asks for a time', async () => {
    setBot({ maxInvalid: 5 })
    const { date } = firstSlot()
    await send(pick('n:visit'))
    await send(pick(`d:${date}`))
    await send(pick('t:2026-13-40|25:99'))
    await send(pick(`t:${date}|10:15`))
    expect(session()).toMatchObject({ step: 'pick_time' })
    expect(byPrefix('crm_visits/')).toHaveLength(0)
  })

  it('p:999 and c:maybe never book', async () => {
    setBot({ maxInvalid: 5 })
    const { date, times } = firstSlot()
    await send(pick('n:visit'))
    await send(pick(`d:${date}`))
    expect(await send(pick('p:999'))).toBe('replied')
    await send(pick(`d:${date}`))
    await send(pick(`t:${date}|${times[0]}`))
    await send(pick('c:maybe'))
    expect(session()).toMatchObject({ step: 'confirm' })
    expect(byPrefix('crm_visits/')).toHaveLength(0)
  })

  // BUG waBotBook.ts:144 - `Number('-1') || 0` keeps -1, so the list shows only a "Later times" row and the draft stores page -1.
  it('p:-1 is clamped to the first page of times', async () => {
    const { date } = firstSlot()
    await send(pick('n:visit'))
    await send(pick(`d:${date}`))
    await send(pick('p:-1'))
    expect(rowsOf(lastOutbox())[0].id.startsWith('t:')).toBe(true)
    expect((session().draft as Data).page).toBe(0)
  })

  it('a slot that closes between the time list and the press says it filled and shows times again', async () => {
    const { date, times } = firstSlot()
    await send(pick('n:visit'))
    await send(pick(`d:${date}`))
    setBot({}, {}, { website: { ...DEFAULT_WEBSITE, visitSlots: { ...DEFAULT_WEBSITE.visitSlots, times: DEFAULT_WEBSITE.visitSlots.times.filter(time => time !== times[0]) } } })
    await send(pick(`t:${date}|${times[0]}`))
    expect(lastOutbox()).toMatchObject({ interactive: { type: 'list', body: 'That slot just filled. Please pick another time.' } })
    expect(session()).toMatchObject({ step: 'pick_time' })
  })

  it('Confirm pressed twice gives one visit and one task-free booking', async () => {
    await bookVia('visit')
    await send(pick('c:yes'))
    expect(byPrefix('crm_visits/')).toHaveLength(1)
    expect(byPrefix('notifications/')).toHaveLength(1)
  })

  it('Confirm pressed twice on a call gives one task', async () => {
    await bookVia('call')
    await send(pick('c:yes'))
    await send(pick('c:yes'))
    expect(byPrefix('crm_tasks/')).toHaveLength(1)
  })

  // BUG waBot.ts:93-95 + waBotBook.ts:65/119 - the booking Confirm button and the opt-in Yes button share the id c:yes; after booking the session is in 'optin', so a second tap on Confirm silently opts the lead in to marketing.
  it('a second tap on Confirm does not opt the lead in to marketing', async () => {
    await bookVia('visit')
    await send(pick('c:yes'))
    expect(lead().waOptIn).not.toBe(true)
  })

  it('a lead with no name or phone can still book a call', async () => {
    docs.set('crm_leads/L1', { phoneKey: KEY, exec: 'Asha', execEmail: 'asha@sterlitee.com' })
    expect(await bookVia('call')).toBe('replied')
    const [task] = byPrefix('crm_tasks/')
    expect(task).toMatchObject({ leadId: 'L1', exec: 'Asha' })
    expect(String(task.title)).not.toContain('undefined')
  })

  it('people route with an empty list does not crash', async () => {
    setBot({}, route('rm', 'people', []))
    expect(await bookVia('rm')).toBe('replied')
    expect(byPrefix('crm_tasks/')).toHaveLength(1)
  })

  // BUG waBotBook.ts:79-81 - an empty people list picks exec '' so the call task has no owner and nobody is notified; spec 1.6 expects a sensible owner.
  it('people route with an empty list falls back to the lead owner or round-robin', async () => {
    setBot({}, route('rm', 'people', []))
    await bookVia('rm')
    const [task] = byPrefix('crm_tasks/')
    expect(task.exec).toBeTruthy()
    expect(byPrefix('notifications/')).toHaveLength(1)
  })

  // BUG waBotBook.ts:79-81,109 - a name not in the access doc becomes the owner of an unowned lead with no email, hiding it from every exec.
  it('people route with names not in the access doc never makes a ghost the lead owner', async () => {
    docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, status: 'pre-fresh' })
    setBot({}, route('rm', 'people', ['Ghost']))
    expect(await bookVia('rm')).toBe('replied')
    expect(lead().exec).not.toBe('Ghost')
  })

  it('rotation pointer wraps around the people list', async () => {
    setBot({}, route('rm', 'people', ['Ravi', 'Kiran']))
    const owners: string[] = []
    for (let i = 0; i < 3; i++) {
      docs.delete(`wa_bot_sessions/${KEY}`)
      await bookVia('rm', NOW + i)
    }
    for (const task of byPrefix('crm_tasks/')) owners.push(String(task.exec))
    expect(owners).toEqual(['Ravi', 'Kiran', 'Ravi'])
    expect(docs.get('integrations/waBot')).toMatchObject({ rotation: { rm: 3 } })
  })

  it('owner mode with an unowned lead uses round-robin and makes the pick the owner', async () => {
    docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, status: 'pre-fresh' })
    setBot({}, {}, { website: { ...DEFAULT_WEBSITE, assignees: ['Kiran'] } })
    await bookVia('visit')
    expect(byPrefix('crm_visits/')[0]).toMatchObject({ exec: 'Kiran', execEmail: 'kiran@sterlitee.com' })
    expect(lead()).toMatchObject({ exec: 'Kiran', execEmail: 'kiran@sterlitee.com' })
  })

  // SPEC GAP waBotBook.ts:74 - owner mode returns lead.exec even when that person is deactivated in access.
  it('owner mode skips a deactivated owner', async () => {
    docs.set('shared_documents/access', { doc: { users: [{ name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Inactive' }, { name: 'Kiran', email: 'kiran@sterlitee.com', roleId: 'manager', status: 'Active' }] } })
    setBot({}, {}, { website: { ...DEFAULT_WEBSITE, assignees: ['Kiran'] } })
    await bookVia('visit')
    expect(byPrefix('crm_visits/')[0].exec).not.toBe('Asha')
  })

  it('the bot visit doc has exactly the fields the website creates', async () => {
    await bookVia('visit')
    const [visit] = byPrefix('crm_visits/')
    const website = visitDoc({ id: 'V-WS-x', leadId: 'L1', lead: 'Meera', project: 'Sterlitee Regal Park', when: new Date(String(visit.when)), exec: 'Asha', execEmail: 'asha@sterlitee.com' })
    expect(Object.keys(visit).sort()).toEqual(Object.keys(website).sort())
    expect({ ...visit, id: 'V-WS-x' }).toEqual(website)
  })

  it('status moves only from pre-*, never downgrading a later status, and calls never touch it', async () => {
    docs.set('crm_leads/L1', { ...lead(), status: 'sm-sv-done' })
    await bookVia('visit')
    expect(lead().status).toBe('sm-sv-done')
    docs.delete(`wa_bot_sessions/${KEY}`)
    docs.set('crm_leads/L1', { ...lead(), status: 'pre-hot' })
    await bookVia('call', NOW + 1)
    expect(lead().status).toBe('pre-hot')
  })
})

describe('opt-in', () => {
  it('is asked once ever, even after TTL expiry', async () => {
    await send(msg('hi'))
    await send(pick('n:brochure'))
    const asked = () => outbox().filter(item => rowsOf(item as Data).some(row => row.id === 'o:yes')).length
    expect(asked()).toBe(1)
    await send(pick('n:walkthrough'))
    await send(pick('n:brochure'), NOW + 48 * HOUR)
    expect(asked()).toBe(1)
  })

  it('is never asked when the lead already opted in or out', async () => {
    for (const waOptIn of [true, false]) {
      docs.delete(`wa_bot_sessions/${KEY}`)
      docs.set('crm_leads/L1', { ...lead(), waOptIn })
      const before = outbox().length
      await send(pick('n:brochure'))
      expect(outbox().slice(before).some(item => rowsOf(item as Data).some(row => row.id === 'o:yes'))).toBe(false)
      expect(session().step).toBe('menu')
    }
  })

  it('YES or o:yes after STOP never re-opts in', async () => {
    await send(pick('n:brochure'))
    expect(session()).toMatchObject({ step: 'optin' })
    docs.set('crm_leads/L1', { ...lead(), waOptOut: true })
    docs.set(`wa_optouts/${KEY}`, { phoneKey: KEY })
    expect(await send(msg('YES'))).toBe('skip')
    expect(await send(pick('o:yes'))).toBe('skip')
    expect(lead().waOptIn).toBeUndefined()
  })

  // BUG waBot.ts:93 - the opt-in step is answered before the leadId/expiry check, so a lead who was never asked (session left by another lead on the same number) is opted in by "yes".
  it('a session left by another lead on the same number cannot opt this lead in', async () => {
    docs.set(`wa_bot_sessions/${KEY}`, { leadId: 'L2', nodeId: 'info', step: 'optin', draft: null, invalid: 0, pausedUntil: 0, pausedBy: null, optInAsked: true, lastWamid: '', processed: [], updatedAt: NOW - 1000 })
    await send(msg('yes'))
    expect(lead().waOptIn).toBeUndefined()
  })
})

describe('security', () => {
  it('a session left by another lead never books or replies for that lead', async () => {
    docs.set('crm_leads/L2', { name: 'Other Person', phone: '+919740232626', phoneKey: KEY, exec: 'Ravi' })
    const { date, times } = firstSlot()
    docs.set(`wa_bot_sessions/${KEY}`, { leadId: 'L2', nodeId: 'root', step: 'confirm', draft: { nodeId: 'visit', kind: 'book_visit', date, time: times[0] }, invalid: 0, pausedUntil: 0, pausedBy: null, optInAsked: false, lastWamid: '', processed: [], updatedAt: NOW - 1000 })
    await send(pick('c:yes'))
    expect(byPrefix('crm_visits/')).toHaveLength(0)
    for (const item of outbox()) {
      expect(item.leadId).toBe('L1')
      expect(JSON.stringify(item)).not.toContain('Other Person')
    }
    expect(session()).toMatchObject({ leadId: 'L1', nodeId: 'root', step: 'menu' })
  })

  it('a lead the bot meets first gets the WhatsApp source and a round-robin owner, and the bot answers it', async () => {
    docs.delete('crm_leads/L1')
    docs.delete(`wa_bot_sessions/${KEY}`)
    setBot({}, {}, { whatsapp: { ...DEFAULT_WHATSAPP, enabled: true }, googleAds: { assignees: ['Kiran', 'Ravi'] } })
    const queryDb = {
      ...db,
      collection: (name: string) => ({
        ...db.collection(name),
        where: (field: string, _op: string, value: unknown) => ({ get: async () => ({ docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value).map(([path, data]) => ({ id: path.split('/').pop(), data: () => structuredClone(data), exists: true })) }) }),
      }),
    } as unknown as Firestore
    const message = { id: 'wamid.NEW', from: '919888877777', timestamp: String(Math.floor(NOW / 1000)), type: 'text', text: { body: 'hi' } }
    expect(await ingestInbound(queryDb, message, 'New Person')).toBe('created')
    const [created] = byPrefix('crm_leads/L-WA-')
    expect(created).toMatchObject({ source: 'WhatsApp', exec: 'Kiran', execEmail: 'kiran@sterlitee.com', phoneKey: '9888877777' })
    expect(await handleBotInbound(db, 'wamid.NEW', docs.get('wa_messages/wamid.NEW') as Data, NOW)).toBe('replied')
    expect(lastOutbox()).toMatchObject({ leadId: created.id, category: 'service' })
  })

  it('writes no phone number or name to the logs during a full chat', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    await send(msg('hi'))
    await bookVia('visit')
    await send(msg('agent'))
    await send(pick('n:__proto__')).catch(() => undefined)
    const logged = spies.flatMap(spy => spy.mock.calls.map(call => call.map(part => (part instanceof Error ? part.message : JSON.stringify(part))).join(' '))).join('\n')
    expect(logged).not.toContain('9740232626')
    expect(logged).not.toContain('Meera')
    spies.forEach(spy => spy.mockRestore())
  })
})

describe('hand-over and business hours', () => {
  const hours = DEFAULT_WA_BOT.businessHours
  const request = (leadId = 'L1') => ({ data: { leadId }, auth: { token: {} } }) as never

  it('day boundaries are IST: Monday 02:00 IST is Sunday in UTC but waits for Monday 10:00', () => {
    expect(hoursState(IST('2026-12-21', '02:00'), hours)).toEqual({ open: false, next: IST('2026-12-21', '10:00') })
    expect(hoursState(IST('2026-12-20', '23:59'), hours)).toEqual({ open: false, next: IST('2026-12-21', '10:00') })
    expect(hoursState(IST('2026-12-26', '18:59'), hours).open).toBe(true) // Saturday
    expect(hoursState(IST('2026-12-26', '19:00'), hours)).toEqual({ open: false, next: IST('2026-12-28', '10:00') })
  })

  it('start == end and an empty days list are always closed with a finite next time', () => {
    const now = IST('2026-12-21', '12:00')
    const same = hoursState(now, { days: [1], start: '10:00', end: '10:00' })
    expect(same.open).toBe(false)
    expect(Number.isFinite(same.next)).toBe(true)
    expect(hoursState(now, { days: [], start: '10:00', end: '19:00' })).toEqual({ open: false, next: now + 86_400_000 })
    expect(sanitizeBot({ businessHours: { days: [] } }).businessHours.days).toEqual([])
  })

  // BUG waBotHandover.ts:27 - start > end (an overnight window the sanitiser accepts) is never open, so every hand-over gets the off-hours text.
  it('a start > end window is treated as overnight', () => {
    expect(hoursState(IST('2026-12-21', '23:00'), { days: [1], start: '22:00', end: '02:00' }).open).toBe(true)
  })

  it('an empty days list still hands over with the off-hours text and a task', async () => {
    setBot({ businessHours: { days: [], start: '10:00', end: '19:00' } })
    await send(msg('hi'))
    await send(msg('agent'))
    expect(lastOutbox()).toMatchObject({ text: DEFAULT_WA_BOT.offHoursText })
    expect(byPrefix('crm_tasks/')).toHaveLength(1)
  })

  it('pause extension never shortens a longer pause', async () => {
    docs.set(`wa_bot_sessions/${KEY}`, { leadId: 'L1', pausedUntil: NOW + 72 * HOUR, pausedBy: 'customer' })
    await extendPause(db, lead(), NOW)
    expect(session()).toMatchObject({ pausedUntil: NOW + 72 * HOUR })
  })

  it('resume by an exec who does not own the lead is denied, on a missing lead too', async () => {
    actor.current = { email: 'rep@sterlitee.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(resumeBot(db, request(), NOW)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(resumeBot(db, request('NOPE'), NOW)).rejects.toMatchObject({ code: 'permission-denied' })
    actor.current = { email: 'admin@sterlitee.com', isAdmin: true, isHr: true, role: 'admin' }
    await expect(resumeBot(db, request('NOPE'), NOW)).rejects.toMatchObject({ code: 'not-found' })
    await expect(resumeBot(db, request('a/b'), NOW)).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('resume on a missing session is ok and writes nothing', async () => {
    expect(await resumeBot(db, request(), NOW)).toEqual({ ok: true })
    expect(docs.has(`wa_bot_sessions/${KEY}`)).toBe(false)
    expect(byPrefix('lead_activities/')).toHaveLength(0)
  })

  it('one notification per pause, deduplicated when the owner is also an admin', async () => {
    docs.set('crm_leads/L1', { ...lead(), exec: 'Boss', execEmail: 'BOSS@sterlitee.com' })
    setBot({ handover: { ...DEFAULT_WA_BOT.handover, notify: 'owner_admins' } })
    await send(msg('hi'))
    await send(msg('please call me'))
    await send(msg('agent'))
    await send(msg('human please'))
    const emails = byPrefix('notifications/').map(item => item.toEmail)
    expect(emails.filter(email => email === 'boss@sterlitee.com')).toHaveLength(1)
    expect(new Set(emails).size).toBe(emails.length)
  })

  it('an extendPause failure never blocks a manual send', async () => {
    setBot({}, {}, { whatsapp: { ...DEFAULT_WHATSAPP, enabled: true } })
    docs.set('crm_leads/L1', { ...lead(), waLastInboundAt: new Date(NOW - HOUR).toISOString() })
    docs.set(`wa_bot_sessions/${KEY}`, { leadId: 'L1', pausedUntil: 0, pausedBy: null })
    const failing = { ...db, doc: (path: string) => (path.startsWith('wa_bot_sessions/') ? { ...db.doc(path), update: async () => { throw new Error('boom') } } : db.doc(path)) } as unknown as Firestore
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { outboxId } = await sendManual(failing, { data: { leadId: 'L1', text: 'Hello from Asha' }, auth: { token: {} } } as never, NOW)
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ text: 'Hello from Asha', human: true })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('renderNode limits', () => {
  const long = (n: number) => 'x'.repeat(n)
  it('never renders more than 10 rows, 3 buttons, or over-long titles and bodies', () => {
    const kids: BotNode[] = Array.from({ length: 12 }, (_, i) => ({ id: `k${i}`, kind: 'message', title: long(40), description: long(100), text: 't' }))
    const nodes = Object.fromEntries(kids.map(kid => [kid.id, kid]))
    const menu: BotNode = { id: 'm', kind: 'menu', title: 'M', text: long(2000), header: long(80), children: kids.map(kid => kid.id) }
    const [list] = renderNode(menu, nodes)
    const ui = (list as { interactive: { body: string; header?: string; rows: Row[] } }).interactive
    expect(ui.rows).toHaveLength(BOT_LIMITS.children)
    expect(ui.body.length).toBeLessThanOrEqual(BOT_LIMITS.interactiveText)
    expect(ui.header?.length).toBeLessThanOrEqual(BOT_LIMITS.header)
    for (const row of ui.rows) {
      expect(row.title.length).toBeLessThanOrEqual(BOT_LIMITS.rowTitle)
      expect((row.description ?? '').length).toBeLessThanOrEqual(BOT_LIMITS.description)
    }
    const [buttons] = renderNode({ ...menu, children: ['k0', 'k1', 'k2'] }, nodes)
    const bui = (buttons as { interactive: { buttons: Row[] } }).interactive
    expect(bui.buttons).toHaveLength(3)
    for (const button of bui.buttons) expect(button.title.length).toBeLessThanOrEqual(BOT_LIMITS.buttonTitle)
  })

  it('a menu whose children all vanished falls back to plain text, and to nothing with no text', () => {
    expect(renderNode({ id: 'm', kind: 'menu', title: 'M', text: 'Hello', children: ['gone'] }, {})).toEqual([{ kind: 'text', body: 'Hello' }])
    expect(renderNode({ id: 'm', kind: 'menu', title: 'M', text: '', children: ['gone'] }, {})).toEqual([])
  })

  it('sanitizeBot drops non-https media and links', () => {
    const bot = sanitizeBot({ rootId: 'root', nodes: { root: { kind: 'media', title: 'R', text: 't', media: [{ type: 'image', url: 'http://x.test/a.png' }, { type: 'image', url: 'javascript:alert(1)' }], link: { url: 'http://x.test' } } } })
    expect(bot.nodes.root.media).toBeUndefined()
    expect(bot.nodes.root.link).toBeUndefined()
  })
})

describe('ordering of a multi-message reply', () => {
  // BUG waBot.ts:118-119,163 + waSend.ts:258 - every item of one reply is queued with sendAfter 0 and no sequence, and flushDue orders only by sendAfter,
  // so the menu can go out before the link it follows (or overtake it while the first item is in retry backoff).
  it('later items of one reply carry an ordering that keeps them behind earlier ones', async () => {
    await send(msg('hi'))
    await send(pick('n:info'))
    const before = outbox().length
    await send(pick('n:brochure'))
    const reply = outbox().slice(before)
    expect(reply.length).toBeGreaterThanOrEqual(2)
    const order = reply.map(item => Number(item.seq ?? item.sendAfter))
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1])
  })
})

describe('waSend interactive and media', () => {
  const fake = createGraphFake()
  const SEND_NOW = Date.parse('2026-12-19T17:00:00Z') // 22:30 IST, inside default quiet hours
  let env: WaEnv
  beforeAll(async () => { env = { token: 'tok', phoneNumberId: '555', base: await fake.start(), now: SEND_NOW } })
  afterAll(() => fake.stop())
  afterEach(() => fake.reset())
  const sends = () => fake.requests.filter(r => r.path === '/555/messages')
  const queue = (id: string, patch: Data) => docs.set(`wa_outbox/${id}`, { leadId: 'L1', category: 'service', status: 'queued', sendAfter: 0, ...patch })
  const prime = (leadPatch: Data = {}) => {
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { ...DEFAULT_WHATSAPP, enabled: true } } })
    docs.set('crm_leads/L1', { phone: '+919740232626', waLastInboundAt: SEND_NOW - HOUR, ...leadPatch })
  }
  const list = (rows: number) => ({ type: 'list', body: 'Pick', button: 'Choose', rows: Array.from({ length: rows }, (_, i) => ({ id: `n:${i}`, title: `R${i}` })) })

  it('service interactive and media bypass quiet hours inside the window', async () => {
    prime()
    queue('i', { interactive: list(2) })
    queue('m', { media: { type: 'document', link: 'https://x.test/a.pdf', filename: 'a.pdf' } })
    expect(await processOutbox(db, 'i', env)).toBe('sent')
    expect(await processOutbox(db, 'm', env)).toBe('sent')
  })

  it('service interactive still respects opt-out and the 24 h window', async () => {
    prime({ waOptOut: true })
    queue('o', { interactive: list(2) })
    expect(await processOutbox(db, 'o', env)).toBe('held')
    prime({ waLastInboundAt: SEND_NOW - 24 * HOUR - 1 })
    queue('w', { media: { type: 'image', link: 'https://x.test/a.png' } })
    expect(await processOutbox(db, 'w', env)).toBe('failed')
    expect(docs.get('wa_outbox/w')).toMatchObject({ reason: 'session_closed' })
    expect(sends()).toHaveLength(0)
  })

  it('timeline text for each type', async () => {
    prime()
    const cases: [Data, string][] = [
      [{ text: 'plain' }, 'plain'],
      [{ interactive: list(2) }, 'Pick\n• R0\n• R1'],
      [{ interactive: { type: 'button', body: 'Sure?', buttons: [{ id: 'c:yes', title: 'Yes' }] } }, 'Sure?\n• Yes'],
      [{ media: { type: 'document', link: 'https://x.test/a.pdf', filename: 'a.pdf', caption: 'Brochure' } }, 'Brochure'],
      [{ media: { type: 'document', link: 'https://x.test/a.pdf', filename: 'a.pdf' } }, 'a.pdf'],
      [{ media: { type: 'image', link: 'https://x.test/a.png' } }, '[image]'],
    ]
    for (const [index, [patch, body]] of cases.entries()) {
      queue(`t${index}`, patch)
      expect(await processOutbox(db, `t${index}`, env)).toBe('sent')
      expect(docs.get('wa_messages/wamid.FAKE')).toMatchObject({ body })
    }
  })

  // BUG waSend.ts:130-155 - payload() forwards interactive/media as given; malformed items are sent to Graph (Meta rejects them, or an http link goes out) instead of failing locally.
  const invalid: [string, Data][] = [
    ['a list with 0 rows', { interactive: list(0) }],
    ['a list with 11 rows', { interactive: list(11) }],
    ['4 buttons', { interactive: { type: 'button', body: 'B', buttons: Array.from({ length: 4 }, (_, i) => ({ id: `b${i}`, title: `B${i}` })) } }],
    ['a 21-character button title', { interactive: { type: 'button', body: 'B', buttons: [{ id: 'b', title: 'x'.repeat(21) }] } }],
    ['a 25-character row title', { interactive: { type: 'list', body: 'B', rows: [{ id: 'r', title: 'x'.repeat(25) }] } }],
    ['a 1025-character body', { interactive: { type: 'list', body: 'x'.repeat(1025), rows: [{ id: 'r', title: 'R' }] } }],
    ['a non-https media link', { media: { type: 'image', link: 'http://x.test/a.png' } }],
  ]
  it.each(invalid)('%s is refused before reaching Graph', async (_name, patch) => {
    prime()
    queue('bad', patch)
    await processOutbox(db, 'bad', env)
    expect(sends()).toHaveLength(0)
    expect(docs.get('wa_outbox/bad')).toMatchObject({ status: 'failed' })
  })
})
