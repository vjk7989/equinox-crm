import { BOT_LIMITS, type BotKind, type BotNode, type BotRouteMode, type WaBotSettings } from '../../../functions/src/waBotLib'

export const KIND_LABELS: Record<BotKind, string> = { menu: 'Menu', message: 'Message', media: 'Media', link: 'Link', book_visit: 'Book a visit', book_call: 'Book a call', handover: 'Hand over to a person', ai: 'AI agent (coming soon)', optin: 'Opt-in question', qualify: 'Qualify (yes or no branch)' }
export const ROUTE_LABELS: Record<BotRouteMode, string> = { owner: 'The lead owner', roundRobin: 'Round robin', people: 'Chosen people', role: 'A role' }
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Mirrors storage.rules for wa-bot/{file}.
export const MEDIA_RULES: { types: string[]; maxBytes: number; label: string }[] = [
  { types: ['image/jpeg', 'image/png'], maxBytes: 5 * 1024 * 1024, label: 'Images (JPG or PNG) can be 5 MB at most' },
  { types: ['video/mp4'], maxBytes: 16 * 1024 * 1024, label: 'Videos (MP4) can be 16 MB at most' },
  { types: ['application/pdf'], maxBytes: 100 * 1024 * 1024, label: 'PDFs can be 100 MB at most' },
]

export function validateMediaFile(file: { type: string; size: number }): string | null {
  const rule = MEDIA_RULES.find(item => item.types.includes(file.type))
  if (!rule) return 'Upload a JPG or PNG image, an MP4 video or a PDF'
  if (!(file.size > 0)) return 'This file is empty'
  return file.size > rule.maxBytes ? rule.label : null
}

export const mediaTypeOf = (contentType: string): 'image' | 'video' | 'document' => (contentType.startsWith('image/') ? 'image' : contentType === 'video/mp4' ? 'video' : 'document')

const EXTENSION: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'video/mp4': '.mp4', 'application/pdf': '.pdf' }
export function mediaPath(name: string, contentType: string, random: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/\.[A-Za-z0-9]*$/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'file'
  return `wa-bot/${random}-${base}${EXTENSION[contentType] ?? ''}`
}

export const parseList = (text: string): string[] => [...new Set(text.split(/[\n,]/).map(item => item.trim()).filter(Boolean))]
export const upperList = (text: string): string[] => parseList(text.toUpperCase())

const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key)
const isMenuLike = (node: BotNode) => Boolean(node.children?.length) || node.kind === 'menu'

// Limits the sanitiser would silently cut, reported so the admin fixes the text instead.
export function botProblems(bot: WaBotSettings): string[] {
  const problems: string[] = []
  const over = (node: BotNode, label: string, value: string | undefined, max: number) => {
    if (value && value.length > max) problems.push(`"${node.title}": ${label} is over ${max} characters`)
  }
  for (const node of Object.values(bot.nodes)) {
    const kids = (node.children ?? []).map(id => bot.nodes[id]).filter((kid): kid is BotNode => Boolean(kid))
    const interactive = node.kind === 'optin' || Boolean(node.link?.cta) || (isMenuLike(node) && kids.length > 0)
    over(node, 'text', node.text, interactive ? BOT_LIMITS.interactiveText : BOT_LIMITS.plainText)
    over(node, 'header', node.header, BOT_LIMITS.header)
    over(node, 'button label', node.buttonLabel, BOT_LIMITS.buttonTitle)
    over(node, 'description', node.description, BOT_LIMITS.description)
    over(node, 'section title', node.section, BOT_LIMITS.rowTitle)
    over(node, 'button text', node.link?.cta, BOT_LIMITS.buttonTitle)
    if (node.kind === 'qualify' && node.branch && (node.branch.yes === node.id || node.branch.no === node.id)) problems.push(`"${node.title}" must send qualified and other leads to steps other than itself`)
    if (node.kind === 'qualify' && (!node.branch || !has(bot.nodes, node.branch.yes) || !has(bot.nodes, node.branch.no))) problems.push(`"${node.title}" needs a step for yes and a step for no`)
    for (const kid of kids) {
      const max = kids.length <= BOT_LIMITS.buttons ? BOT_LIMITS.buttonTitle : BOT_LIMITS.rowTitle
      if (kid.title.length > max) problems.push(`"${kid.title}" is shown as an option of "${node.title}" and must be at most ${max} characters`)
    }
    if ((node.children?.length ?? 0) > BOT_LIMITS.children) problems.push(`"${node.title}" has more than ${BOT_LIMITS.children} options`)
    if (node.kind === 'book_call' || node.kind === 'book_visit') {
      const route = node.booking?.route
      if (route?.mode === 'people' && !route.people.length) problems.push(`"${node.title}" routes to chosen people but none are chosen`)
      if (route?.mode === 'role' && !route.role) problems.push(`"${node.title}" routes to a role but none is chosen`)
    }
  }
  const shownAsOption = new Set(Object.values(bot.nodes).flatMap(node => node.children ?? []))
  for (const node of Object.values(bot.nodes)) {
    if (!shownAsOption.has(node.id) && node.title.length > BOT_LIMITS.rowTitle) problems.push(`"${node.title}" must be at most ${BOT_LIMITS.rowTitle} characters`)
  }
  if (bot.brand.footer.length > BOT_LIMITS.header) problems.push(`The footer line is over ${BOT_LIMITS.header} characters`)
  const { latitude, longitude } = bot.brand.centre
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) problems.push('Latitude must be between -90 and 90')
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) problems.push('Longitude must be between -180 and 180')
  if (Object.keys(bot.nodes).length > BOT_LIMITS.nodes) problems.push(`At most ${BOT_LIMITS.nodes} steps are allowed`)
  if (!/^\d\d:\d\d$/.test(bot.businessHours.start) || !/^\d\d:\d\d$/.test(bot.businessHours.end)) problems.push('Set the business hours')
  return problems
}

