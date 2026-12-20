import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// C4 edge cases: botProblems limits, qualify steps, orphanIds / removeNode, the phone preview (static markup, no jsdom) and the .wabot-* CSS.
// sheetOpen makes every useState(false) start true, which opens the list bottom sheet (Bubble's only boolean state for non-media steps).
let sheetOpen = false
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useState: (initial: unknown) => (sheetOpen && initial === false ? [true, () => undefined] : actual.useState(initial)) }
})
vi.mock('firebase/storage', () => ({ ref: vi.fn(), getDownloadURL: vi.fn(), uploadBytes: vi.fn() }))
vi.mock('../../firebase', () => ({ db: {}, storage: {} }))

const { DEFAULT_WA_BOT, sanitizeBot } = await import('../../../functions/src/waBotLib')
const { botProblems, orphanIds, removeNode, setNode } = await import('./waBotEditor')
const { WhatsAppBotSection } = await import('./WhatsAppBotSection')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')

type Bot = typeof DEFAULT_WA_BOT
type Node = Bot['nodes'][string]
const bot = (): Bot => structuredClone(DEFAULT_WA_BOT)
const withNode = (id: string, changes: Partial<Node>, base: Bot = bot()) => setNode(base, id, changes)
const centre = (changes: Partial<Bot['brand']['centre']>, base: Bot = bot()): Bot => ({ ...base, brand: { ...base.brand, centre: { ...base.brand.centre, ...changes } } })
const has = (problems: string[], part: string) => problems.some(problem => problem.includes(part))

function render(waBot: Bot, open = false): string {
  sheetOpen = open
  try {
    return renderToStaticMarkup(createElement(WhatsAppBotSection, { settings: { ...DEFAULT_CRM_SETTINGS, waBot }, save: vi.fn(), notify: vi.fn(), roles: [], isAdmin: true }))
  } finally {
    sheetOpen = false
  }
}
// The phone markup only: it ends where the next settings block (an <h3>) starts.
const phone = (markup: string) => {
  const start = markup.indexOf('wabot-phone')
  const end = markup.indexOf('<h3>', start)
  return markup.slice(start, end < 0 ? undefined : end)
}
// A bot whose start step is the given node, so the preview shows it.
const startAt = (node: Node, base: Bot = bot()): Bot => ({ ...base, rootId: node.id, nodes: { ...base.nodes, [node.id]: node } })

describe('botProblems limits', () => {
  it('the default bot has no problems (baseline for the cases below)', () => {
    expect(botProblems(bot())).toEqual([])
  })
  it('section title: 24 is fine, 25 is reported', () => {
    expect(has(botProblems(withNode('root', { section: 's'.repeat(24) })), 'section title')).toBe(false)
    expect(has(botProblems(withNode('root', { section: 's'.repeat(25) })), 'section title is over 24')).toBe(true)
  })
  it('section title in Kannada counts characters the same way (24 fine, 25 reported)', () => {
    expect(has(botProblems(withNode('root', { section: 'ಕ'.repeat(24) })), 'section title')).toBe(false)
    expect(has(botProblems(withNode('root', { section: 'ಕ'.repeat(25) })), 'section title')).toBe(true)
  })
  it('CTA label: 20 is fine, 21 is reported', () => {
    const cta = (label: string) => withNode('visit', { link: { url: '', preview: false, booking: true, cta: label } })
    expect(has(botProblems(cta('c'.repeat(20))), 'button text')).toBe(false)
    expect(has(botProblems(cta('c'.repeat(21))), 'button text is over 20')).toBe(true)
  })
  it('footer: 60 is fine, 61 is reported; empty is fine', () => {
    const footer = (value: string) => ({ ...bot(), brand: { ...bot().brand, footer: value } })
    expect(has(botProblems(footer('f'.repeat(60))), 'footer')).toBe(false)
    expect(has(botProblems(footer('f'.repeat(61))), 'footer line is over 60')).toBe(true)
    expect(has(botProblems(footer('')), 'footer')).toBe(false)
  })
  it.each([90, -90, 0])('latitude %d is fine', latitude => {
    expect(has(botProblems(centre({ latitude })), 'Latitude')).toBe(false)
  })
  it.each([90.0001, -90.0001, Number.NaN, Number.POSITIVE_INFINITY])('latitude %d is reported', latitude => {
    expect(has(botProblems(centre({ latitude })), 'Latitude must be between -90 and 90')).toBe(true)
  })
  it.each([180, -180])('longitude %d is fine', longitude => {
    expect(has(botProblems(centre({ longitude })), 'Longitude')).toBe(false)
  })
  it.each([180.0001, -180.0001, Number.NaN])('longitude %d is reported', longitude => {
    expect(has(botProblems(centre({ longitude })), 'Longitude must be between -180 and 180')).toBe(true)
  })
  it('a blank-string coordinate (as an input would leave it) is reported, not read as 0', () => {
    expect(has(botProblems(centre({ latitude: '' as unknown as number })), 'Latitude')).toBe(true)
    expect(has(botProblems(centre({ longitude: ' ' as unknown as number })), 'Longitude')).toBe(true)
  })
  it('the editor limits match what the sanitiser keeps (in range kept, out of range replaced)', () => {
    expect(sanitizeBot(centre({ latitude: -90, longitude: 180 })).brand.centre).toMatchObject({ latitude: -90, longitude: 180 })
    expect(sanitizeBot(centre({ latitude: 90.0001 })).brand.centre.latitude).toBe(DEFAULT_WA_BOT.brand.centre.latitude)
  })
})

