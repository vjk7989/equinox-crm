import { describe, expect, it } from 'vitest'
import { BOT_LIMITS, DEFAULT_WA_BOT, renderNode, sanitizeBot, sanitizeBotWithWarnings, type BotNode, type BotSpec } from './waBotLib'

type Data = Record<string, unknown>
const node = (id: string, patch: Partial<BotNode> & Data = {}): BotNode => ({ id, kind: 'message', title: id, text: 't', ...patch })
const flow = (extra: Record<string, unknown>, children: string[] = Object.keys(extra).slice(0, 3), more: Data = {}) =>
  ({ rootId: 'root', nodes: { root: node('root', { kind: 'menu', children }), ...extra }, ...more })
const interactiveOf = (spec: BotSpec | undefined) => (spec?.kind === 'interactive' ? (spec.interactive as Data) : undefined)

describe('A3 edge: qualify branch', () => {
  it('a missing yes target drops the branch, warns, and the orphan no target is not kept', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'ghost', no: 'nope' } }), nope: node('nope') }, ['gate']))
    expect(bot.nodes.gate.branch).toBeUndefined()
    expect(bot.nodes.nope).toBeUndefined()
    expect(warnings).toContain('Step "gate": both the yes and no steps must exist.')
  })
  it('a qualify step with no branch at all is kept, warned, and renders nothing', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(flow({ gate: node('gate', { kind: 'qualify' }) }))
    expect(bot.nodes.gate).toMatchObject({ kind: 'qualify' })
    expect(bot.nodes.gate.branch).toBeUndefined()
    expect(warnings.some(w => w.includes('"gate"'))).toBe(true)
    expect(renderNode(bot.nodes.gate, bot.nodes)).toEqual([])
  })
  it('a branch that is not an object, or with invalid ids, is dropped', () => {
    for (const branch of ['yes', ['a', 'b'], { yes: 'A', no: 'b' }, { yes: '__proto__', no: 'b' }, { yes: 'b', no: 'constructor' }]) {
      const bot = sanitizeBot(flow({ gate: node('gate', { kind: 'qualify', branch: branch as never }), b: node('b') }, ['gate', 'b']))
      expect(bot.nodes.gate.branch, JSON.stringify(branch)).toBeUndefined()
    }
  })
  it('branch on a non-qualify step is dropped', () => {
    const bot = sanitizeBot(flow({ m: node('m', { branch: { yes: 'root', no: 'root' } }) }))
    expect(bot.nodes.m.branch).toBeUndefined()
  })
  it('a self-referencing qualify step does not hang the sanitiser or the renderer', () => {
    const bot = sanitizeBot(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'gate', no: 'gate' } }) }, ['gate']))
    expect(bot.nodes.gate).toBeDefined()
    expect(renderNode(bot.nodes.gate, bot.nodes)).toEqual([])
  })
  // BUG waBotLib.ts:232: a branch that points at the gate itself is accepted silently; at run time waBot.ts:82 bounces it to root after 3 hops,
  // so the lead lands on the main menu with no hint to the admin. Fix: also require `branch.yes !== id && branch.no !== id`, else warn.
  it('a self-referencing qualify branch raises a warning', () => {
    const { warnings } = sanitizeBotWithWarnings(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'gate', no: 'root' } }) }, ['gate']))
    expect(warnings.some(w => w.includes('"gate"'))).toBe(true)
  })
})

describe('A3 edge: reachability', () => {
  it('the cycle qualify → yes → root terminates and keeps both branches', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'root', no: 'nope' } }), nope: node('nope', { next: 'gate' }) }, ['gate']))
    expect(Object.keys(bot.nodes).sort()).toEqual(['gate', 'nope', 'root'])
    expect(bot.nodes.gate.branch).toEqual({ yes: 'root', no: 'nope' })
    expect(warnings).toEqual([])
  })
  it('a branch-only target (not a child) is reachable', () => {
    const bot = sanitizeBot(flow({ gate: node('gate', { kind: 'qualify', branch: { yes: 'y', no: 'n' } }), y: node('y'), n: node('n', { children: ['deep'] }), deep: node('deep') }, ['gate']))
    for (const id of ['y', 'n', 'deep']) expect(bot.nodes[id], id).toBeDefined()
  })
  it('an unlisted link is kept only when booking is exactly true', () => {
    const link = (booking: unknown) => ({ id: 'x', kind: 'link', title: 'X', text: 't', link: { url: '', preview: false, booking, cta: 'Pick' } })
    expect(sanitizeBot(flow({ m: node('m'), reschedule: link(true) }, ['m'])).nodes.reschedule).toBeDefined()
    for (const booking of [false, 'true', 1, undefined]) {
      expect(sanitizeBot(flow({ m: node('m'), reschedule: link(booking) }, ['m'])).nodes.reschedule, String(booking)).toBeUndefined()
    }
  })
  it('an unlisted non-booking link with a real url is dropped', () => {
    const { bot, warnings } = sanitizeBotWithWarnings(flow({ m: node('m'), orphan: node('orphan', { kind: 'link', link: { url: 'https://x.test', preview: true, cta: 'Go' } }) }, ['m']))
    expect(bot.nodes.orphan).toBeUndefined()
    expect(warnings).toContain('Dropped step "orphan": it cannot be reached from the start.')
  })
  it('steps reached only through an unlisted booking link survive too', () => {
    const bot = sanitizeBot(flow({ m: node('m'), reschedule: node('reschedule', { kind: 'link', link: { url: '', preview: false, booking: true }, next: 'after' }), after: node('after') }, ['m']))
    expect(bot.nodes.after).toBeDefined()
  })
})

