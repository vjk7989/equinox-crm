// Pure WhatsApp bot flow (no Node imports) so the settings page and the server share one sanitiser.
import { DEFAULT_VISIT_SLOTS, sanitizeVisitSlots, type VisitSlotSettings } from './websiteLib'

export type BotKind = 'menu' | 'message' | 'media' | 'link' | 'book_visit' | 'book_call' | 'handover' | 'ai' | 'optin' | 'qualify'
export type BotRouteMode = 'owner' | 'roundRobin' | 'people' | 'role'
export type BotMediaItem = { type: 'document' | 'image' | 'video'; url: string; storagePath?: string; filename?: string; caption?: string }
export type BotNode = {
  id: string
  kind: BotKind
  title: string
  description?: string
  text: string
  header?: string
  buttonLabel?: string
  children?: string[]
  media?: BotMediaItem[]
  section?: string // list section title (≤24)
  // booking: the url is the website booking page, completed with the lead's token at send time (url may be empty until the admin sets websiteBookingUrl).
  link?: { url: string; preview: boolean; cta?: string; booking?: boolean }
  branch?: { yes: string; no: string } // qualify: where a qualified / unqualified lead goes
  booking?: { label: string; durationMin: number; route: { mode: BotRouteMode; people: string[]; role: string } }
  next?: string
}
export type WaBotSettings = {
  enabled: boolean
  testNumbers: string[]
  rootId: string
  nodes: Record<string, BotNode>
  restartKeywords: string[]
  fallbackText: string
  maxInvalid: number
  sessionTtlHours: number
  businessHours: { days: number[]; start: string; end: string }
  offHoursText: string
  handover: { keywords: string[]; pauseHours: number; notify: 'owner' | 'owner_admins'; replyText: string }
  // The opt-in question is asked once, after the first info or booking; the engine answers with yesReply / noReply.
  optIn: { nodeId: string; yesReply: string; noReply: string }
  callSlots: VisitSlotSettings
  websiteBookingUrl: string
  brand: { footer: string; centre: { name: string; address: string; latitude: number; longitude: number } }
  // A lead is qualified when its score band is listed, or (visitDone) when it has a completed visit.
  qualify: { bands: ('hot' | 'warm' | 'cold')[]; visitDone: boolean }
}
export type BotRow = { id: string; title: string; description?: string }
// One outbound message. interactive / media match the Outbox shapes in waSend.
export type BotSpec =
  | { kind: 'text'; body: string; preview?: boolean }
  | { kind: 'interactive'; interactive: (
    | { type: 'list'; header?: string; body: string; button: string; section?: string; rows: BotRow[] }
    | { type: 'button'; header?: string; body: string; buttons: BotRow[] }
    | { type: 'cta_url'; header?: string; body: string; cta: { label: string; url: string } }
  ) & { footer?: string } }
  | { kind: 'media'; media: { type: BotMediaItem['type']; link: string; filename?: string; caption?: string } }

export const BOT_LIMITS = { nodes: 80, children: 10, buttons: 3, media: 5, rowTitle: 24, buttonTitle: 20, description: 72, header: 60, interactiveText: 1024, plainText: 4096 } as const
const ID_RE = /^[a-z0-9_-]{1,40}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])
const KINDS: BotKind[] = ['menu', 'message', 'media', 'link', 'book_visit', 'book_call', 'handover', 'ai', 'optin', 'qualify']
const MODES: BotRouteMode[] = ['owner', 'roundRobin', 'people', 'role']
const MEDIA_TYPES = ['document', 'image', 'video']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const validId = (value: unknown): value is string => typeof value === 'string' && ID_RE.test(value) && !RESERVED.has(value)
const httpsUrl = (value: unknown, max = 500): string => {
  const url = str(value, max)
  return /^https:\/\/[^\s]+$/i.test(url) ? url : ''
}
const whole = (value: unknown, fallback: number, min: number, max: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback)
const words = (value: unknown, fallback: string[], max: number, maxLength: number, drop: Set<string> = new Set()): string[] => {
  if (!Array.isArray(value)) return fallback
  const list = [...new Set(value.map(entry => str(entry, maxLength).toUpperCase()).filter(entry => entry && !drop.has(entry)))].slice(0, max)
  return list.length ? list : fallback
}