describe('qualify steps', () => {
  it('a qualify step with no branch, or a missing yes or no, is reported', () => {
    const msg = 'needs a step for yes and a step for no'
    expect(has(botProblems(withNode('leaders_gate', { branch: undefined })), msg)).toBe(true)
    expect(has(botProblems(withNode('leaders_gate', { branch: { yes: 'leaders', no: '' } })), msg)).toBe(true)
    expect(has(botProblems(withNode('leaders_gate', { branch: { yes: '', no: 'leaders_rm' } })), msg)).toBe(true)
    expect(has(botProblems(withNode('leaders_gate', { branch: { yes: 'gone', no: 'leaders_rm' } })), msg)).toBe(true)
    expect(has(botProblems(withNode('leaders_gate', { branch: { yes: 'constructor', no: 'leaders_rm' } })), msg)).toBe(true)
  })
  // BUG waBotEditor.ts:50: a qualify step whose yes or no is itself passes botProblems, but the sanitiser drops that branch on save
  // (functions/src/waBotLib.ts:233) and the engine then sends the customer to the start menu. Fix: also push the problem when
  // node.branch.yes === node.id || node.branch.no === node.id ("... and differ from this step").
  it('a qualify step that points at itself is reported', () => {
    expect(sanitizeBot(withNode('leaders_gate', { branch: { yes: 'leaders_gate', no: 'leaders_rm' } })).nodes.leaders_gate.branch).toBeUndefined()
    expect(has(botProblems(withNode('leaders_gate', { branch: { yes: 'leaders_gate', no: 'leaders_rm' } })), 'leaders')).toBe(true)
  })
})

describe('orphanIds', () => {
  it('follows qualify branches: yes and no steps are linked', () => {
    expect(orphanIds(bot())).not.toContain('leaders')
    expect(orphanIds(bot())).not.toContain('leaders_rm')
  })
  it('a qualify step without its branch leaves its targets orphaned', () => {
    const ids = orphanIds(withNode('leaders_gate', { branch: undefined }))
    expect(ids).toEqual(expect.arrayContaining(['leaders', 'leaders_rm']))
  })
  it('booking links are entry points, and so are steps after them', () => {
    expect(orphanIds(bot())).not.toContain('reschedule')
    const base = withNode('reschedule', { next: 'extra' })
    base.nodes.extra = { id: 'extra', kind: 'message', title: 'Extra', text: 'After reschedule' }
    expect(orphanIds(base)).not.toContain('extra')
  })
  it('a plain link nothing points to is an orphan; turning booking off orphans it too', () => {
    expect(orphanIds(withNode('reschedule', { link: { url: 'https://x.test/', preview: false } }))).toContain('reschedule')
  })
  it('matches what the sanitiser keeps for the default bot', () => {
    const kept = Object.keys(sanitizeBot(bot()).nodes)
    expect(orphanIds(bot()).filter(id => kept.includes(id))).toEqual([])
  })
})

