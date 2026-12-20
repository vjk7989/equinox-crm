import { createHash, randomBytes } from 'node:crypto'
import { FieldValue } from 'firebase-admin/firestore'
import { staffRoles } from './crm/assignLib'
import { chooseAssignee } from './assignStore'
import { istDate, pickAssignee } from './googleAdsLib'
import { awayNames, execEmailFor } from './leadIntake'
import type { BotInput, StepCtx, StepResult } from './waBot'
import { renderNode, type BotNode, type BotRow, type BotSpec } from './waBotLib'
import { computeSlots, isSlotOpen, slotInstant, visitDoc, VISIT_SCHEDULED_STATUS, type VisitSlotSettings } from './websiteLib'

type Data = Record<string, unknown>
export type BookReply = StepResult | { invalid: BotSpec[] }

const DATES_PER_LIST = 9
const TIMES_PER_PAGE = 9
const AUTHOR = 'whatsapp@sterlitee.com'
const sha = (value: string) => createHash('sha1').update(value).digest('hex')
const text = (body: string): BotSpec => ({ kind: 'text', body })
const list = (body: string, button: string, rows: BotRow[]): BotSpec => ({ kind: 'interactive', interactive: { type: 'list', body, button, rows } })

const dateTitle = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const timeTitle = (time: string) => {
  const hour = Number(time.slice(0, 2))
  return `${hour % 12 || 12}:${time.slice(3)} ${hour < 12 ? 'AM' : 'PM'}`
}

// Node ids come from customers (reply ids), so prototype keys such as __proto__ must never resolve.
export const nodeAt = (bot: StepCtx['bot'], id: string): BotNode | undefined => (Object.prototype.hasOwnProperty.call(bot.nodes, id) ? bot.nodes[id] : undefined)

const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/

// The lead's booking token lets the website open the booking form already filled in. Created once, then reused.
function bookingToken(ctx: StepCtx): string {
  const existing = ctx.lead.bookingToken
  if (typeof existing === 'string' && TOKEN_RE.test(existing)) return existing
  const token = randomBytes(16).toString('base64url')
  ctx.lead.bookingToken = token
  ctx.write(tx => tx.update(ctx.db.doc(`crm_leads/${ctx.leadId}`), { bookingToken: token }))
  return token
}

// websiteBookingUrl with book=1 and the lead's token in the query, ahead of any #fragment. Empty when no URL is set.
export function bookingUrl(ctx: StepCtx): string {
  const base = ctx.bot.websiteBookingUrl
  if (!base) return ''
  const [page, ...fragment] = base.split('#')
  return `${page}${page.includes('?') ? '&' : '?'}book=1&lt=${bookingToken(ctx)}${fragment.length ? `#${fragment.join('#')}` : ''}`
}

// A new customer's opt-in question, asked once. Shared by the info nodes and a finished booking.
export function optInSpecs(ctx: StepCtx): BotSpec[] {
  const node = nodeAt(ctx.bot, ctx.bot.optIn.nodeId)
  if (node?.kind !== 'optin' || ctx.session.optInAsked || ctx.lead.waOptIn === true || ctx.lead.waOptIn === false) return []
  return renderNode(node, ctx.bot.nodes)
}

const slotsFor = (ctx: StepCtx, kind: string): VisitSlotSettings => (kind === 'book_visit' ? ctx.website.visitSlots : ctx.bot.callSlots)
const nodeOf = (ctx: StepCtx): BotNode | undefined => nodeAt(ctx.bot, ctx.session.draft?.nodeId ?? '')

function dateRows(ctx: StepCtx, kind: string): BotRow[] {
  const rows = computeSlots(slotsFor(ctx, kind), new Date(ctx.now)).slice(0, DATES_PER_LIST).map(slot => ({ id: `d:${slot.date}`, title: dateTitle(slot.date), description: `${slot.times.length} times open` }))
  return ctx.bot.websiteBookingUrl && rows.length ? [...rows, { id: 'd:web', title: 'Book on website' }] : rows
}