const WELCOME =
  'Welcome to Sterlitee Regal Park.\n\n22 acres of private villas at Electronic City Phase 1, BDA approved and RERA registered.\n\nA home for the family you have built, and the legacy you are building.'
const node = (id: string, kind: BotKind, title: string, text: string, more: Partial<BotNode> = {}): BotNode => ({ id, kind, title, text, ...more })
const routeTo = (mode: BotRouteMode, people: string[] = []) => ({ mode, people, role: '' })

export const DEFAULT_WA_BOT: WaBotSettings = {
  enabled: false,
  testNumbers: [],
  rootId: 'root',
  nodes: Object.fromEntries(
    [
      node('root', 'menu', 'Back to main menu', WELCOME, { header: 'Sterlitee Regal Park', buttonLabel: 'Explore options', section: 'Sterlitee Regal Park', children: ['info', 'call', 'visit', 'hierarchy'] }),
      node('info', 'menu', 'Explore the project', 'Here is everything about Sterlitee Regal Park. What would you like to see?', { description: 'Brochure, master plan, elevations and films', buttonLabel: 'View options', children: ['brochure', 'masterplan', 'elevations', 'walkthrough', 'explainer', 'ai', 'root'] }),
      node('brochure', 'media', 'Coffee-table book', 'Our coffee-table book, with download enabled:', { description: 'Full brochure as PDF, plus the flipbook link', link: { url: 'https://heyzine.com/sterliteeregalpark', preview: true }, next: 'info' }),
      node('masterplan', 'media', 'Master plan', 'The master plan will be shared here shortly. A person can send it to you now if you ask.', { description: 'High-resolution master plan', next: 'info' }),
      node('elevations', 'media', 'Villa elevations', 'The elevations will be shared here shortly. A person can send them to you now if you ask.', { description: 'Approved elevation renders', next: 'info' }),
      node('walkthrough', 'link', 'Walkthrough film', 'The video walkthrough link will be added here shortly.', { description: 'YouTube walkthrough of the project', next: 'info' }),
      node('explainer', 'link', 'Location and overview', 'Location dynamics and overview of our 22 acre BDA & RERA project at Electronic City Phase 1. The video link will be added here shortly.', { description: '22-acre BDA and RERA project, Electronic City Phase 1', next: 'info' }),
      node('ai', 'ai', 'Ask our AI concierge', 'Our Regal Park AI concierge is coming soon. Until then, you can talk to a person.', { description: 'Get answers and tell us what you need', children: ['advisor', 'root'] }),
      node('call', 'book_call', 'Schedule a call', 'Let us book a call with our Expert Advisor.', { description: 'Speak with an expert advisor at your time', booking: { label: 'Call with Expert Advisor', durationMin: 15, route: routeTo('owner') } }),
      node('visit', 'link', 'Book a private tour', 'Choose a time for your private site tour and model villa showcase.', { description: 'Curated site tour and model villa showcase', link: { url: '', preview: false, booking: true, cta: 'Book your tour' } }),
      // Reached only from template quick-reply payloads, so the reachability pass seeds every booking link.
      node('reschedule', 'link', 'Reschedule', 'Of course. Choose a new time for your private tour and we will update your booking.', { link: { url: '', preview: false, booking: true, cta: 'Pick a new time' } }),
      node('hierarchy', 'menu', 'Speak to our leadership', 'Who would you like to speak with?', { description: 'Residential advisor, relationship manager or senior team', children: ['advisor', 'rm', 'leaders_gate'] }),
      node('advisor', 'handover', 'Residential advisor', 'Connecting you with our residential advisor.'),
      node('rm', 'handover', 'Relationship manager', 'Connecting you with your relationship manager.'),
      node('leaders_gate', 'qualify', 'Senior leadership', '', { branch: { yes: 'leaders', no: 'leaders_rm' } }),
      node('leaders', 'book_call', 'Senior leaders', 'Let us book a 20 minute call with our senior leaders.', { booking: { label: '20 min call with senior leaders', durationMin: 20, route: routeTo('people', ['Admin']) } }),
      node('leaders_rm', 'handover', 'Senior leadership', 'Our senior leadership meets buyers after their first visit. Your relationship manager will call you to arrange this.'),
      node('optin', 'optin', 'Updates', 'Would you like us to send you project updates and offers on WhatsApp? You can reply STOP at any time.'),
    ].map(entry => [entry.id, entry]),
  ),
  restartKeywords: ['MENU', 'HI', 'HELLO'],
  fallbackText: 'Sorry, I did not get that. Please choose one of the options below, or type MENU.',
  maxInvalid: 2,
  sessionTtlHours: 24,
  businessHours: { days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '19:00' },
  offHoursText: 'Thank you for reaching out. Our team is away right now and will call you at the start of the next working day.',
  handover: { keywords: ['AGENT', 'HUMAN', 'PERSON', 'CALL ME'], pauseHours: 12, notify: 'owner', replyText: 'Thank you. A member of our team will get back to you here shortly.' },
  optIn: { nodeId: 'optin', yesReply: 'Thank you! We will keep you posted.', noReply: 'No problem. We will only message you about your enquiry.' },
  callSlots: DEFAULT_VISIT_SLOTS,
  websiteBookingUrl: 'https://sterliteeregalpark.in/',
  brand: { footer: '', centre: { name: 'Regal Park experience centre', address: 'Electronic City Phase 1, Bengaluru', latitude: 12.8456, longitude: 77.6603 } },
  qualify: { bands: ['hot'], visitDone: true },
}