describe('removeNode', () => {
  it('clears a qualify branch that points at the removed step', () => {
    const next = removeNode(bot(), 'leaders')
    expect(next.nodes.leaders).toBeUndefined()
    for (const node of Object.values(next.nodes)) {
      expect([node.branch?.yes, node.branch?.no, node.next, ...(node.children ?? [])]).not.toContain('leaders')
    }
  })
  // BUG waBotEditor.ts:126: removing the yes step drops the whole branch, so the untouched no step (leaders_rm) becomes an orphan and is
  // deleted too. Fix: keep the branch and blank only the removed side, e.g. branch: { yes: branch.yes === id ? '' : branch.yes, no: ... };
  // botProblems then asks the admin to pick a new yes step.
  it('keeps the other side of the branch (removing yes does not delete the no step)', () => {
    const next = removeNode(bot(), 'leaders')
    expect(next.nodes.leaders_rm).toBeDefined()
    expect(next.nodes.leaders_gate.branch?.no).toBe('leaders_rm')
  })
  it('clears a next link to the removed step', () => {
    const base = withNode('advisor', { next: 'rm' })
    const next = removeNode(base, 'rm')
    expect(next.nodes.advisor.next).toBeUndefined()
  })
  it('the start step and the opt-in step cannot be removed; an unknown id is a no-op', () => {
    const base = bot()
    expect(removeNode(base, base.rootId)).toBe(base)
    expect(removeNode(base, base.optIn.nodeId)).toBe(base)
    expect(removeNode(base, 'nope')).toBe(base)
    expect(removeNode(base, '__proto__')).toBe(base)
  })
})