function timeRows(ctx: StepCtx, kind: string, date: string, page: number): BotRow[] {
  const times = computeSlots(slotsFor(ctx, kind), new Date(ctx.now)).find(slot => slot.date === date)?.times ?? []
  const rows = times.slice(page * TIMES_PER_PAGE, (page + 1) * TIMES_PER_PAGE).map(time => ({ id: `t:${date}|${time}`, title: timeTitle(time) }))
  return times.length > (page + 1) * TIMES_PER_PAGE ? [...rows, { id: `p:${page + 1}`, title: 'Later times' }] : rows
}

function askDate(ctx: StepCtx, node: BotNode, intro: string): StepResult {
  const rows = dateRows(ctx, node.kind)
  const idle = { session: { step: 'menu' as const, nodeId: ctx.bot.rootId, draft: null, invalid: 0 }, choice: node.id, nodeId: node.id }
  if (!rows.length) return { ...idle, specs: [text(ctx.bot.websiteBookingUrl ? `No slots are open right now. You can book on our website: ${ctx.bot.websiteBookingUrl}` : 'No slots are open right now. A member of our team will get in touch to arrange a time.')] }
  return { session: { step: 'pick_date', nodeId: ctx.bot.rootId, draft: { nodeId: node.id, kind: node.kind }, invalid: 0 }, specs: [list(intro, 'Pick a date', rows)], choice: node.id, nodeId: node.id }
}

export const startBooking = (ctx: StepCtx, node: BotNode): StepResult => askDate(ctx, node, node.text || `Which day suits you for: ${node.booking?.label ?? node.title}?`)

function askTime(ctx: StepCtx, node: BotNode, date: string, page: number, intro: string): StepResult {
  const rows = timeRows(ctx, node.kind, date, page)
  if (!rows.length) return askDate(ctx, node, intro.startsWith('That slot') ? 'That slot just filled. Please pick another date.' : 'That day has no times left. Please pick another date.')
  return { session: { step: 'pick_time', draft: { nodeId: node.id, kind: node.kind, date, page }, invalid: 0 }, specs: [list(intro, 'Pick a time', rows)], choice: `d:${date}`, nodeId: node.id }
}

const confirmSpec = (ctx: StepCtx, node: BotNode, date: string, time: string): BotSpec => ({
  kind: 'interactive',
  interactive: { type: 'button', body: `${node.booking?.label ?? node.title}\n${dateTitle(date)} at ${timeTitle(time)} IST\n\nShall I confirm this?`, buttons: [{ id: 'c:yes', title: 'Confirm' }, { id: 'c:change', title: 'Change' }, { id: `n:${ctx.bot.rootId}`, title: 'Main menu' }] },
})

