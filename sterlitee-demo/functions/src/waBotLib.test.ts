import { describe, expect, it } from 'vitest'
import { BOT_LIMITS, DEFAULT_WA_BOT, renderNode, sanitizeBot, sanitizeBotWithWarnings, type BotNode } from './waBotLib'

const msg = (id: string, more: Partial<BotNode> = {}): BotNode => ({ id, kind: 'message', title: id, text: id, ...more })

describe('DEFAULT_WA_BOT', () => {
  const { nodes } = DEFAULT_WA_BOT
  it('is a fixed point of the sanitiser', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(DEFAULT_WA_BOT)
    expect(bot).toEqual(DEFAULT_WA_BOT)
    expect(warnings).toEqual([])
  })
  it('matches the brief', () => {
    expect(nodes.root.children).toEqual(['info', 'call', 'visit', 'hierarchy'])
    expect(nodes.root.text).toContain('Welcome to Sterlitee Regal Park')
    expect(nodes.info.children).toHaveLength(7)
    expect(nodes.brochure.link?.url).toBe('https://heyzine.com/sterliteeregalpark')
    expect(nodes.call).toMatchObject({ kind: 'book_call', booking: { route: { mode: 'owner' } } })
    expect(nodes.visit).toMatchObject({ kind: 'link', link: { booking: true, cta: 'Book your tour' } })
    expect(nodes.hierarchy.children).toEqual(['advisor', 'rm', 'leaders_gate'])
    expect(nodes.advisor.kind).toBe('handover')
    expect(nodes.rm.kind).toBe('handover')
    expect(nodes.leaders_gate).toMatchObject({ kind: 'qualify', branch: { yes: 'leaders', no: 'leaders_rm' } })
    expect(nodes.leaders.booking).toMatchObject({ durationMin: 20, route: { mode: 'people', people: ['Admin'] } })
    expect(nodes.ai.kind).toBe('ai')
    expect(nodes.optin.kind).toBe('optin')
    expect(DEFAULT_WA_BOT.enabled).toBe(false)
  })
  it('renders root as a 4 row list and hierarchy as 3 buttons', () => {
    const [root] = renderNode(nodes.root, nodes)
    expect(root).toMatchObject({ kind: 'interactive', interactive: { type: 'list' } })
    expect(root.kind === 'interactive' && root.interactive.type === 'list' && root.interactive.rows.map(r => r.id)).toEqual(['n:info', 'n:call', 'n:visit', 'n:hierarchy'])
    const [hier] = renderNode(nodes.hierarchy, nodes)
    expect(hier).toMatchObject({ interactive: { type: 'button' } })
  })
})

