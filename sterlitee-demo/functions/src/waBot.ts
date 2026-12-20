import './options'
import { createHash } from 'node:crypto'
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { phoneKey } from './leadIntake'
import { startHandover } from './waBotHandover'
import { bookInput, bookingUrl, nodeAt, optInSpecs, startBooking } from './waBotBook'
import { renderNode, sanitizeBot, type BotNode, type BotSpec, type WaBotSettings } from './waBotLib'
import { sanitizeWhatsApp } from './waSettings'
import { sanitizeWebsite, type WebsiteSettings } from './websiteLib'
import { sanitizeGoogleAds } from './googleAdsLib'
import { sanitizeLists } from './crm/listsLib'

// wa_bot_sessions/{phoneKey}: server-only conversation state.
export type BotSession = {
  leadId: string
  nodeId: string
  step: 'menu' | 'optin' | 'pick_date' | 'pick_time' | 'confirm'
  draft: { nodeId: string; kind: string; date?: string; time?: string; page?: number } | null
  invalid: number
  pausedUntil: number
  pausedBy: 'customer' | 'staff' | 'invalid' | null
  optInAsked: boolean
  lastWamid: string
  processed: string[]
  updatedAt: number
}
type Data = Record<string, unknown>
export type BotInput = { text: string; upper: string; replyId: string }
export type StepCtx = { db: Firestore; tx: Transaction; bot: WaBotSettings; website: WebsiteSettings; doneVisitStatuses: Set<string>; googleAdsAssignees?: string[]; lead: Data; leadId: string; key: string; wamid: string; now: number; session: BotSession; write: (apply: (tx: Transaction) => void) => void }
export type StepResult = { session: Partial<BotSession>; specs: BotSpec[]; choice: string; nodeId: string }
export type BotOutcome = 'off' | 'skip' | 'duplicate' | 'paused' | 'replied'

const HOUR = 3600_000
const AUTHOR = 'whatsapp@sterlitee.com'
const sha = (value: string) => createHash('sha1').update(value).digest('hex')
const text = (body: string): BotSpec => ({ kind: 'text', body })

const fresh = (leadId: string): BotSession => ({ leadId, nodeId: '', step: 'menu', draft: null, invalid: 0, pausedUntil: 0, pausedBy: null, optInAsked: false, lastWamid: '', processed: [], updatedAt: 0 })
const optedOut = (lead: Data) => lead.waOptOut === true || lead.waOptOut === 'true'

// Menu children in the order renderNode shows them, so a typed number matches the row the customer sees.
const childrenOf = (bot: WaBotSettings, id: string): BotNode[] =>
  (nodeAt(bot, id)?.children ?? []).map(child => nodeAt(bot, child)).filter((child): child is BotNode => Boolean(child)).slice(0, 10)

// The menu the customer lands on: the end of the node's `next` chain.
function landing(bot: WaBotSettings, start: BotNode): BotNode {
  const seen = new Set<string>()
  let node = start
  for (;;) {
    seen.add(node.id)
    const following = node.next ? nodeAt(bot, node.next) : undefined
    if (!following || seen.has(following.id)) return node
    node = following
  }
}

async function qualified(ctx: StepCtx): Promise<boolean> {
  const { bands, visitDone } = ctx.bot.qualify
  if (typeof ctx.lead.scoreBand === 'string' && (bands as string[]).includes(ctx.lead.scoreBand)) return true
  if (!visitDone) return false
  // "Done" is whatever statuses the admin marked as done in the visit status list.
  const visits = await ctx.tx.get(ctx.db.collection('crm_visits').where('leadId', '==', ctx.leadId))
  return visits.docs.some(visit => ctx.doneVisitStatuses.has(String((visit.data() as Data).status)))
}

async function goto(ctx: StepCtx, id: string, choice: string, depth = 0): Promise<StepResult> {
  let target = nodeAt(ctx.bot, id) ?? nodeAt(ctx.bot, ctx.bot.rootId)
  if (!target) return { session: {}, specs: [], choice, nodeId: id }
  if (target.kind === 'qualify') {
    const branch = target.branch
    if (!branch || depth >= 3) return goto(ctx, ctx.bot.rootId, choice, 3)
    return goto(ctx, (await qualified(ctx)) ? branch.yes : branch.no, choice, depth + 1)
  }
  if (target.link?.booking) {
    const base = ctx.bot.websiteBookingUrl
    if (!base) return { session: { nodeId: ctx.bot.rootId, step: 'menu', draft: null, invalid: 0 }, specs: [{ kind: 'text', body: `${target.text}\n\nOur team will share the booking link with you shortly. Type AGENT and they will arrange it.`.slice(0, 4096) }], choice, nodeId: target.id }
    target = { ...target, link: { ...target.link, url: bookingUrl(ctx) } }
  }
  if (target.kind === 'handover') return startHandover(ctx, 'customer', target.id, choice)
  if (target.kind === 'book_visit' || target.kind === 'book_call') return startBooking(ctx, target)
  const specs = renderNode(target, ctx.bot.nodes)
  const end = landing(ctx.bot, target)
  const session: Partial<BotSession> = { nodeId: end.id, step: 'menu', draft: null, invalid: 0 }
  // The opt-in question is asked once, after the first info the customer opens.
  const ask = target.kind === 'media' || target.kind === 'link' ? optInSpecs(ctx) : []
  if (ask.length) {
    specs.push(...ask)
    session.step = 'optin'
    session.optInAsked = true
  }
  return { session, specs, choice, nodeId: target.id }
}