describe('phone preview (static markup)', () => {
  it('shows the WhatsApp header bar and the list button closed by default', () => {
    const html = phone(render(bot()))
    expect(html).toContain('Sterlitee Regal Park')
    expect(html).toContain('Business account')
    expect(html).toContain('Explore options')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('wabot-sheet')
  })
  it('the open list bottom sheet shows the section title and every row with its description', () => {
    const html = phone(render(withNode('root', { section: 'Pick one' }), true))
    const sheet = html.slice(html.indexOf('wabot-sheet'))
    expect(html).toContain('aria-expanded="true"')
    expect(sheet).toContain('<b>Pick one</b>')
    for (const id of DEFAULT_WA_BOT.nodes.root.children ?? []) {
      const node = DEFAULT_WA_BOT.nodes[id]
      expect(sheet).toContain(node.title)
      if (node.description) expect(sheet).toContain(node.description)
    }
  })
  it('a list with no section title falls back to the step title in the sheet', () => {
    const html = phone(render(withNode('root', { section: undefined, title: 'Main menu' }), true))
    expect(html.slice(html.indexOf('wabot-sheet'))).toContain('<b>Main menu</b>')
  })
  it('a cta_url step shows the CTA label with a link icon', () => {
    const node: Node = { id: 'go', kind: 'link', title: 'Go', text: 'Open the page', link: { url: 'https://x.test/', preview: false, cta: 'Open page' } }
    const html = phone(render(startAt(node)))
    expect(html).toMatch(/lucide-external-link[^>]*>.*?<\/svg>Open page/)
  })
  // BUG WhatsAppBotSection.tsx:69: a booking link step has link.url '' (filled with the token at send time, waBot.ts:87), so renderNode
  // takes the plain-text branch (waBotLib.ts:321) and the preview of "Book a private tour" shows no CTA button. Fix: in Phone, render
  // booking nodes with link.url = bot.websiteBookingUrl (or a placeholder) before calling renderNode.
  it('a booking link step (url filled at send time) still previews its CTA button', () => {
    const html = phone(render({ ...bot(), rootId: 'visit' }))
    expect(html).toContain('Book your tour')
    expect(html).toContain('lucide-external-link')
  })
  it('reply buttons show a reply arrow and the grey footer line uses the brand footer', () => {
    const base = { ...bot(), rootId: 'hierarchy', brand: { ...bot().brand, footer: 'K-RERA line' } }
    const html = phone(render(base))
    expect(html).toContain('lucide-reply')
    expect(html).toContain('<small class="wabot-foot">K-RERA line</small>')
  })
  it('a plain text step has no footer line', () => {
    const base = startAt({ id: 'msg', kind: 'message', title: 'Msg', text: 'Just text' }, { ...bot(), brand: { ...bot().brand, footer: 'K-RERA line' } })
    const html = phone(render(base))
    expect(html).toContain('Just text')
    expect(html).not.toContain('wabot-foot')
  })
  it('a document shows a header card with a file icon and the filename (or "document" without one)', () => {
    const node: Node = { id: 'doc', kind: 'media', title: 'Brochure', text: 'Our brochure', media: [{ type: 'document', url: 'https://x.test/b.pdf', filename: 'Brochure.pdf' }, { type: 'document', url: 'https://x.test/c.pdf' }] }
    const html = phone(render(startAt(node)))
    expect(html).toMatch(/wabot-card[^>]*><svg[^>]*lucide-file-text/)
    expect(html).toContain('Brochure.pdf')
    expect(html).toContain('<span>document</span>')
  })
  it('Kannada body, row titles and descriptions render unescaped', () => {
    const base = withNode('root', { text: 'ಸ್ಟರ್ಲೈಟ್ ರೀಗಲ್ ಪಾರ್ಕ್‌ಗೆ ಸುಸ್ವಾಗತ', section: 'ಆಯ್ಕೆಗಳು' }, withNode('info', { title: 'ಯೋಜನೆ', description: 'ಕರಪತ್ರ ಮತ್ತು ನಕ್ಷೆ' }))
    const html = phone(render(base, true))
    for (const text of ['ಸ್ಟರ್ಲೈಟ್ ರೀಗಲ್ ಪಾರ್ಕ್‌ಗೆ ಸುಸ್ವಾಗತ', 'ಆಯ್ಕೆಗಳು', 'ಯೋಜನೆ', 'ಕರಪತ್ರ ಮತ್ತು ನಕ್ಷೆ']) expect(html).toContain(text)
  })
  it('a qualify step previews as "nothing is sent"', () => {
    const html = phone(render({ ...bot(), rootId: 'leaders_gate' }))
    expect(html).toContain('Nothing is sent for this step yet.')
  })
})

describe('.wabot-* CSS', () => {
  const css = readFileSync(join(__dirname, '../../styles/crm-settings.css'), 'utf8')
  const rules = css.split('}').map(rule => rule.trim()).filter(rule => rule.includes('.wabot-'))
  it('uses colour tokens only: no hex, rgb/hsl or named colours in .wabot-* rules', () => {
    expect(rules.length).toBeGreaterThan(5)
    for (const rule of rules) {
      expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(rule).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/)
      expect(rule).not.toMatch(/(color|background|border[a-z-]*)\s*:\s*[^;]*\b(white|black|green|red|grey|gray)\b/)
    }
  })
  // BUG src/styles/crm-settings.css:70: .wabot-btn (the list button is a real <button>) is padding 8px 0 at 13px, about 32px tall,
  // with no touch rule (.wabot-item is 36px). Fix: @media(max-width:600px){.wabot-btn,.wabot-item{min-height:44px}} as .set-tabs does (:33).
  it('preview buttons are at least 44px tall on touch screens', () => {
    const touch = css.match(/@media\((?:max-width:600px|pointer:\s*coarse)\)\{[^}]*\.wabot-btn[^{]*\{[^}]*min-height:\s*(\d+)px/)
    expect(Number(touch?.[1] ?? 0)).toBeGreaterThanOrEqual(44)
  })
})
