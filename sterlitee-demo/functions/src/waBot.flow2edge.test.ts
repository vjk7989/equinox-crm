import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WA_BOT, sanitizeBot, type BotNode } from './waBotLib'
import { makeDb } from './waFakeDb.testutil'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler }))
vi.mock('./leadIntake', async importOriginal => ({ ...(await importOriginal<typeof import('./leadIntake')>()), awayNames: async () => new Set<string>() }))

import { handleBotInbound } from './waBot'

// Edge cases for A4 (qualify gate, booking token, brand footer, reschedule payload, handover text).
type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const { db } = makeDb(docs)
const NOW = Date.parse('2026-12-21T05:00:00Z') // Monday 10:30 IST, inside business hours
const SUNDAY = Date.parse('2026-12-20T05:00:00Z')
const KEY = '9740232626'
const TOKEN = /^[A-Za-z0-9_-]{22}$/
let seq = 0
let extra: Data = {}
const setBot = (patch: Data = {}) => docs.set('shared_documents/crm_settings', { doc: { ...extra, waBot: { ...DEFAULT_WA_BOT, enabled: true, ...patch } } })
const pick = (id: string) => ({ direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'interactive', text: '', replyId: id })
const send = (id: string, now = NOW) => handleBotInbound(db, `w${++seq}`, pick(id), now)
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/')).map(([, data]) => data)
const last = () => outbox().at(-1) as Data
const lead = () => docs.get('crm_leads/L1') as Data
const session = () => docs.get(`wa_bot_sessions/${KEY}`) as Data
const interactiveOf = (item: Data) => item.interactive as (Data & { type: string; footer?: string; rows?: { id: string }[]; cta?: { label: string; url: string } }) | undefined
const ctas = () => outbox().map(interactiveOf).filter(spec => spec?.type === 'cta_url') as { cta: { label: string; url: string } }[]
const url = () => ctas().at(-1)?.cta.url ?? ''
const reset = () => docs.delete(`wa_bot_sessions/${KEY}`)
const withNodes = (changes: Record<string, Partial<BotNode>>) => Object.fromEntries(Object.entries({ ...DEFAULT_WA_BOT.nodes, ...Object.fromEntries(Object.keys(changes).map(id => [id, { ...DEFAULT_WA_BOT.nodes[id], ...changes[id] }])) }))
const gate = async () => { await send('n:hierarchy'); await send('n:leaders_gate') }
const isYes = () => expect(session()).toMatchObject({ step: 'pick_date', draft: { nodeId: 'leaders' } })
const isNo = () => expect(session()).toMatchObject({ pausedBy: 'customer' })