describe('A3 edge: unknown fields and limits', () => {
  it('unknown node, link, branch, brand and qualify fields are dropped', () => {
    const bot = sanitizeBot({
      ...flow({
        l: { ...node('l', { kind: 'link' }), evil: 1, link: { url: 'https://x.test', preview: true, cta: 'Go', booking: true, extra: 'x' } },
        gate: { ...node('gate', { kind: 'qualify' }), branch: { yes: 'root', no: 'l', maybe: 'l' } },
      }, ['l', 'gate']),
      brand: { footer: 'K-RERA: 1', centre: { name: 'C', address: 'A', latitude: 1, longitude: 2, zoom: 9 }, colour: 'red' },
      qualify: { bands: ['hot'], visitDone: false, score: 50 },
      junk: true,
    })
    expect(bot.nodes.l).not.toHaveProperty('evil')
    expect(bot.nodes.l.link).toEqual({ url: 'https://x.test', preview: true, cta: 'Go', booking: true })
    expect(bot.nodes.gate.branch).toEqual({ yes: 'root', no: 'l' })
    expect(bot.brand).toEqual({ footer: 'K-RERA: 1', centre: { name: 'C', address: 'A', latitude: 1, longitude: 2 } })
    expect(bot.qualify).toEqual({ bands: ['hot'], visitDone: false })
    expect(bot).not.toHaveProperty('junk')
  })
  it('cta over 20 and section over 24 are cut to the limit', () => {
    const bot = sanitizeBot(flow({ l: node('l', { kind: 'link', section: 's'.repeat(30), link: { url: 'https://x.test', preview: true, cta: 'c'.repeat(25) } }) }))
    expect(bot.nodes.l.link?.cta).toBe('c'.repeat(20))
    expect(bot.nodes.l.section).toBe('s'.repeat(24))
  })
  it('a javascript: or http link url is cleared, and a non-booking link with no url loses the link (and its cta)', () => {
    for (const url of ['javascript:alert(1)', 'http://x.test', '', 'https://x .test']) {
      const bot = sanitizeBot(flow({ l: node('l', { kind: 'link', link: { url, preview: true, cta: 'Go' } }) }))
      expect(bot.nodes.l.link, url).toBeUndefined()
    }
  })
})

