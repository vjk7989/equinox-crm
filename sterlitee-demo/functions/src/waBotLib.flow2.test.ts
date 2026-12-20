import { describe, expect, it } from 'vitest'
import { BOT_LIMITS, DEFAULT_WA_BOT, renderNode, sanitizeBot, sanitizeBotWithWarnings, type BotNode } from './waBotLib'

const nodes = DEFAULT_WA_BOT.nodes
const node = (id: string, patch: Partial<BotNode> = {}): BotNode => ({ id, kind: 'message', title: id, text: 't', ...patch })
const flow = (extra: Record<string, BotNode>, children = Object.keys(extra).slice(0, 3)) => ({ rootId: 'root', nodes: { root: node('root', { kind: 'menu', children }), ...extra } })

describe('default tree (flow v2)', () => {
  it('every title, description and text fits the limits', () => {
    for (const entry of Object.values(nodes)) {
      expect(entry.title.length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.rowTitle)
      expect((entry.description ?? '').length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.description)
      expect(entry.text.length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.interactiveText)
    }
  })
  it('keeps reschedule and the qualify targets after sanitising', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(DEFAULT_WA_BOT)
    expect(warnings).toEqual([])
    for (const id of ['reschedule', 'leaders', 'leaders_rm', 'leaders_gate']) expect(bot.nodes[id]).toBeDefined()
  })
  it('defaults brand and qualify', () => {
    expect(DEFAULT_WA_BOT.qualify).toEqual({ bands: ['hot'], visitDone: true })
    expect(DEFAULT_WA_BOT.brand.centre).toMatchObject({ name: expect.any(String), latitude: expect.any(Number) })
  })
})

describe('sanitiser: new fields', () => {
  it('drops an unreachable booking-less node but keeps a booking link entry point', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(flow({ a: node('a'), lonely: node('lonely'), entry: node('entry', { kind: 'link', link: { url: '', preview: false, booking: true, cta: 'Go' } }) }, ['a']))
    expect(bot.nodes.lonely).toBeUndefined()
    expect(bot.nodes.entry.link).toMatchObject({ booking: true, cta: 'Go' })
    expect(warnings.some(text => text.includes('"lonely"'))).toBe(true)
  })
  it('qualify branch targets count as reachable; a broken branch is dropped with a warning', () => {
    const good = sanitizeBotWithWarnings(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'y', no: 'n' } }), y: node('y'), n: node('n') }, ['gate']))
    expect(good.bot.nodes.y).toBeDefined()
    expect(good.bot.nodes.gate.branch).toEqual({ yes: 'y', no: 'n' })
    const bad = sanitizeBotWithWarnings(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'y', no: 'missing' } }), y: node('y') }, ['gate']))
    expect(bad.bot.nodes.gate.branch).toBeUndefined()
    expect(bad.warnings.some(text => text.includes('yes and no'))).toBe(true)
  })
  it('limits section, cta, footer and clamps coordinates', () => {
    const bot = sanitizeBot({
      ...flow({ a: node('a', { section: 'x'.repeat(40), kind: 'link', link: { url: 'https://x.test', preview: true, cta: 'c'.repeat(40) } }) }),
      brand: { footer: 'f'.repeat(90), centre: { name: 'N', address: 'A', latitude: 999, longitude: 'x' } },
      qualify: { bands: ['hot', 'warm', 'bogus', 'hot'], visitDone: 'yes' },
    })
    expect(bot.nodes.a.section).toHaveLength(24)
    expect(bot.nodes.a.link?.cta).toHaveLength(20)
    expect(bot.brand.footer).toHaveLength(60)
    expect(bot.brand.centre).toMatchObject({ name: 'N', address: 'A', latitude: DEFAULT_WA_BOT.brand.centre.latitude, longitude: DEFAULT_WA_BOT.brand.centre.longitude })
    expect(bot.qualify).toEqual({ bands: ['hot', 'warm'], visitDone: true })
    expect(sanitizeBot({ qualify: { bands: [], visitDone: false } }).qualify).toEqual({ bands: [], visitDone: false })
  })
})

describe('renderNode: cta, section, footer', () => {
  it('a booking link with a url renders cta_url; without a url it renders text only', () => {
    const withUrl = { ...nodes.visit, link: { ...nodes.visit.link!, url: 'https://sterlitee.com/?book=1&lt=T' } }
    expect(renderNode(withUrl, nodes, new Set(), 'K-RERA: 1')[0]).toEqual({ kind: 'interactive', interactive: { type: 'cta_url', body: nodes.visit.text, cta: { label: 'Book your tour', url: 'https://sterlitee.com/?book=1&lt=T' }, footer: 'K-RERA: 1' } })
    expect(renderNode(nodes.visit, nodes)[0]).toMatchObject({ kind: 'text' })
  })
  it('a list carries the section, and every interactive spec gets the footer only when non-empty', () => {
    const [root] = renderNode(nodes.root, nodes, new Set(), 'K-RERA: 1')
    expect(root).toMatchObject({ interactive: { type: 'list', section: 'Sterlitee Regal Park', button: 'Explore options', footer: 'K-RERA: 1' } })
    const [plain] = renderNode(nodes.root, nodes)
    expect(JSON.stringify(plain)).not.toContain('footer')
    const [buttons] = renderNode(nodes.hierarchy, nodes, new Set(), 'F')
    expect(buttons).toMatchObject({ interactive: { type: 'button', footer: 'F' } })
    const [optin] = renderNode(nodes.optin, nodes, new Set(), 'F')
    expect(optin).toMatchObject({ interactive: { footer: 'F' } })
  })
  it('the footer follows into next nodes, and a qualify node sends nothing itself', () => {
    expect(renderNode(nodes.leaders_gate, nodes)).toEqual([])
    const specs = renderNode(nodes.brochure, nodes, new Set(), 'F')
    expect(specs.some(spec => spec.kind === 'interactive' && spec.interactive.footer === 'F')).toBe(true)
  })
})