const hasKeyword = (upper: string, keywords: string[]) => keywords.some(word => new RegExp(`(^|[^A-Z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Z0-9])`).test(upper))

function answerOptIn(ctx: StepCtx, yes: boolean): StepResult {
  const { optIn } = ctx.bot
  ctx.write(tx => tx.update(ctx.db.doc(`crm_leads/${ctx.leadId}`), { waOptIn: yes, ...(yes ? { waOptInSource: 'wa_bot' } : {}) }))
  const menu = nodeAt(ctx.bot, ctx.session.nodeId)
  return { session: { step: 'menu', invalid: 0 }, specs: [text(yes ? optIn.yesReply : optIn.noReply), ...(menu ? renderNode(menu, ctx.bot.nodes) : [])], choice: yes ? 'o:yes' : 'o:no', nodeId: optIn.nodeId }
}

// A reply the bot did not understand: the fallback and the current prompt, then a person after maxInvalid.
async function invalidStep(ctx: StepCtx, prompt: BotSpec[]): Promise<StepResult> {
  const invalid = ctx.session.invalid + 1
  if (invalid >= ctx.bot.maxInvalid) return startHandover(ctx, 'invalid', ctx.session.nodeId, 'invalid')
  return { session: { invalid }, specs: [text(ctx.bot.fallbackText), ...prompt], choice: 'invalid', nodeId: ctx.session.nodeId }
}

const BOOKING_STEPS = ['pick_date', 'pick_time', 'confirm']

async function step(ctx: StepCtx, input: BotInput, restart: boolean): Promise<StepResult> {
  const { bot, session } = ctx
  const { replyId, upper } = input
  const booking = BOOKING_STEPS.includes(session.step)
  if (session.step === 'optin' && !restart) {
    const answer = replyId === 'o:yes' || replyId === 'o:no' ? replyId : !replyId && ['YES', 'NO'].includes(upper) ? `o:${upper.toLowerCase()}` : ''
    if (answer) return answerOptIn(ctx, answer === 'o:yes')
  }
  if (replyId.startsWith('n:')) return goto(ctx, replyId.slice(2), replyId)
  if (booking && replyId && !restart) return finishBooking(ctx, input)
  if (replyId) return goto(ctx, bot.rootId, 'restart')
  if (restart || bot.restartKeywords.includes(upper)) return goto(ctx, bot.rootId, 'restart')
  if (hasKeyword(upper, bot.handover.keywords)) return startHandover(ctx, 'customer', bot.rootId, 'keyword')
  if (booking) return finishBooking(ctx, input)

  const kids = childrenOf(bot, session.nodeId)
  const number = /^\d{1,2}$/.test(upper) ? Number(upper) : 0
  const lower = input.text.toLowerCase()
  const pick = number >= 1 ? kids[number - 1] : kids.find(kid => kid.title.toLowerCase() === lower)
  if (pick) return goto(ctx, pick.id, `n:${pick.id}`)
  const menu = nodeAt(bot, session.nodeId)
  return invalidStep(ctx, menu ? renderNode(menu, bot.nodes) : [])
}

async function finishBooking(ctx: StepCtx, input: BotInput): Promise<StepResult> {
  const reply = await bookInput(ctx, input)
  return 'invalid' in reply ? invalidStep(ctx, reply.invalid) : reply
}

// seq and after keep the parts of one reply in order: waSend sends an item only once the one before it has gone.
const outboxDoc = (leadId: string, spec: BotSpec, now: number, seq: number, after: string | null): Data => ({
  seq, ...(after ? { after } : {}), leadId, category: 'service', status: 'queued', sendAfter: 0, createdAt: new Date(now).toISOString(), source: 'bot',
  ...(spec.kind === 'text' ? { text: spec.body } : spec.kind === 'interactive' ? { interactive: spec.interactive } : { media: spec.media }),
})

async function loadSettings(db: Firestore) {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { waBot?: unknown; whatsapp?: unknown; website?: unknown; googleAds?: unknown; lists?: unknown } | undefined
  return { bot: sanitizeBot(doc?.waBot), whatsapp: sanitizeWhatsApp(doc?.whatsapp), website: sanitizeWebsite(doc?.website), googleAdsAssignees: sanitizeGoogleAds(doc?.googleAds).assignees, doneVisitStatuses: new Set(sanitizeLists(doc?.lists).visitStatuses.filter(item => item.state === 'done').map(item => item.id)) }
}