beforeEach(() => {
  seq = 0
  extra = {}
  docs.clear()
  setBot()
  docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, exec: 'Asha', execEmail: 'asha@sterlitee.com', status: 'pre-fresh' })
  docs.set('shared_documents/access', { doc: { users: [{ name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Active' }] } })
})

describe('qualify outcome', () => {
  it('a lead with no scoreBand and no visit takes the no branch', async () => {
    await gate()
    isNo()
  })
  it('a lead with no scoreBand but a completed visit takes the yes branch', async () => {
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Completed' })
    await gate()
    isYes()
  })
  it('scoreBand is matched exactly: "Hot" and "HOT" do not match the band hot (scoring writes lower case)', async () => {
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'Hot' })
    await gate()
    isNo()
    reset()
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'HOT' })
    await gate()
    isNo()
  })
  it('a scoreBand outside the bands (or not a string) does not qualify', async () => {
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'lukewarm' })
    await gate()
    isNo()
    reset()
    docs.set('crm_leads/L1', { ...lead(), scoreBand: ['hot'] })
    await gate()
    isNo()
  })
  it('empty bands: no band qualifies, a completed visit still does', async () => {
    setBot({ qualify: { bands: [], visitDone: true } })
    expect(sanitizeBot({ qualify: { bands: [], visitDone: true } }).qualify.bands).toEqual([])
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'hot' })
    await gate()
    isNo()
    reset()
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Completed' })
    await gate()
    isYes()
  })
  it('visitDone off ignores a completed visit', async () => {
    setBot({ qualify: { bands: ['hot'], visitDone: false } })
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'cold' })
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Completed' })
    await gate()
    isNo()
  })
  it('a visit status of "completed" (lower case) or "Done" does not count with the default visit statuses', async () => {
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'completed' })
    docs.set('crm_visits/V2', { leadId: 'L1', status: 'Done' })
    await gate()
    isNo()
  })
  // BUG waBot.ts:73: the done status is hard-coded to 'Completed', but visit statuses are admin lists (listsLib.ts:82-88,
  // state 'done'); rescore.ts:15 and greSubmit.ts:87 read them. An admin "Done" status never qualifies.
  // Fix: load lists.visitStatuses (sanitizeLists) in loadSettings, read the lead's visits in the tx and match any status whose state is 'done'.
  it('a custom visit status the admin marked as done qualifies', async () => {
    // Admin-added statuses have ids like c-xxxx (listsLib CUSTOM_ID); a bare 'Done' id would be dropped by the sanitiser.
    extra = { lists: { visitStatuses: [{ id: 'c-done1', label: 'Done', active: true, state: 'done', removeEvent: false }, { id: 'Scheduled', label: 'Scheduled', active: true, state: 'open', removeEvent: false }] } }
    setBot()
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'c-done1' })
    await gate()
    isYes()
  })
  it('a completed visit of another lead does not qualify this lead', async () => {
    docs.set('crm_visits/V1', { leadId: 'L2', status: 'Completed' })
    docs.set('crm_visits/V2', { leadId: 'l1', status: 'Completed' })
    await gate()
    isNo()
  })
  it('a qualify chain (gate -> gate -> node) follows both gates', async () => {
    const nodes = withNodes({ leaders_gate: { branch: { yes: 'gate2', no: 'leaders_rm' } } })
    nodes.gate2 = { id: 'gate2', kind: 'qualify', title: 'Second gate', text: '', branch: { yes: 'leaders', no: 'advisor' } }
    setBot({ nodes })
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'hot' })
    await send('n:leaders_gate')
    isYes()
    reset()
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'cold' })
    await send('n:leaders_gate')
    expect(last()).toMatchObject({ text: 'Our senior leadership meets buyers after their first visit. Your relationship manager will call you to arrange this.' })
  })
  it('a qualify chain whose second gate says no lands on the second gate\'s no node', async () => {
    const nodes = withNodes({ leaders_gate: { branch: { yes: 'gate2', no: 'leaders_rm' } } })
    // Swapped sides on the second gate prove each gate routes by its own branch.
    nodes.gate2 = { id: 'gate2', kind: 'qualify', title: 'Second gate', text: '', branch: { yes: 'advisor', no: 'leaders' } }
    setBot({ nodes })
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'hot' })
    await send('n:leaders_gate')
    expect(last()).toMatchObject({ text: 'Connecting you with our residential advisor.' })
  })
  it('the qualify gate itself sends nothing of its own', async () => {
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'hot' })
    await send('n:leaders_gate')
    expect(outbox().every(item => !String(item.text ?? '').includes('Senior leadership'))).toBe(true)
  })
})

describe('booking token', () => {
  it('a new token is exactly 22 base64url characters (16 random bytes, no padding)', async () => {
    await send('n:visit')
    const token = String(lead().bookingToken)
    expect(token).toHaveLength(22)
    expect(token).toMatch(TOKEN)
    expect(token).not.toContain('=')
  })
  it('the token is reused across renders and across visit / reschedule nodes', async () => {
    await send('n:visit')
    const token = String(lead().bookingToken)
    await send('n:reschedule')
    await send('n:visit')
    expect(ctas().map(item => item.cta.url.split('lt=')[1])).toEqual([token, token, token])
  })
  it('a valid stored token with - and _ is kept', async () => {
    docs.set('crm_leads/L1', { ...lead(), bookingToken: 'Ab-_'.repeat(5) + 'Zz' })
    await send('n:visit')
    expect(lead().bookingToken).toBe('Ab-_'.repeat(5) + 'Zz')
    expect(url()).toContain('lt=Ab-_')
  })
  it.each([
    ['21 characters', 'A'.repeat(21)],
    ['23 characters', 'A'.repeat(23)],
    ['a padded value', 'A'.repeat(21) + '='],
    ['a standard base64 +', 'A'.repeat(21) + '+'],
    ['a number', 1234567890123456789012],
    ['an empty string', ''],
  ])('a malformed stored token (%s) is replaced with a fresh one', async (_label, stored) => {
    docs.set('crm_leads/L1', { ...lead(), bookingToken: stored })
    await send('n:visit')
    expect(lead().bookingToken).toMatch(TOKEN)
    expect(lead().bookingToken).not.toBe(stored)
    expect(url()).toBe(`https://sterliteeregalpark.in/?book=1&lt=${String(lead().bookingToken)}`)
  })
  it('no token is created when the booking url is empty, even on reschedule', async () => {
    setBot({ websiteBookingUrl: '' })
    await send('n:visit')
    await send('n:reschedule')
    expect(lead().bookingToken).toBeUndefined()
    expect(ctas()).toHaveLength(0)
  })
  it('no token is created for nodes that are not booking links', async () => {
    await send('n:info')
    await send('n:walkthrough')
    await send('n:hierarchy')
    expect(lead().bookingToken).toBeUndefined()
  })
  it('a url with a query string joins with &', async () => {
    setBot({ websiteBookingUrl: 'https://x.test/book?src=wa&utm=bot' })
    await send('n:visit')
    expect(url()).toBe(`https://x.test/book?src=wa&utm=bot&book=1&lt=${String(lead().bookingToken)}`)
  })
  // BUG waBot.ts:87: the query is appended after the fragment ("https://x.test/book#tour?book=1&lt=..."), so the website
  // never sees book or lt in location.search. Fix: split on the first '#', add the query to the part before it, re-append the fragment.
  it('a url with a fragment keeps the query before the fragment', async () => {
    setBot({ websiteBookingUrl: 'https://x.test/book#tour' })
    await send('n:visit')
    expect(url()).toBe(`https://x.test/book?book=1&lt=${String(lead().bookingToken)}#tour`)
  })
  it('two concurrent renders for the same lead share one token (the lead is read in the transaction)', async () => {
    await Promise.all([handleBotInbound(db, 'c1', pick('n:visit'), NOW), handleBotInbound(db, 'c2', pick('n:reschedule'), NOW)])
    const tokens = new Set(ctas().map(item => item.cta.url.split('lt=')[1]))
    expect(tokens.size).toBe(1)
    expect([...tokens][0]).toBe(lead().bookingToken)
  })
  // BUG waBotBook.ts:148: the in-chat "Book on website" row (d:web) sends websiteBookingUrl bare, so the website cannot prefill.
  // The plan (A4 files, waBotBook.ts:148) and §1 say every booking URL is websiteBookingUrl + (?|&) + 'book=1&lt=' + token.
  // Fix: move bookingToken/the URL builder from waBot.ts:60-87 into a shared helper and use it at waBotBook.ts:148.
  it('the "Book on website" row of an in-chat booking carries book=1 and the token', async () => {
    await send('n:call')
    const rows = interactiveOf(last())?.rows ?? []
    expect(rows.some(row => row.id === 'd:web')).toBe(true)
    await send('d:web')
    expect(String(last().text)).toMatch(/book=1&lt=[A-Za-z0-9_-]{22}/)
  })
})