async function resolveOwner(ctx: StepCtx, node: BotNode): Promise<{ exec: string; execEmail: string; rotation?: number }> {
  const route = node.booking?.route ?? { mode: 'owner' as const, people: [], role: '' }
  const [accessSnap, rotationSnap] = await Promise.all([ctx.tx.get(ctx.db.doc('shared_documents/access')), ctx.tx.get(ctx.db.doc('integrations/waBot'))])
  const access = accessSnap.data()
  const rotation = ((rotationSnap.data() as { rotation?: Record<string, number> } | undefined)?.rotation ?? {})[node.id] ?? 0
  const leadExec = typeof ctx.lead.exec === 'string' ? ctx.lead.exec : ''
  const roles = staffRoles(access)
  // A listed person without an active email is deactivated; a name nobody lists keeps the email stored on the lead.
  const listed = (name: string) => roles[name.trim().toLowerCase()] !== undefined
  const ownerUsable = !!leadExec && !(listed(leadExec) && !execEmailFor(access, leadExec, true))
  const ownerPick = () => ({ exec: leadExec, execEmail: String(ctx.lead.execEmail ?? '') || execEmailFor(access, leadExec, true) })
  if (route.mode === 'owner' && ownerUsable) return ownerPick()
  const away = await awayNames(ctx.db, istDate(new Date(ctx.now)), 'waBot')
  if (route.mode === 'people' || route.mode === 'role') {
    const users = (access as { doc?: { users?: { name?: string }[] } } | undefined)?.doc?.users ?? []
    const candidates = route.mode === 'people' ? route.people : users.map(user => String(user.name ?? '')).filter(name => name && roles[name.trim().toLowerCase()] === route.role)
    const names = candidates.filter(name => execEmailFor(access, name, true))
    if (names.length) {
      const pick = pickAssignee(names, rotation, away)
      return { exec: pick.exec, execEmail: execEmailFor(access, pick.exec, true), rotation: pick.nextIndex }
    }
    // Nobody on the route can take it: the lead's owner, else round-robin.
    if (ownerUsable) return ownerPick()
  }
  const pick = await chooseAssignee(ctx.db, ctx.website.assignees ?? ctx.googleAdsAssignees, rotation, away, access)
  return { exec: pick.exec, execEmail: execEmailFor(access, pick.exec, true), rotation: pick.nextIndex }
}

async function book(ctx: StepCtx, node: BotNode, date: string, time: string): Promise<StepResult> {
  const when = slotInstant(date, time) as Date
  const owner = await resolveOwner(ctx, node)
  const { db, leadId, wamid } = ctx
  const label = node.booking?.label ?? node.title
  const name = String(ctx.lead.name ?? '')
  const project = String(ctx.lead.project ?? ctx.website.defaultProject)
  const id = sha(wamid).slice(0, 10)
  const at = new Date(ctx.now).toISOString()
  const isVisit = node.kind === 'book_visit'
  const noteBody = isVisit ? `Site visit booked on WhatsApp: ${date} ${time} IST` : `Call booked on WhatsApp: ${label}, ${date} ${time} IST`
  ctx.write(tx => {
    if (isVisit) {
      tx.create(db.doc(`crm_visits/V-WA-${id}`), visitDoc({ id: `V-WA-${id}`, leadId, lead: name, project, when, exec: owner.exec, execEmail: owner.execEmail }))
      if (String(ctx.lead.status ?? '').startsWith('pre-')) tx.update(db.doc(`crm_leads/${leadId}`), { status: VISIT_SCHEDULED_STATUS })
    } else {
      tx.create(db.doc(`crm_tasks/T-WA-${id}`), {
        title: `Call: ${label} — ${name}`, kind: 'call', leadId, lead: name, exec: owner.exec, execEmail: owner.execEmail, project,
        start: when.toISOString(), end: new Date(when.getTime() + (node.booking?.durationMin ?? 15) * 60_000).toISOString(), status: 'Open', notes: 'Booked on WhatsApp', created: FieldValue.serverTimestamp(),
      })
    }
    // A lead nobody owns yet belongs to whoever the routing picked.
    if (!ctx.lead.exec && owner.exec) tx.update(db.doc(`crm_leads/${leadId}`), { exec: owner.exec, execEmail: owner.execEmail })
    if (owner.rotation !== undefined) tx.set(db.doc('integrations/waBot'), { rotation: { [node.id]: owner.rotation } }, { merge: true })
    tx.create(db.doc(`lead_activities/bot-note-${sha(wamid)}`), { lead_id: leadId, at, kind: 'note', author_email: AUTHOR, author_name: 'WhatsApp Bot', body: noteBody, meta: { bot: true, wa_booking: true }, edited_at: null })
    if (owner.execEmail) {
      tx.create(db.doc(`notifications/wa-${sha(wamid).slice(0, 12)}`), { toEmail: owner.execEmail.toLowerCase(), kind: 'wa_booking', leadId, title: `${isVisit ? 'Visit' : 'Call'} booked on WhatsApp: ${name} on ${date} ${time}`, at, read: false })
    }
  })
  const confirmation = text(`Your ${label} is booked for ${dateTitle(date)} at ${timeTitle(time)} IST. We look forward to it!`)
  const ask = optInSpecs(ctx)
  return {
    session: { step: ask.length ? 'optin' : 'menu', draft: null, invalid: 0, nodeId: ctx.bot.rootId, ...(ask.length ? { optInAsked: true } : {}) },
    specs: [confirmation, ...ask], choice: `booked:${date}|${time}`, nodeId: node.id,
  }
}