// One transaction per inbound message: session, outbox replies and activity all commit together or not at all.
export async function handleBotInbound(db: Firestore, wamid: string, message: Data, now = Date.now()): Promise<BotOutcome> {
  const leadId = typeof message.leadId === 'string' ? message.leadId : ''
  const key = typeof message.phoneKey === 'string' ? message.phoneKey : ''
  if (message.direction !== 'in' || !leadId || !key) return 'skip'
  const { bot, whatsapp, website, googleAdsAssignees, doneVisitStatuses } = await loadSettings(db)
  if (!bot.enabled) return 'off'
  if (bot.testNumbers.length && !bot.testNumbers.map(phoneKey).includes(key)) return 'skip'
  const body = typeof message.text === 'string' ? message.text.trim() : ''
  const upper = body.toUpperCase()
  const word = upper.replace(/[^\p{L}\p{N} ]/gu, '').trim()
  if (whatsapp.optOutKeywords.includes(word) || whatsapp.optInKeywords.includes(word)) return 'skip'
  const input: BotInput = { text: body, upper, replyId: typeof message.replyId === 'string' ? message.replyId : '' }

  const sessionRef = db.doc(`wa_bot_sessions/${key}`)
  return db.runTransaction(async (tx): Promise<BotOutcome> => {
    const [sessionSnap, leadSnap, optOutSnap] = await Promise.all([tx.get(sessionRef), tx.get(db.doc(`crm_leads/${leadId}`)), tx.get(db.doc(`wa_optouts/${key}`))])
    const lead = leadSnap.data() as Data | undefined
    if (!lead || optOutSnap.exists || optedOut(lead)) return 'skip'
    const stored = sessionSnap.data() as BotSession | undefined
    if (stored?.processed?.includes(wamid)) return 'duplicate'
    // Another lead on the same number starts clean (its opt-in question and pause are its own).
    const session: BotSession = stored?.leadId === leadId ? { ...fresh(leadId), ...stored } : { ...fresh(leadId), processed: stored?.processed ?? [] }
    const writes: Array<(tx: Transaction) => void> = []
    const track = { processed: [...session.processed, wamid].slice(-20), lastWamid: wamid, updatedAt: now, leadId }

    if (session.pausedUntil > now) {
      tx.set(sessionRef, track, { merge: true })
      return 'paused'
    }
    const resumed = session.pausedBy !== null
    const expired = !stored || now - session.updatedAt > bot.sessionTtlHours * HOUR || session.leadId !== leadId || !session.nodeId
    const ctx: StepCtx = { db, tx, bot, website, doneVisitStatuses, googleAdsAssignees, lead, leadId, key, wamid, now, session, write: apply => void writes.push(apply) }
    const result = await step(ctx, input, expired || resumed)
    // A resumed or expired session restarts; clear the pause marker either way.
    tx.set(sessionRef, { ...track, ...(resumed ? { pausedUntil: 0, pausedBy: null } : {}), ...result.session }, { merge: true })
    // The pause has ended and the bot is answering again: clear the lead's mirror of it.
    if (resumed) tx.update(db.doc(`crm_leads/${leadId}`), { waBotPausedUntil: 0 })
    writes.forEach(apply => apply(tx))
    const outboxId = (index: number) => sha(`bot:${wamid}:${index}`)
    // The brand footer (K-RERA line) goes on every interactive message, wherever it was built.
    const footer = bot.brand.footer
    const specs = result.specs.map((spec): BotSpec => (footer && spec.kind === 'interactive' && !spec.interactive.footer ? { ...spec, interactive: { ...spec.interactive, footer } } : spec))
    specs.forEach((spec, index) => tx.create(db.doc(`wa_outbox/${outboxId(index)}`), outboxDoc(leadId, spec, now, index, index ? outboxId(index - 1) : null)))
    const label = result.nodeId && nodeAt(bot, result.nodeId)?.title
    tx.create(db.doc(`lead_activities/bot-${sha(wamid)}`), {
      lead_id: leadId, at: new Date(now).toISOString(), kind: 'whatsapp', body: `Bot: ${label || result.choice}`,
      author_email: AUTHOR, author_name: 'WhatsApp Bot', edited_at: null, meta: { bot: true, nodeId: result.nodeId, choice: result.choice },
    })
    return 'replied'
  }).catch((error: unknown) => {
    // A replay after the session was reset finds the reply docs already there: the step ran before.
    if ((error as { code?: unknown }).code === 6 || /ALREADY_EXISTS/.test(String((error as Error).message))) return 'duplicate'
    throw error
  })
}

export const waBotOnInbound = onDocumentCreated('wa_messages/{wamid}', async event => {
  const message = event.data?.data()
  if (message?.direction === 'in') await handleBotInbound(getFirestore(), event.params.wamid, message)
})