describe('A3 edge: brand', () => {
  it('a 60-character footer is kept, 61 is cut to 60, whitespace is trimmed', () => {
    expect(sanitizeBot({ brand: { footer: 'f'.repeat(60) } }).brand.footer).toBe('f'.repeat(60))
    expect(sanitizeBot({ brand: { footer: 'f'.repeat(61) } }).brand.footer).toBe('f'.repeat(60))
    expect(sanitizeBot({ brand: { footer: '  K-RERA: 1  ' } }).brand.footer).toBe('K-RERA: 1')
  })
  it('a non-string footer or missing brand gives an empty footer and the default centre', () => {
    for (const brand of [undefined, null, 'x', { footer: 42 }, { footer: ['a'] }]) {
      const bot = sanitizeBot({ brand })
      expect(bot.brand.footer).toBe('')
      expect(bot.brand.centre).toEqual(DEFAULT_WA_BOT.brand.centre)
    }
  })
  it.each([
    ['strings', '12.9', '77.6'],
    ['NaN', Number.NaN, Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
    ['out of range', 90.0001, 180.5],
    ['null', null, null],
    ['objects', {}, []],
  ])('centre coordinates as %s fall back to the defaults', (_name, latitude, longitude) => {
    const centre = sanitizeBot({ brand: { centre: { latitude, longitude } } }).brand.centre
    expect(centre.latitude).toBe(DEFAULT_WA_BOT.brand.centre.latitude)
    expect(centre.longitude).toBe(DEFAULT_WA_BOT.brand.centre.longitude)
  })
  it('zero, negative and limit coordinates are kept', () => {
    expect(sanitizeBot({ brand: { centre: { latitude: 0, longitude: 0 } } }).brand.centre).toMatchObject({ latitude: 0, longitude: 0 })
    expect(sanitizeBot({ brand: { centre: { latitude: -90, longitude: -180 } } }).brand.centre).toMatchObject({ latitude: -90, longitude: -180 })
    expect(sanitizeBot({ brand: { centre: { latitude: 90, longitude: 180 } } }).brand.centre).toMatchObject({ latitude: 90, longitude: 180 })
  })
})

describe('A3 edge: qualify settings', () => {
  it('invalid bands are dropped and duplicates collapse', () => {
    expect(sanitizeBot({ qualify: { bands: ['hot', 'HOT', 'lukewarm', 1, null, 'warm', 'hot', 'cold', 'warm'] } }).qualify.bands).toEqual(['hot', 'warm', 'cold'])
  })
  it('a non-array bands value gives the default; an empty array stays empty', () => {
    expect(sanitizeBot({ qualify: { bands: 'hot' } }).qualify.bands).toEqual(['hot'])
    expect(sanitizeBot({ qualify: { bands: [] } }).qualify.bands).toEqual([])
    expect(sanitizeBot({ qualify: { bands: ['x'] } }).qualify.bands).toEqual([])
  })
  it('visitDone accepts only booleans', () => {
    expect(sanitizeBot({ qualify: { visitDone: false } }).qualify.visitDone).toBe(false)
    expect(sanitizeBot({ qualify: { visitDone: 'false' } }).qualify.visitDone).toBe(true)
    expect(sanitizeBot({ qualify: { visitDone: 0 } }).qualify.visitDone).toBe(true)
  })
  // BUG waBotLib.ts:288: without an array, `bands` is DEFAULT_WA_BOT.qualify.bands itself, so any caller that edits the sanitised
  // settings (the settings editor shares this sanitiser) rewrites the default for every later sanitize. Fix: `[...defaults.qualify.bands]`.
  it('a sanitised result does not share the default bands array', () => {
    const bot = sanitizeBot({})
    const before = [...DEFAULT_WA_BOT.qualify.bands]
    try {
      expect(bot.qualify.bands).not.toBe(DEFAULT_WA_BOT.qualify.bands)
    } finally {
      DEFAULT_WA_BOT.qualify.bands.splice(0, Infinity, ...before)
    }
  })
  // Same aliasing, pre-existing (not A3): waBotLib.ts:260 businessHours.days, :74 `words` fallback (restartKeywords, handover.keywords),
  // :283 callSlots. Fix: return copies of the defaults (structuredClone once at the top of sanitizeBotWithWarnings).
  it('pre-existing: no array of the sanitised result aliases DEFAULT_WA_BOT', () => {
    const bot = sanitizeBot({})
    expect(bot.businessHours.days).not.toBe(DEFAULT_WA_BOT.businessHours.days)
    expect(bot.restartKeywords).not.toBe(DEFAULT_WA_BOT.restartKeywords)
    expect(bot.handover.keywords).not.toBe(DEFAULT_WA_BOT.handover.keywords)
  })
})

describe('A3 edge: default tree', () => {
  it('is stable through sanitize, and sanitize is idempotent', () => {
    const once = sanitizeBot(DEFAULT_WA_BOT)
    expect(once).toEqual(DEFAULT_WA_BOT)
    expect(sanitizeBot(once)).toEqual(once)
    expect(sanitizeBot(JSON.parse(JSON.stringify(DEFAULT_WA_BOT)))).toEqual(DEFAULT_WA_BOT)
  })
  it('sanitize is idempotent on a messy input too', () => {
    const messy = { ...flow({ a: node('a', { title: ' '.repeat(3) + 'A'.repeat(40), section: 'x'.repeat(40) }), gate: node('gate', { kind: 'qualify', branch: { yes: 'a', no: 'ghost' } }) }, ['a', 'gate', 'ghost']), brand: { footer: 'f'.repeat(80) } }
    const once = sanitizeBot(messy)
    expect(sanitizeBot(once)).toEqual(once)
  })
  it('every rendered message of the default tree fits the Meta limits', () => {
    const bot = sanitizeBot(DEFAULT_WA_BOT)
    for (const entry of Object.values(bot.nodes)) {
      for (const spec of renderNode(entry, bot.nodes, new Set(), 'K'.repeat(60))) {
        const ui = interactiveOf(spec)
        if (!ui) continue
        expect((ui.body as string).length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.interactiveText)
        expect(((ui.header as string) ?? '').length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.header)
        expect((ui.footer as string).length, entry.id).toBeLessThanOrEqual(60)
        if (ui.type === 'list') {
          const rows = ui.rows as { title: string; description?: string }[]
          expect(rows.length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.children)
          expect((ui.button as string).length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.buttonTitle)
          expect(((ui.section as string) ?? '').length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.rowTitle)
          for (const row of rows) {
            expect(row.title.length, `${entry.id}/${row.title}`).toBeLessThanOrEqual(BOT_LIMITS.rowTitle)
            expect((row.description ?? '').length, `${entry.id}/${row.title}`).toBeLessThanOrEqual(BOT_LIMITS.description)
          }
        }
        if (ui.type === 'button') {
          const buttons = ui.buttons as { title: string }[]
          expect(buttons.length, entry.id).toBeLessThanOrEqual(BOT_LIMITS.buttons)
          for (const button of buttons) expect(button.title.length, `${entry.id}/${button.title}`).toBeLessThanOrEqual(BOT_LIMITS.buttonTitle)
        }
        if (ui.type === 'cta_url') expect(((ui.cta as { label: string }).label).length, entry.id).toBeLessThanOrEqual(20)
      }
    }
  })
  it('reschedule and visit are booking links with a cta and no listed parent for reschedule', () => {
    const bot = sanitizeBot(DEFAULT_WA_BOT)
    expect(bot.nodes.reschedule.link).toMatchObject({ booking: true, cta: 'Pick a new time' })
    expect(bot.nodes.visit.link).toMatchObject({ booking: true, cta: 'Book your tour' })
    expect(Object.values(bot.nodes).some(entry => entry.children?.includes('reschedule'))).toBe(false)
  })
})

describe('A3 edge: renderNode footer', () => {
  const nodes: Record<string, BotNode> = {
    menu3: node('menu3', { kind: 'menu', children: ['a', 'b'] }),
    menu4: node('menu4', { kind: 'menu', section: 'Sec', children: ['a', 'b', 'c', 'd'] }),
    opt: node('opt', { kind: 'optin' }),
    cta: node('cta', { kind: 'link', link: { url: 'https://x.test', preview: false, cta: 'Go' } }),
    txt: node('txt', { next: 'cta' }),
    med: node('med', { kind: 'media', media: [{ type: 'image', url: 'https://x.test/a.png' }] }),
    a: node('a'), b: node('b'), c: node('c'), d: node('d'),
  }
  it('every interactive type gets the footer; text and media do not', () => {
    for (const id of ['menu3', 'menu4', 'opt', 'cta']) {
      const specs = renderNode(nodes[id], nodes, new Set(), 'K-RERA: 1')
      expect(interactiveOf(specs[0])?.footer, id).toBe('K-RERA: 1')
    }
    const chained = renderNode(nodes.txt, nodes, new Set(), 'K-RERA: 1')
    expect(chained[0]).toEqual({ kind: 'text', body: 't' })
    expect(interactiveOf(chained[1])?.footer).toBe('K-RERA: 1')
    for (const spec of renderNode(nodes.med, nodes, new Set(), 'K-RERA: 1')) expect(spec).not.toHaveProperty('interactive')
  })
  it('an empty or omitted footer adds no footer key', () => {
    for (const id of ['menu3', 'menu4', 'opt', 'cta']) {
      expect(interactiveOf(renderNode(nodes[id], nodes, new Set(), '')[0]), id).not.toHaveProperty('footer')
      expect(interactiveOf(renderNode(nodes[id], nodes)[0]), id).not.toHaveProperty('footer')
    }
  })
  it('a footer over 60 is cut to 60', () => {
    expect(interactiveOf(renderNode(nodes.cta, nodes, new Set(), 'f'.repeat(61))[0])?.footer).toBe('f'.repeat(60))
  })
  it('a list carries its section; a list without one has no section key', () => {
    expect(interactiveOf(renderNode(nodes.menu4, nodes)[0])).toMatchObject({ type: 'list', section: 'Sec' })
    const bare = { ...nodes.menu4, section: undefined }
    expect(interactiveOf(renderNode(bare, nodes)[0])).not.toHaveProperty('section')
  })
})

describe('A3 edge: link with cta', () => {
  it('a cta with an empty url (booking link before the token) renders plain text, never a cta_url with an empty url', () => {
    const target = node('v', { kind: 'link', text: 'Choose a time', link: { url: '', preview: false, booking: true, cta: 'Book your tour' } })
    expect(renderNode(target, { v: target })).toEqual([{ kind: 'text', body: 'Choose a time' }])
  })
  it('the sanitised default visit node also renders text until a url is filled in', () => {
    const bot = sanitizeBot(DEFAULT_WA_BOT)
    const specs = renderNode(bot.nodes.visit, bot.nodes, new Set(), 'K')
    expect(specs.every(spec => spec.kind === 'text')).toBe(true)
    const filled = { ...bot.nodes.visit, link: { ...bot.nodes.visit.link!, url: 'https://x.test/?book=1&lt=abc' } }
    expect(interactiveOf(renderNode(filled, bot.nodes, new Set(), 'K')[0])).toMatchObject({ type: 'cta_url', cta: { label: 'Book your tour', url: 'https://x.test/?book=1&lt=abc' }, footer: 'K' })
  })
  it('a cta link with an empty text uses the title as body', () => {
    const target = node('v', { kind: 'link', title: 'Tour', text: '', link: { url: 'https://x.test', preview: false, cta: 'Go' } })
    expect(interactiveOf(renderNode(target, { v: target })[0])).toMatchObject({ body: 'Tour' })
  })
  // BUG waBotLib.ts:320-327: the cta_url branch skips the media loop, so adding a cta to a media node (e.g. the brochure PDF + flipbook)
  // silently stops the PDF from being sent. Fix: push `target.media` specs after the cta_url spec too (move the media loop out of the else).
  it('a media node with a cta link still sends its media', () => {
    const target = node('b', { kind: 'media', link: { url: 'https://x.test/flip', preview: true, cta: 'Open flipbook' }, media: [{ type: 'document', url: 'https://x.test/book.pdf', filename: 'book.pdf' }] })
    const specs = renderNode(target, { b: target })
    expect(specs.some(spec => spec.kind === 'media')).toBe(true)
  })
})

describe('safety: prototype keys as node ids', () => {
  it('__proto__, constructor and prototype ids are dropped with a warning and nothing is polluted', () => {
    const raw = JSON.parse('{"rootId":"root","nodes":{"root":{"kind":"menu","text":"x","children":["constructor","__proto__","prototype","a"]},"__proto__":{"kind":"message","text":"p","polluted":true},"constructor":{"kind":"message","text":"c"},"prototype":{"kind":"message","text":"q"},"a":{"kind":"message","text":"a"}}}')
    const { bot, warnings } = sanitizeBotWithWarnings(raw)
    expect(Object.keys(bot.nodes).sort()).toEqual(['a', 'root'])
    expect(bot.nodes.root.children).toEqual(['a'])
    expect(Object.prototype.hasOwnProperty.call(bot.nodes, 'constructor')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(bot.nodes, '__proto__')).toBe(false)
    expect(({} as Data).polluted).toBeUndefined()
    expect(warnings.filter(w => w.startsWith('Dropped a step with an invalid id'))).toHaveLength(3)
  })
  it('prototype keys as rootId, optIn node, next and branch targets are rejected', () => {
    const raw = JSON.parse('{"rootId":"constructor","optIn":{"nodeId":"__proto__"},"nodes":{"root":{"kind":"menu","text":"x","children":["gate"],"next":"constructor"},"gate":{"kind":"qualify","branch":{"yes":"__proto__","no":"prototype"}}}}')
    const bot = sanitizeBot(raw)
    expect(bot.rootId).toBe('root')
    expect(bot.optIn.nodeId).toBe('optin')
    expect(bot.nodes.root?.next).toBeUndefined()
    expect(bot.nodes.gate?.branch).toBeUndefined()
  })
  it('renderNode on a sanitised tree never reads inherited properties as children', () => {
    const bot = sanitizeBot(JSON.parse('{"rootId":"root","nodes":{"root":{"kind":"menu","text":"x","children":["tostring","valueof","a"]},"a":{"kind":"message","text":"a"}}}'))
    const specs = renderNode(bot.nodes.root, bot.nodes)
    expect(bot.nodes.root.children).toEqual(['a'])
    expect((interactiveOf(specs[0])?.buttons as { id: string }[]).map(button => button.id)).toEqual(['n:a'])
  })
})
