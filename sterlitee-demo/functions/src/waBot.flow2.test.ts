import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WA_BOT } from './waBotLib'
import { makeDb } from './waFakeDb.testutil'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler }))
vi.mock('./leadIntake', async importOriginal => ({ ...(await importOriginal<typeof import('./leadIntake')>()), awayNames: async () => new Set<string>() }))

import { handleBotInbound } from './waBot'

type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const { db } = makeDb(docs)
const NOW = Date.parse('2026-12-21T05:00:00Z') // Monday 10:30 IST
const KEY = '9740232626'
let seq = 0
const setBot = (patch: Data = {}) => docs.set('shared_documents/crm_settings', { doc: { waBot: { ...DEFAULT_WA_BOT, enabled: true, ...patch } } })
const pick = (id: string) => ({ direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'interactive', text: '', replyId: id })
const send = (id: string) => handleBotInbound(db, `w${++seq}`, pick(id), NOW)
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/')).map(([, data]) => data)
const last = () => outbox().at(-1) as Data
const lead = () => docs.get('crm_leads/L1') as Data
const session = () => docs.get(`wa_bot_sessions/${KEY}`) as Data
const ctaItem = () => outbox().filter(item => (item.interactive as { type?: string } | undefined)?.type === 'cta_url').at(-1) as Data
const url = () => ((ctaItem().interactive as { cta: { url: string } }).cta.url)

beforeEach(() => {
  seq = 0
  docs.clear()
  setBot()
  docs.set('crm_leads/L1', { name: 'Meera', phone: '+919740232626', phoneKey: KEY, exec: 'Asha', execEmail: 'asha@sterlitee.com', status: 'pre-fresh' })
  docs.set('shared_documents/access', { doc: { users: [{ name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Active' }] } })
})

describe('booking link', () => {
  it('sends a cta_url with book=1 and a new 22 character token, then reuses the token', async () => {
    await send('n:visit')
    expect(ctaItem()).toMatchObject({ interactive: { type: 'cta_url', cta: { label: 'Book your tour' } } })
    const token = String(lead().bookingToken)
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(url()).toBe(`https://sterliteeregalpark.in/?book=1&lt=${token}`)
    await send('n:reschedule')
    expect(url()).toContain(`lt=${token}`)
    expect(lead().bookingToken).toBe(token)
  })
  it('joins with & when the booking url already has a query, and keeps a saved token', async () => {
    setBot({ websiteBookingUrl: 'https://x.test/book?src=wa' })
    docs.set('crm_leads/L1', { ...lead(), bookingToken: 'A'.repeat(22) })
    await send('n:visit')
    expect(url()).toBe(`https://x.test/book?src=wa&book=1&lt=${'A'.repeat(22)}`)
  })
  it('replaces a malformed token', async () => {
    docs.set('crm_leads/L1', { ...lead(), bookingToken: 'short' })
    await send('n:visit')
    expect(lead().bookingToken).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })
  it('with no booking url saved, says the team will share the link and creates no token', async () => {
    setBot({ websiteBookingUrl: '' })
    await send('n:visit')
    expect(last()).toMatchObject({ text: expect.stringContaining('share the booking link') })
    expect(lead().bookingToken).toBeUndefined()
  })
  it('a template payload n:reschedule jumps out of an in-chat booking step', async () => {
    await send('n:call')
    expect(session()).toMatchObject({ step: 'pick_date' })
    await send('n:reschedule')
    expect(ctaItem()).toMatchObject({ interactive: { type: 'cta_url', cta: { label: 'Pick a new time' } } })
    expect(session()).toMatchObject({ draft: null })
    expect(['pick_date', 'pick_time', 'confirm']).not.toContain(session().step)
  })
})

describe('qualify gate', () => {
  const gate = async () => { await send('n:hierarchy'); await send('n:leaders_gate') }
  it('a hot lead goes to the senior leaders call booking', async () => {
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'hot' })
    await gate()
    expect(session()).toMatchObject({ step: 'pick_date', draft: { nodeId: 'leaders' } })
  })
  it('an unqualified lead is handed to the relationship manager with the node text', async () => {
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'cold' })
    await gate()
    expect(session()).toMatchObject({ pausedBy: 'customer' })
    expect(last()).toMatchObject({ text: expect.stringContaining('meets buyers after their first visit') })
  })
  it('a completed visit qualifies, a cancelled one does not, and visitDone can be switched off', async () => {
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Cancelled' })
    await gate()
    expect(session()).toMatchObject({ pausedBy: 'customer' })
    docs.delete(`wa_bot_sessions/${KEY}`)
    docs.set('crm_visits/V2', { leadId: 'L1', status: 'Completed' })
    await gate()
    expect(session()).toMatchObject({ step: 'pick_date' })
    docs.delete(`wa_bot_sessions/${KEY}`)
    setBot({ qualify: { bands: ['hot'], visitDone: false } })
    await gate()
    expect(session()).toMatchObject({ pausedBy: 'customer' })
  })
  it('the admin band list decides, and another lead\'s visit does not count', async () => {
    setBot({ qualify: { bands: ['warm'], visitDone: true } })
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'warm' })
    await gate()
    expect(session()).toMatchObject({ step: 'pick_date' })
    docs.delete(`wa_bot_sessions/${KEY}`)
    docs.set('crm_leads/L1', { ...lead(), scoreBand: 'hot' })
    docs.set('crm_visits/V9', { leadId: 'L2', status: 'Completed' })
    await gate()
    expect(session()).toMatchObject({ pausedBy: 'customer' })
  })
  it('a qualify node whose branch loops back to itself falls back to the root menu', async () => {
    const nodes = { ...DEFAULT_WA_BOT.nodes }
    setBot({ nodes: { ...nodes, leaders_gate: { ...nodes.leaders_gate, branch: { yes: 'leaders_gate', no: 'leaders_gate' } } } })
    await send('n:leaders_gate')
    expect(session()).toMatchObject({ nodeId: 'root' })
  })
})

describe('handover text and footer', () => {
  it('a handover node sends its own text; a keyword sends the configured reply', async () => {
    await send('n:rm')
    expect(last()).toMatchObject({ text: 'Connecting you with your relationship manager.' })
    docs.delete(`wa_bot_sessions/${KEY}`)
    await handleBotInbound(db, 'kw', { ...pick(''), type: 'text', text: 'agent', replyId: undefined }, NOW)
    await handleBotInbound(db, 'kw2', { direction: 'in', leadId: 'L1', phoneKey: KEY, type: 'text', text: 'agent' }, NOW + 1)
    expect(outbox().some(item => item.text === DEFAULT_WA_BOT.handover.replyText)).toBe(true)
  })
  it('the brand footer is on every interactive message, and absent when empty', async () => {
    setBot({ brand: { ...DEFAULT_WA_BOT.brand, footer: 'K-RERA: PRM/KA/RERA/1' } })
    await send('n:info')
    await send('n:visit')
    await send('n:hierarchy')
    const interactive = outbox().filter(item => item.interactive).map(item => item.interactive as Data)
    expect(interactive.length).toBeGreaterThanOrEqual(3)
    expect(interactive.every(spec => spec.footer === 'K-RERA: PRM/KA/RERA/1')).toBe(true)
    docs.clear(); setBot(); docs.set('crm_leads/L1', { name: 'M', phoneKey: KEY })
    await send('n:info')
    expect(JSON.stringify(outbox())).not.toContain('footer')
  })
})