const sanitizeMedia = (raw: unknown): BotMediaItem[] | undefined => {
  if (!Array.isArray(raw)) return undefined
  const items: BotMediaItem[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || items.length >= BOT_LIMITS.media) continue
    const url = httpsUrl(entry.url)
    if (!url || !MEDIA_TYPES.includes(entry.type as string)) continue
    const item: BotMediaItem = { type: entry.type as BotMediaItem['type'], url }
    const storagePath = str(entry.storagePath, 200)
    if (storagePath && !storagePath.includes('..')) item.storagePath = storagePath
    const filename = str(entry.filename, 100)
    if (filename) item.filename = filename
    const caption = str(entry.caption, BOT_LIMITS.interactiveText)
    if (caption) item.caption = caption
    items.push(item)
  }
  return items.length ? items : undefined
}

const BANDS = ['hot', 'warm', 'cold']
const coordinate = (value: unknown, fallback: number, limit: number): number => (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : fallback)
const sanitizeCentre = (raw: Record<string, unknown>, fallback: WaBotSettings['brand']['centre']): WaBotSettings['brand']['centre'] => ({
  name: str(raw.name, 100) || fallback.name,
  address: str(raw.address, 200) || fallback.address,
  latitude: coordinate(raw.latitude, fallback.latitude, 90),
  longitude: coordinate(raw.longitude, fallback.longitude, 180),
})

const sanitizeBooking = (raw: unknown): BotNode['booking'] => {
  const rec = isRecord(raw) ? raw : {}
  const route = isRecord(rec.route) ? rec.route : {}
  const people = Array.isArray(route.people) ? [...new Set(route.people.map(person => str(person, 60)).filter(Boolean))].slice(0, 20) : []
  return {
    label: str(rec.label, 60) || 'Booking',
    durationMin: whole(rec.durationMin, 30, 5, 240),
    route: { mode: MODES.includes(route.mode as BotRouteMode) ? (route.mode as BotRouteMode) : 'owner', people, role: str(route.role, 40) },
  }
}