export function newNodeId(bot: WaBotSettings, kind: BotKind, random: () => string = () => Math.random().toString(36).slice(2, 6)): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `${kind.replace('_', '')}-${random()}`.slice(0, 40)
    if (!bot.nodes[id]) return id
  }
  return `${kind}-${Date.now().toString(36)}`
}

export function blankNode(id: string, kind: BotKind): BotNode {
  const node: BotNode = { id, kind, title: KIND_LABELS[kind].slice(0, BOT_LIMITS.rowTitle), text: '' }
  if (kind === 'menu') node.children = []
  if (kind === 'link') node.link = { url: '', preview: true }
  if (kind === 'book_call' || kind === 'book_visit') node.booking = { label: kind === 'book_call' ? 'Call' : 'Site visit', durationMin: kind === 'book_call' ? 15 : 60, route: { mode: 'owner', people: [], role: '' } }
  return node
}

// Adds a new step under a parent menu; a full menu or full flow is left unchanged.
export function addChildNode(bot: WaBotSettings, parentId: string, kind: BotKind, id: string): WaBotSettings {
  const parent = has(bot.nodes, parentId) ? bot.nodes[parentId] : undefined
  if (!parent || !/^[a-z0-9_-]{1,40}$/.test(id) || id in Object.prototype || has(bot.nodes, id) || Object.keys(bot.nodes).length >= BOT_LIMITS.nodes || (parent.children?.length ?? 0) >= BOT_LIMITS.children) return bot
  return { ...bot, nodes: { ...bot.nodes, [id]: blankNode(id, kind), [parentId]: { ...parent, children: [...(parent.children ?? []), id] } } }
}

export const linkChild = (bot: WaBotSettings, parentId: string, childId: string): WaBotSettings => {
  const parent = has(bot.nodes, parentId) ? bot.nodes[parentId] : undefined
  if (!parent || !has(bot.nodes, childId) || parent.children?.includes(childId) || (parent.children?.length ?? 0) >= BOT_LIMITS.children) return bot
  return { ...bot, nodes: { ...bot.nodes, [parentId]: { ...parent, children: [...(parent.children ?? []), childId] } } }
}

export function unlinkChild(bot: WaBotSettings, parentId: string, childId: string): WaBotSettings {
  const parent = bot.nodes[parentId]
  if (!parent) return bot
  return { ...bot, nodes: { ...bot.nodes, [parentId]: { ...parent, children: (parent.children ?? []).filter(id => id !== childId) } } }
}

export function moveChild(bot: WaBotSettings, parentId: string, index: number, direction: -1 | 1): WaBotSettings {
  const parent = bot.nodes[parentId]
  const children = [...(parent?.children ?? [])]
  const target = index + direction
  if (!parent || index < 0 || index >= children.length || target < 0 || target >= children.length) return bot
  ;[children[index], children[target]] = [children[target], children[index]]
  return { ...bot, nodes: { ...bot.nodes, [parentId]: { ...parent, children } } }
}

// The start step and the opt-in step stay; every link to a removed step goes with it, and steps only it led to go too.
export function removeNode(bot: WaBotSettings, id: string): WaBotSettings {
  if (!has(bot.nodes, id) || id === bot.rootId || id === bot.optIn.nodeId) return bot
  const nodes: Record<string, BotNode> = {}
  for (const [key, node] of Object.entries(bot.nodes)) {
    if (key === id) continue
    const { next, branch, ...rest } = node
    nodes[key] = { ...rest, ...(next && next !== id ? { next } : {}), ...(branch ? { branch: { yes: branch.yes === id ? '' : branch.yes, no: branch.no === id ? '' : branch.no } } : {}), ...(node.children ? { children: node.children.filter(child => child !== id) } : {}) }
  }
  const trimmed = { ...bot, nodes }
  const lost = new Set(orphanIds(trimmed))
  for (const key of lost) delete nodes[key]
  return trimmed
}

export const setNode = (bot: WaBotSettings, id: string, changes: Partial<BotNode>): WaBotSettings => (has(bot.nodes, id) ? { ...bot, nodes: { ...bot.nodes, [id]: { ...bot.nodes[id], ...changes } } } : bot)

// Steps nothing links to; the sanitiser would drop them on save.
export function orphanIds(bot: WaBotSettings): string[] {
  const seen = new Set<string>()
  const walk = (id: string) => {
    const node = bot.nodes[id]
    if (!node || seen.has(id)) return
    seen.add(id)
    ;(node.children ?? []).forEach(walk)
    if (node.next) walk(node.next)
    if (node.branch) { walk(node.branch.yes); walk(node.branch.no) }
  }
  // Booking links are entry points for template buttons, as in the sanitiser.
  walk(bot.rootId)
  Object.values(bot.nodes).filter(node => node.link?.booking).forEach(node => walk(node.id))
  return Object.keys(bot.nodes).filter(id => !seen.has(id) && id !== bot.optIn.nodeId)
}