describe('sanitizeBot', () => {
  it('returns defaults for junk', () => {
    for (const raw of [undefined, null, 5, 'x', [], {}, { nodes: 'x' }, { nodes: {} }]) expect(sanitizeBot(raw)).toEqual(DEFAULT_WA_BOT)
  })
  it('restores the default flow with a warning when the root is missing', () => {
    const { bot, warnings } = sanitizeBotWithWarnings({ nodes: { a: msg('a') } })
    expect(bot.nodes).toEqual(DEFAULT_WA_BOT.nodes)
    expect(warnings.length).toBe(1)
  })
  it('cuts a menu to 10 children and warns', () => {
    const nodes: Record<string, unknown> = { root: msg('root', { kind: 'menu', children: Array.from({ length: 14 }, (_, i) => `c${i}`) }) }
    for (let i = 0; i < 14; i++) nodes[`c${i}`] = msg(`c${i}`)
    const { bot, warnings } = sanitizeBotWithWarnings({ nodes })
    expect(bot.nodes.root.children).toHaveLength(10)
    expect(warnings.some(w => w.includes('cut to 10'))).toBe(true)
    expect(bot.nodes.c12).toBeUndefined()
  })
  it('drops unknown children, unknown next and unreachable nodes', () => {
    const { bot, warnings } = sanitizeBotWithWarnings({ nodes: { root: msg('root', { kind: 'menu', children: ['a', 'ghost', 'a', 'Bad Id'], next: 'nope' }), a: msg('a'), lost: msg('lost') } })
    expect(bot.nodes.root.children).toEqual(['a'])
    expect(bot.nodes.root.next).toBeUndefined()
    expect(Object.keys(bot.nodes)).toEqual(['root', 'a'])
    expect(warnings.some(w => w.includes('"lost"'))).toBe(true)
  })
  it('keeps nodes reachable through next and the opt-in node', () => {
    const { bot } = sanitizeBotWithWarnings({ nodes: { root: msg('root', { next: 'b' }), b: msg('b'), optin: msg('optin', { kind: 'optin' }) } })
    expect(Object.keys(bot.nodes).sort()).toEqual(['b', 'optin', 'root'])
  })
  it('rejects bad ids including prototype keys and caps nodes at 80', () => {
    const nodes: Record<string, unknown> = JSON.parse('{"__proto__": {"kind":"message"}, "Bad":{}, "root": {"kind":"menu","text":"x"}}')
    expect(Object.keys(sanitizeBot({ nodes }).nodes)).toEqual(['root'])
    const many: Record<string, unknown> = { root: msg('root', { kind: 'menu', children: [] }) }
    for (let i = 0; i < 100; i++) many[`n${i}`] = msg(`n${i}`)
    expect(Object.keys(sanitizeBotWithWarnings({ nodes: many }).bot.nodes).length).toBeLessThanOrEqual(BOT_LIMITS.nodes)
  })
  it('truncates titles, text, header and drops bad media and links', () => {
    const { bot } = sanitizeBotWithWarnings({
      nodes: {
        root: { kind: 'menu', title: 'x'.repeat(50), text: 'y'.repeat(5000), header: 'h'.repeat(100), children: ['m'] },
        m: { kind: 'media', title: 'm', text: 'z'.repeat(5000), media: [{ type: 'image', url: 'http://insecure/x.png' }, { type: 'gif', url: 'https://ok/x' }, ...Array.from({ length: 8 }, () => ({ type: 'image', url: 'https://ok/x.png' }))], link: { url: 'javascript:alert(1)' } },
      },
    })
    expect(bot.nodes.root.title).toHaveLength(24)
    expect(bot.nodes.root.text).toHaveLength(1024)
    expect(bot.nodes.root.header).toHaveLength(60)
    expect(bot.nodes.m.text).toHaveLength(4096)
    expect(bot.nodes.m.media).toHaveLength(5)
    expect(bot.nodes.m.link).toBeUndefined()
  })
  it('sanitises scalar settings', () => {
    const bot = sanitizeBot({ enabled: 'yes', testNumbers: ['+91 97402 32626', 'abc', '12'], restartKeywords: ['stop', 'Start', 'menu'], maxInvalid: 99, sessionTtlHours: 0, businessHours: { days: [9, 1, 1], start: '25:00', end: '18:30' }, handover: { pauseHours: 500, notify: 'owner_admins', keywords: ['STOP'] }, websiteBookingUrl: 'http://x' })
    expect(bot.enabled).toBe(false)
    expect(bot.testNumbers).toEqual(['919740232626'])
    expect(bot.restartKeywords).toEqual(['MENU'])
    expect(bot.maxInvalid).toBe(2)
    expect(bot.sessionTtlHours).toBe(24)
    expect(bot.businessHours).toEqual({ days: [1], start: '10:00', end: '18:30' })
    expect(bot.handover).toMatchObject({ pauseHours: 12, notify: 'owner_admins', keywords: DEFAULT_WA_BOT.handover.keywords })
    expect(bot.websiteBookingUrl).toBe('')
  })
  it('sanitises booking', () => {
    const bot = sanitizeBot({ nodes: { root: { kind: 'book_call', text: 't', booking: { label: '', durationMin: 1, route: { mode: 'weird', people: ['A', 'A', ''] } } } } })
    expect(bot.nodes.root.booking).toEqual({ label: 'Booking', durationMin: 30, route: { mode: 'owner', people: ['A'], role: '' } })
  })
})

describe('renderNode', () => {
  it('renders text and link with preview', () => {
    const nodes = { l: msg('l', { kind: 'link', text: 'See', link: { url: 'https://x.io', preview: true } }) }
    expect(renderNode(nodes.l, nodes)).toEqual([{ kind: 'text', body: 'See\nhttps://x.io', preview: true }])
  })
  it('renders one spec per media item then next', () => {
    const nodes: Record<string, BotNode> = {
      m: msg('m', { kind: 'media', text: 'Plans', next: 'root', media: [{ type: 'image', url: 'https://a/1.png', caption: 'one' }, { type: 'image', url: 'https://a/2.png', filename: 'two.png' }] }),
      root: msg('root', { kind: 'menu', children: ['m'] }),
    }
    const specs = renderNode(nodes.m, nodes)
    expect(specs.map(s => s.kind)).toEqual(['text', 'media', 'media', 'interactive'])
    expect(specs[1]).toEqual({ kind: 'media', media: { type: 'image', link: 'https://a/1.png', caption: 'one' } })
  })
  it('uses buttons for 1-3 children and a list for 4-10 with titles cut', () => {
    const nodes: Record<string, BotNode> = { root: msg('root', { children: ['a', 'b', 'c', 'd'] }) }
    for (const id of 'abcd') nodes[id] = msg(id, { title: `${id}`.repeat(30) })
    const list = renderNode(nodes.root, nodes)[0]
    expect(list).toMatchObject({ interactive: { type: 'list', button: 'Choose' } })
    expect(list.kind === 'interactive' && list.interactive.type === 'list' && list.interactive.rows[0].title).toHaveLength(24)
    nodes.root.children = ['a', 'b']
    const buttons = renderNode(nodes.root, nodes)[0]
    expect(buttons.kind === 'interactive' && buttons.interactive.type === 'button' && buttons.interactive.buttons[0].title).toHaveLength(20)
  })
  it('renders the opt-in as Yes/No buttons', () => {
    const [spec] = renderNode(DEFAULT_WA_BOT.nodes.optin, DEFAULT_WA_BOT.nodes)
    expect(spec).toMatchObject({ interactive: { type: 'button', buttons: [{ id: 'o:yes' }, { id: 'o:no' }] } })
  })
  it('survives a next loop', () => {
    const nodes = { a: msg('a', { next: 'b' }), b: msg('b', { next: 'a' }) }
    expect(renderNode(nodes.a, nodes)).toHaveLength(2)
  })
})