function sanitizeNode(id: string, raw: unknown): BotNode | null {
  if (!isRecord(raw)) return null
  const kind = KINDS.includes(raw.kind as BotKind) ? (raw.kind as BotKind) : 'message'
  const title = str(raw.title, BOT_LIMITS.rowTitle) || id
  const out: BotNode = { id, kind, title, text: str(raw.text, BOT_LIMITS.plainText) }
  const description = str(raw.description, BOT_LIMITS.description)
  if (description) out.description = description
  const header = str(raw.header, BOT_LIMITS.header)
  if (header) out.header = header
  const buttonLabel = str(raw.buttonLabel, BOT_LIMITS.buttonTitle)
  if (buttonLabel) out.buttonLabel = buttonLabel
  const media = sanitizeMedia(raw.media)
  if (media) out.media = media
  const url = isRecord(raw.link) ? httpsUrl(raw.link.url) : ''
  const booking = isRecord(raw.link) && raw.link.booking === true
  if (url || booking) {
    const link = isRecord(raw.link) ? raw.link : {}
    const cta = str(link.cta, BOT_LIMITS.buttonTitle)
    out.link = { url, preview: link.preview !== false, ...(cta ? { cta } : {}), ...(booking ? { booking } : {}) }
  }
  const section = str(raw.section, BOT_LIMITS.rowTitle)
  if (section) out.section = section
  if (kind === 'book_visit' || kind === 'book_call') out.booking = sanitizeBooking(raw.booking)
  return out
}