// Handles one reply while the customer is choosing a date, a time or confirming.
export async function bookInput(ctx: StepCtx, input: BotInput): Promise<BookReply> {
  const { session } = ctx
  const node = nodeOf(ctx)
  const draft = session.draft
  if (!node || !draft) return startBooking(ctx, nodeAt(ctx.bot, ctx.bot.rootId) as BotNode)
  const lower = input.text.toLowerCase()
  const { replyId } = input

  if (session.step === 'pick_date') {
    const rows = dateRows(ctx, node.kind)
    const row = replyId ? rows.find(candidate => candidate.id === replyId) : /^\d{1,2}$/.test(input.upper) ? rows[Number(input.upper) - 1] : rows.find(candidate => candidate.title.toLowerCase() === lower)
    if (row?.id === 'd:web') return { session: { step: 'menu', draft: null, invalid: 0 }, specs: [text(`You can pick a time on our website: ${bookingUrl(ctx)}`)], choice: 'd:web', nodeId: node.id }
    if (row) return askTime(ctx, node, row.id.slice(2), 0, `Pick a time on ${dateTitle(row.id.slice(2))}.`)
    return { invalid: [list('Please pick one of the dates.', 'Pick a date', rows)] }
  }

  if (session.step === 'pick_time') {
    const date = draft.date ?? ''
    const page = draft.page ?? 0
    if (replyId.startsWith('p:')) return askTime(ctx, node, date, Math.max(0, Math.floor(Number(replyId.slice(2)) || 0)), `More times on ${dateTitle(date)}.`)
    const rows = timeRows(ctx, node.kind, date, page)
    const row = replyId ? { id: replyId } : /^\d{1,2}$/.test(input.upper) ? rows[Number(input.upper) - 1] : rows.find(candidate => candidate.title.toLowerCase() === lower)
    if (!row) return { invalid: [list('Please pick one of the times.', 'Pick a time', rows)] }
    const [slotDate, time] = row.id.replace(/^t:/, '').split('|')
    if (row.id.startsWith('p:') || !time) return { invalid: [list('Please pick one of the times.', 'Pick a time', rows)] }
    if (!isSlotOpen(slotsFor(ctx, node.kind), slotDate, time, new Date(ctx.now))) return askTime(ctx, node, date, 0, 'That slot just filled. Please pick another time.')
    return { session: { step: 'confirm', draft: { ...draft, date: slotDate, time }, invalid: 0 }, specs: [confirmSpec(ctx, node, slotDate, time)], choice: row.id, nodeId: node.id }
  }

  // confirm
  const { date = '', time = '' } = draft
  const yes = replyId === 'c:yes' || (!replyId && ['YES', 'CONFIRM'].includes(input.upper))
  const change = replyId === 'c:change' || (!replyId && ['CHANGE', 'NO'].includes(input.upper))
  if (change) return askDate(ctx, node, 'No problem. Which day suits you?')
  if (!yes) return { invalid: [confirmSpec(ctx, node, date, time)] }
  if (!isSlotOpen(slotsFor(ctx, node.kind), date, time, new Date(ctx.now))) return askTime(ctx, node, date, 0, 'That slot just filled. Please pick another time.')
  return book(ctx, node, date, time)
}