describe('default booking url', () => {
  it('an absent websiteBookingUrl gets the default; a saved empty string stays empty', () => {
    const { websiteBookingUrl: _drop, ...rest } = DEFAULT_WA_BOT
    expect(sanitizeBot(rest).websiteBookingUrl).toBe('https://sterliteeregalpark.in/')
    expect(sanitizeBot({}).websiteBookingUrl).toBe('https://sterliteeregalpark.in/')
    expect(sanitizeBot({ websiteBookingUrl: '' }).websiteBookingUrl).toBe('')
    expect(sanitizeBot(sanitizeBot({ websiteBookingUrl: '' })).websiteBookingUrl).toBe('')
  })
  it('an absent websiteBookingUrl in stored settings renders the default link', async () => {
    const { websiteBookingUrl: _drop, ...rest } = DEFAULT_WA_BOT
    docs.set('shared_documents/crm_settings', { doc: { waBot: { ...rest, enabled: true } } })
    await send('n:visit')
    expect(url().startsWith('https://sterliteeregalpark.in/?book=1&lt=')).toBe(true)
  })
  it('a non-https saved url is dropped to empty (no token, no link)', async () => {
    expect(sanitizeBot({ websiteBookingUrl: 'http://x.test/' }).websiteBookingUrl).toBe('')
    setBot({ websiteBookingUrl: 'http://x.test/' })
    await send('n:visit')
    expect(lead().bookingToken).toBeUndefined()
  })
})

describe('brand footer', () => {
  const FOOT = 'K-RERA: PRM/KA/RERA/1251/310/PR/171014/000000'
  it('goes on every interactive message (list, buttons, cta, booking pickers, opt-in) and never on text or media', async () => {
    setBot({ brand: { ...DEFAULT_WA_BOT.brand, footer: FOOT } })
    await send('n:root')
    await send('n:hierarchy')
    await send('n:brochure')
    await send('n:visit')
    await send('n:call')
    const items = outbox()
    const interactive = items.map(interactiveOf).filter(Boolean)
    expect(new Set(interactive.map(spec => spec?.type))).toEqual(new Set(['list', 'button', 'cta_url']))
    expect(interactive.every(spec => spec?.footer === FOOT)).toBe(true)
    const plain = items.filter(item => !item.interactive)
    expect(plain.length).toBeGreaterThan(0)
    expect(plain.every(item => !('footer' in item) && !JSON.stringify(item).includes(FOOT))).toBe(true)
  })
  it('is added once, not doubled or joined', async () => {
    setBot({ brand: { ...DEFAULT_WA_BOT.brand, footer: FOOT } })
    await send('n:root')
    await send('n:root')
    for (const spec of outbox().map(interactiveOf).filter(Boolean)) expect(spec?.footer).toBe(FOOT)
  })
  it('a 61 character footer is cut to 60 by the sanitiser; 60 stays', async () => {
    expect(sanitizeBot({ brand: { footer: 'x'.repeat(60) } }).brand.footer).toHaveLength(60)
    setBot({ brand: { ...DEFAULT_WA_BOT.brand, footer: 'y'.repeat(61) } })
    await send('n:root')
    expect(interactiveOf(last())?.footer).toBe('y'.repeat(60))
  })
  it('a whitespace-only footer adds no footer', async () => {
    setBot({ brand: { ...DEFAULT_WA_BOT.brand, footer: '   ' } })
    await send('n:root')
    expect(interactiveOf(last())).not.toHaveProperty('footer')
  })
  it('a handover reply (text) has no footer', async () => {
    setBot({ brand: { ...DEFAULT_WA_BOT.brand, footer: FOOT } })
    await send('n:rm')
    expect(last()).not.toHaveProperty('interactive')
    expect(JSON.stringify(last())).not.toContain(FOOT)
  })
})