export function sanitizeBotWithWarnings(raw: unknown): { bot: WaBotSettings; warnings: string[] } {
  const warnings: string[] = []
  const rec = isRecord(raw) ? raw : {}
  const optRec = isRecord(rec.optIn) ? rec.optIn : {}
  const handRec = isRecord(rec.handover) ? rec.handover : {}
  const hoursRec = isRecord(rec.businessHours) ? rec.businessHours : {}
  const brandRec = isRecord(rec.brand) ? rec.brand : {}
  const centreRec = isRecord(brandRec.centre) ? brandRec.centre : {}
  const qualRec = isRecord(rec.qualify) ? rec.qualify : {}
  // Copies, so callers that edit the sanitised settings never rewrite the shared defaults.
  const defaults = structuredClone(DEFAULT_WA_BOT)

  const parsed = new Map<string, BotNode>()
  if (isRecord(rec.nodes)) {
    for (const [id, value] of Object.entries(rec.nodes)) {
      if (!validId(id)) {
        warnings.push(`Dropped a step with an invalid id "${String(id).slice(0, 40)}".`)
        continue
      }
      if (parsed.size >= BOT_LIMITS.nodes) {
        warnings.push(`Dropped step "${id}": at most ${BOT_LIMITS.nodes} steps are allowed.`)
        continue
      }
      const built = sanitizeNode(id, value)
      if (built) parsed.set(id, built)
    }
  }
  const rootId = validId(rec.rootId) ? rec.rootId : defaults.rootId
  const optNodeId = validId(optRec.nodeId) ? optRec.nodeId : defaults.optIn.nodeId
  let useDefaultNodes = !parsed.has(rootId)
  if (useDefaultNodes && isRecord(rec.nodes) && Object.keys(rec.nodes).length) warnings.push('The flow has no start step, so the default flow was restored.')

  // Links between steps: keep only the ones that point at a real step.
  if (!useDefaultNodes) {
    for (const [id, built] of parsed) {
      const source = (rec.nodes as Record<string, Record<string, unknown>>)[id]
      const wanted = Array.isArray(source.children) ? source.children.filter(validId) : []
      const children = [...new Set(wanted)].filter(child => parsed.has(child))
      if (wanted.length - children.length > 0) warnings.push(`Step "${id}": removed links to steps that do not exist or repeat.`)
      if (children.length > BOT_LIMITS.children) warnings.push(`Step "${id}": cut to ${BOT_LIMITS.children} options.`)
      if (children.length) built.children = children.slice(0, BOT_LIMITS.children)
      if (validId(source.next) && parsed.has(source.next)) built.next = source.next
      else if (source.next) warnings.push(`Step "${id}": the next step does not exist.`)
      if (built.kind === 'qualify') {
        const branch = isRecord(source.branch) ? source.branch : {}
        if (validId(branch.yes) && validId(branch.no) && branch.yes !== id && branch.no !== id && parsed.has(branch.yes) && parsed.has(branch.no)) built.branch = { yes: branch.yes, no: branch.no }
        else warnings.push(`Step "${id}": both the yes and no steps must exist${branch.yes === id || branch.no === id ? ' and differ from this step' : ''}.`)
      }
    }
    const reach = new Set<string>()
    // Booking links are entry points for template buttons, so they stay even when no menu lists them.
    const entries = [...parsed.values()].filter(built => built.link?.booking).map(built => built.id)
    const queue = [rootId, ...(parsed.has(optNodeId) ? [optNodeId] : []), ...entries]
    while (queue.length) {
      const id = queue.pop() as string
      if (reach.has(id) || !parsed.has(id)) continue
      reach.add(id)
      const built = parsed.get(id) as BotNode
      queue.push(...(built.children ?? []), ...(built.next ? [built.next] : []), ...(built.branch ? [built.branch.yes, built.branch.no] : []))
    }
    for (const id of [...parsed.keys()]) {
      if (reach.has(id)) continue
      warnings.push(`Dropped step "${id}": it cannot be reached from the start.`)
      parsed.delete(id)
    }
    for (const built of parsed.values()) {
      const interactive = Boolean(built.children?.length) || built.kind === 'optin' || Boolean(built.link?.cta)
      built.text = built.text.slice(0, interactive ? BOT_LIMITS.interactiveText : BOT_LIMITS.plainText)
    }
  }
  useDefaultNodes = useDefaultNodes || parsed.size === 0

  const testNumbers = Array.isArray(rec.testNumbers) ? [...new Set(rec.testNumbers.map(entry => str(entry, 20).replace(/\D/g, '')).filter(entry => entry.length >= 6 && entry.length <= 15))].slice(0, 20) : []
  const days = Array.isArray(hoursRec.days) ? [...new Set(hoursRec.days.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b) : defaults.businessHours.days
  const bot: WaBotSettings = {
    enabled: rec.enabled === true,
    testNumbers,
    rootId: useDefaultNodes ? defaults.rootId : rootId,
    nodes: useDefaultNodes ? structuredClone(defaults.nodes) : Object.fromEntries(parsed),
    restartKeywords: words(rec.restartKeywords, defaults.restartKeywords, 10, 20, new Set(['STOP', 'START'])),
    fallbackText: str(rec.fallbackText, 500) || defaults.fallbackText,
    maxInvalid: whole(rec.maxInvalid, defaults.maxInvalid, 1, 5),
    sessionTtlHours: whole(rec.sessionTtlHours, defaults.sessionTtlHours, 1, 168),
    businessHours: {
      days,
      start: typeof hoursRec.start === 'string' && TIME_RE.test(hoursRec.start) ? hoursRec.start : defaults.businessHours.start,
      end: typeof hoursRec.end === 'string' && TIME_RE.test(hoursRec.end) ? hoursRec.end : defaults.businessHours.end,
    },
    offHoursText: str(rec.offHoursText, 500) || defaults.offHoursText,
    handover: {
      keywords: words(handRec.keywords, defaults.handover.keywords, 10, 30, new Set(['STOP', 'START'])),
      pauseHours: whole(handRec.pauseHours, defaults.handover.pauseHours, 1, 72),
      notify: handRec.notify === 'owner_admins' ? 'owner_admins' : 'owner',
      replyText: str(handRec.replyText, 500) || defaults.handover.replyText,
    },
    optIn: { nodeId: optNodeId, yesReply: str(optRec.yesReply, 500) || defaults.optIn.yesReply, noReply: str(optRec.noReply, 500) || defaults.optIn.noReply },
    callSlots: isRecord(rec.callSlots) ? sanitizeVisitSlots(rec.callSlots) : defaults.callSlots,
    // A saved empty value stays empty (booking off); only an absent setting gets the default.
    websiteBookingUrl: typeof rec.websiteBookingUrl === 'string' ? httpsUrl(rec.websiteBookingUrl, 200) : defaults.websiteBookingUrl,
    brand: { footer: str(brandRec.footer, BOT_LIMITS.header), centre: sanitizeCentre(centreRec, defaults.brand.centre) },
    qualify: {
      bands: Array.isArray(qualRec.bands) ? [...new Set(qualRec.bands.filter((band): band is 'hot' | 'warm' | 'cold' => BANDS.includes(band as string)))] : defaults.qualify.bands,
      visitDone: typeof qualRec.visitDone === 'boolean' ? qualRec.visitDone : defaults.qualify.visitDone,
    },
  }
  if (useDefaultNodes) bot.optIn.nodeId = defaults.optIn.nodeId
  return { bot, warnings }
}

export const sanitizeBot = (raw: unknown): WaBotSettings => sanitizeBotWithWarnings(raw).bot

const row = (child: BotNode, max: number): BotRow => ({ id: `n:${child.id}`, title: child.title.slice(0, max) || child.id, ...(child.description && max === BOT_LIMITS.rowTitle ? { description: child.description.slice(0, BOT_LIMITS.description) } : {}) })

const mediaSpecs = (node: BotNode): BotSpec[] => (node.media ?? []).map(item => ({ kind: 'media', media: { type: item.type, link: item.url, ...(item.filename ? { filename: item.filename } : {}), ...(item.caption ? { caption: item.caption } : {}) } }))

// Up to 3 options render as reply buttons, 4 to 10 as a list. Media sends one message per item, then the node text goes first.
// `next` is rendered after the node itself (visited guards against loops). A non-empty footer goes on every interactive message.
export function renderNode(target: BotNode, nodes: Record<string, BotNode>, visited: Set<string> = new Set(), footer = ''): BotSpec[] {
  if (visited.has(target.id)) return []
  visited.add(target.id)
  const specs: BotSpec[] = []
  const header = target.header?.slice(0, BOT_LIMITS.header)
  const foot = footer ? { footer: footer.slice(0, BOT_LIMITS.header) } : {}
  const link = target.link
  if (target.kind === 'qualify') {
    // The engine decides the branch; nothing is sent for the gate itself.
  } else if (target.kind === 'optin') {
    const body = target.text.slice(0, BOT_LIMITS.interactiveText) || target.title
    specs.push({ kind: 'interactive', interactive: { type: 'button', ...(header ? { header } : {}), body, buttons: [{ id: 'o:yes', title: 'Yes, keep me posted' }, { id: 'o:no', title: 'No, thanks' }], ...foot } })
  } else if (target.children?.length) {
    const kids = target.children.map(id => nodes[id]).filter((child): child is BotNode => Boolean(child)).slice(0, BOT_LIMITS.children)
    const body = target.text.slice(0, BOT_LIMITS.interactiveText) || target.title
    if (kids.length && kids.length <= BOT_LIMITS.buttons) specs.push({ kind: 'interactive', interactive: { type: 'button', ...(header ? { header } : {}), body, buttons: kids.map(kid => row(kid, BOT_LIMITS.buttonTitle)), ...foot } })
    else if (kids.length) specs.push({ kind: 'interactive', interactive: { type: 'list', ...(header ? { header } : {}), body, button: target.buttonLabel || 'Choose', ...(target.section ? { section: target.section } : {}), rows: kids.map(kid => row(kid, BOT_LIMITS.rowTitle)), ...foot } })
    else if (target.text) specs.push({ kind: 'text', body: target.text.slice(0, BOT_LIMITS.plainText) })
  } else if (link?.cta && link.url) {
    specs.push({ kind: 'interactive', interactive: { type: 'cta_url', ...(header ? { header } : {}), body: target.text.slice(0, BOT_LIMITS.interactiveText) || target.title, cta: { label: link.cta, url: link.url }, ...foot } })
    specs.push(...mediaSpecs(target))
  } else {
    const body = link?.url ? `${target.text}${target.text ? '\n' : ''}${link.url}`.slice(0, BOT_LIMITS.plainText) : target.text.slice(0, BOT_LIMITS.plainText)
    if (body) specs.push({ kind: 'text', body, ...(link?.preview ? { preview: true } : {}) })
    specs.push(...mediaSpecs(target))
  }
  const following = target.next ? nodes[target.next] : undefined
  if (following) specs.push(...renderNode(following, nodes, visited, footer))
  return specs
}
