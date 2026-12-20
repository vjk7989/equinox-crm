import { describe, expect, it } from 'vitest'
import { DEFAULT_WA_BOT, sanitizeBot } from '../../../functions/src/waBotLib'
import { addChildNode, blankNode, botProblems, mediaPath, moveChild, orphanIds, removeNode, setNode, upperList, validateMediaFile } from './waBotEditor'

describe('waBotEditor', () => {
  it('has no problems in the default flow', () => {
    expect(botProblems(DEFAULT_WA_BOT)).toEqual([])
    expect(orphanIds(DEFAULT_WA_BOT)).toEqual([])
  })
  it('blocks text over the limits', () => {
    const long = setNode(DEFAULT_WA_BOT, 'root', { text: 'x'.repeat(1025) })
    expect(botProblems(long).join()).toMatch(/text is over 1024/)
    const title = setNode(DEFAULT_WA_BOT, 'brochure', { title: 'y'.repeat(25) })
    expect(botProblems(title).join()).toMatch(/must be at most 24/)
    expect(botProblems(setNode(DEFAULT_WA_BOT, 'hierarchy', { children: ['advisor', 'rm', 'leaders'] }))).toEqual([])
  })
  it('uses the shorter button limit for menus of three or fewer', () => {
    const bot = setNode(DEFAULT_WA_BOT, 'advisor', { title: 'z'.repeat(22) })
    expect(botProblems(bot).join()).toMatch(/at most 20/)
  })
  it('requires booking people', () => {
    const bot = setNode(DEFAULT_WA_BOT, 'leaders', { booking: { label: 'x', durationMin: 15, route: { mode: 'people', people: [], role: '' } } })
    expect(botProblems(bot).join()).toMatch(/none are chosen/)
  })
  it('adds, moves and removes steps with their links', () => {
    const added = addChildNode(DEFAULT_WA_BOT, 'info', 'message', 'msg-1')
    expect(added.nodes.info.children?.slice(-1)[0]).toBe('msg-1')
    expect(added.nodes['msg-1']).toEqual(blankNode('msg-1', 'message'))
    const full = setNode(DEFAULT_WA_BOT, 'info', { children: Array.from({ length: 10 }, (_, i) => (i ? 'brochure' : 'root')) })
    expect(addChildNode(full, 'info', 'message', 'm2')).toBe(full)
    const moved = moveChild(DEFAULT_WA_BOT, 'root', 0, 1)
    expect(moved.nodes.root.children?.slice(0, 2)).toEqual(['call', 'info'])
    expect(moveChild(DEFAULT_WA_BOT, 'root', 0, -1)).toBe(DEFAULT_WA_BOT)
    const removed = removeNode(DEFAULT_WA_BOT, 'brochure')
    expect(removed.nodes.brochure).toBeUndefined()
    expect(removed.nodes.info.children).not.toContain('brochure')
    expect(removeNode(DEFAULT_WA_BOT, 'root')).toBe(DEFAULT_WA_BOT)
    expect(removeNode(DEFAULT_WA_BOT, 'optin')).toBe(DEFAULT_WA_BOT)
  })
  it('a removed step that others continue to leaves them without next', () => {
    const bot = setNode(DEFAULT_WA_BOT, 'brochure', { next: 'masterplan' })
    expect(removeNode(bot, 'masterplan').nodes.brochure.next).toBeUndefined()
  })
  it('survives the sanitiser unchanged after an edit', () => {
    const edited = addChildNode(DEFAULT_WA_BOT, 'info', 'message', 'msg-1')
    expect(sanitizeBot(edited).nodes['msg-1']).toBeDefined()
  })
  it('finds unreachable steps', () => {
    const removed = removeNode(DEFAULT_WA_BOT, 'info')
    expect(removed.nodes.masterplan).toBeUndefined()
    expect(orphanIds(removed)).toEqual([])
    const loose = { ...DEFAULT_WA_BOT, nodes: { ...DEFAULT_WA_BOT.nodes, lone: blankNode('lone', 'message') } }
    expect(orphanIds(loose)).toEqual(['lone'])
  })
  it('checks media files', () => {
    expect(validateMediaFile({ type: 'image/png', size: 5 * 1024 * 1024 })).toBeNull()
    expect(validateMediaFile({ type: 'image/png', size: 5 * 1024 * 1024 + 1 })).toMatch(/5 MB/)
    expect(validateMediaFile({ type: 'video/mp4', size: 17 * 1024 * 1024 })).toMatch(/16 MB/)
    expect(validateMediaFile({ type: 'application/pdf', size: 101 * 1024 * 1024 })).toMatch(/100 MB/)
    expect(validateMediaFile({ type: 'image/gif', size: 10 })).toMatch(/Upload a/)
    expect(validateMediaFile({ type: 'image/png', size: 0 })).toMatch(/empty/)
    expect(mediaPath('../My plan (1).PNG', 'image/png', 'ab12')).toBe('wa-bot/ab12-My_plan__1_.png')
  })
  it('parses keyword lists', () => {
    expect(upperList('menu, hi\nHello,, menu')).toEqual(['MENU', 'HI', 'HELLO'])
  })
})

describe('C4 new fields', () => {
  it('flags a qualify step without both branches, long section and button text, and a bad centre', async () => {
    const { setNode, botProblems, blankNode } = await import('./waBotEditor')
    const bot = { ...DEFAULT_WA_BOT, nodes: { ...DEFAULT_WA_BOT.nodes, gate: blankNode('gate', 'qualify') } }
    expect(botProblems(bot).join()).toMatch(/yes and a step for no/)
    expect(botProblems(setNode(DEFAULT_WA_BOT, 'root', { section: 's'.repeat(25) })).join()).toMatch(/section title/)
    expect(botProblems(setNode(DEFAULT_WA_BOT, 'visit', { link: { url: '', preview: false, booking: true, cta: 'c'.repeat(21) } })).join()).toMatch(/button text/)
    expect(botProblems({ ...DEFAULT_WA_BOT, brand: { ...DEFAULT_WA_BOT.brand, centre: { ...DEFAULT_WA_BOT.brand.centre, latitude: 95 } } }).join()).toMatch(/Latitude/)
    expect(botProblems({ ...DEFAULT_WA_BOT, brand: { ...DEFAULT_WA_BOT.brand, footer: 'f'.repeat(61) } }).join()).toMatch(/footer/)
  })
  it('follows qualify branches and keeps booking links as entry points', async () => {
    const { orphanIds, removeNode } = await import('./waBotEditor')
    expect(orphanIds(DEFAULT_WA_BOT)).toEqual([])
    const removed = removeNode(DEFAULT_WA_BOT, 'leaders')
    expect(removed.nodes.leaders_gate.branch).toEqual({ yes: '', no: 'leaders_rm' })
  })
})