describe('reschedule payload', () => {
  const reschedule = () => expect(ctas().at(-1)?.cta.label).toBe('Pick a new time')
  it('jumps out of the pick_time step', async () => {
    await send('n:call')
    const date = (interactiveOf(last())?.rows ?? []).find(row => row.id.startsWith('d:2'))
    expect(date).toBeDefined()
    await send(date!.id)
    expect(session()).toMatchObject({ step: 'pick_time' })
    await send('n:reschedule')
    reschedule()
    expect(session()).toMatchObject({ draft: null })
    expect(['pick_date', 'pick_time', 'confirm']).not.toContain(session().step)
  })
  it('jumps out of the confirm step without booking anything', async () => {
    await send('n:call')
    const date = (interactiveOf(last())?.rows ?? []).find(row => row.id.startsWith('d:2'))
    await send(date!.id)
    const time = (interactiveOf(last())?.rows ?? []).find(row => row.id.startsWith('t:'))
    await send(time!.id)
    expect(session()).toMatchObject({ step: 'confirm' })
    await send('n:reschedule')
    reschedule()
    expect(['pick_date', 'pick_time', 'confirm']).not.toContain(session().step)
    expect([...docs.keys()].some(path => path.startsWith('crm_visits/') || path.startsWith('crm_tasks/'))).toBe(false)
  })
  it('works outside a booking step: from the menu, from a fresh session and from the opt-in question', async () => {
    await send('n:root')
    await send('n:reschedule')
    reschedule()
    docs.clear(); setBot(); docs.set('crm_leads/L1', { name: 'M', phoneKey: KEY })
    await send('n:reschedule')
    reschedule()
    expect(session()).toMatchObject({ step: 'optin' })
    await send('n:reschedule')
    expect(ctas()).toHaveLength(2)
    reschedule()
  })
  it('an unknown payload node falls back to the root menu, not a booking link', async () => {
    await send('n:call')
    await send('n:nope')
    expect(session()).toMatchObject({ nodeId: 'root', step: 'menu', draft: null })
  })
})

describe('handover node text vs replyText', () => {
  it('a handover node with text sends that text, not replyText', async () => {
    await send('n:advisor')
    expect(last()).toMatchObject({ text: 'Connecting you with our residential advisor.' })
    expect(outbox().some(item => item.text === DEFAULT_WA_BOT.handover.replyText)).toBe(false)
  })
  it('a handover node with empty text falls back to replyText', async () => {
    setBot({ nodes: withNodes({ rm: { text: '' } }) })
    await send('n:rm')
    expect(last()).toMatchObject({ text: DEFAULT_WA_BOT.handover.replyText })
  })
  it('a custom replyText is used for the keyword handover', async () => {
    setBot({ handover: { ...DEFAULT_WA_BOT.handover, replyText: 'Ek minute, connecting.' } })
    await handleBotInbound(db, 'k1', { direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text: 'hi' }, NOW)
    await handleBotInbound(db, 'k2', { direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text: 'agent please' }, NOW + 1)
    expect(last()).toMatchObject({ text: 'Ek minute, connecting.' })
  })
  it('off hours, a handover node sends offHoursText, not its own text', async () => {
    await send('n:rm', SUNDAY)
    expect(last()).toMatchObject({ text: DEFAULT_WA_BOT.offHoursText })
  })
  it('too many invalid replies hand over with replyText (the current node is a menu)', async () => {
    setBot({ maxInvalid: 1 })
    await send('n:root')
    await handleBotInbound(db, 'bad', { direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text: 'zzz' }, NOW + 1)
    expect(last()).toMatchObject({ text: DEFAULT_WA_BOT.handover.replyText })
  })
})
