import './options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { staffRoles } from './crm/assignLib'
import { requireActor } from './hr/auth'
import { execEmailFor, phoneKey } from './leadIntake'
import { normaliseEmail } from './lib'
import type { StepCtx, StepResult } from './waBot'
import { nodeAt } from './waBotBook'
import { sanitizeBot, type WaBotSettings } from './waBotLib'

const IST_OFFSET_MS = 5.5 * 3600_000
const DAY_MS = 86_400_000
const HOUR_MS = 3600_000
const TASK_MINUTES = 15
const AUTHOR = 'whatsapp@sterlitee.com'
const sha = (value: string) => createHash('sha1').update(value).digest('hex')
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))

// Business hours are IST; the end time is exclusive. `next` is now when open, else the next opening.
export function hoursState(now: number, hours: WaBotSettings['businessHours']): { open: boolean; next: number } {
  const ist = now + IST_OFFSET_MS
  const day = Math.floor(ist / DAY_MS)
  const minute = (ist - day * DAY_MS) / 60_000
  const start = minutes(hours.start)
  const worksOn = (index: number) => hours.days.includes(new Date(index * DAY_MS).getUTCDay())
  const end = minutes(hours.end)
  // start > end is an overnight window (its small hours belong to the previous day); start == end is a zero-length window and stays closed.
  const open = start < end ? worksOn(day) && minute >= start && minute < end : start === end ? false : (worksOn(day) && minute >= start) || (worksOn(day - 1) && minute < end)
  if (open) return { open: true, next: now }
  for (let ahead = 0; ahead <= 7; ahead++) {
    if (worksOn(day + ahead) && (ahead > 0 || minute < start)) return { open: false, next: (day + ahead) * DAY_MS + start * 60_000 - IST_OFFSET_MS }
  }
  return { open: false, next: now + DAY_MS }
}

// Pauses the bot, tells the team once, and answers: the reply text in hours, the off-hours text plus a call task otherwise.
export async function startHandover(ctx: StepCtx, by: 'customer' | 'invalid', nodeId: string, choice: string): Promise<StepResult> {
  const { bot, db, lead, leadId, now, wamid } = ctx
  const accessSnap = await ctx.tx.get(db.doc('shared_documents/access'))
  const access = accessSnap.data()
  const name = String(lead.name ?? '')
  const owner = String(lead.exec ?? '')
  const ownerEmail = String(lead.execEmail ?? '') || execEmailFor(access, owner, true)
  const admins = bot.handover.notify === 'owner_admins' ? Object.entries(staffRoles(access)).filter(([, role]) => role === 'admin').map(([person]) => execEmailFor(access, person, true)) : []
  const recipients = [...new Set([ownerEmail, ...admins].map(email => email.toLowerCase()).filter(Boolean))]
  const state = hoursState(now, bot.businessHours)
  const pausedUntil = now + bot.handover.pauseHours * HOUR_MS
  const at = new Date(now).toISOString()
  ctx.write(tx => {
    tx.update(db.doc(`crm_leads/${leadId}`), { waBotPausedUntil: pausedUntil })
    recipients.forEach((toEmail, index) => tx.create(db.doc(`notifications/wa-ho-${sha(wamid).slice(0, 12)}-${index}`), { toEmail, kind: 'wa_handover', leadId, title: `${name || 'A customer'} asked for a person on WhatsApp`, at, read: false }))
    tx.create(db.doc(`lead_activities/bot-ho-${sha(wamid)}`), {
      lead_id: leadId, at, kind: 'note', author_email: AUTHOR, author_name: 'WhatsApp Bot', edited_at: null, meta: { bot: true, handover: by },
      body: by === 'customer' ? 'Customer asked for a person' : 'Bot handed over after replies it did not understand',
    })
    if (!state.open) {
      tx.create(db.doc(`crm_tasks/T-WA-HO-${sha(wamid).slice(0, 10)}`), {
        title: `Call: ${name || 'customer'} asked for a person`, kind: 'call', leadId, lead: name, exec: owner, execEmail: ownerEmail, project: String(lead.project ?? ''),
        start: new Date(state.next).toISOString(), end: new Date(state.next + TASK_MINUTES * 60_000).toISOString(), status: 'Open', notes: 'Asked for a person on WhatsApp outside business hours', created: FieldValue.serverTimestamp(),
      })
    }
  })
  return {
    session: { pausedUntil, pausedBy: by, step: 'menu', draft: null, invalid: 0 },
    specs: [{ kind: 'text', body: state.open ? (nodeAt(bot, nodeId)?.kind === 'handover' && nodeAt(bot, nodeId)?.text) || bot.handover.replyText : bot.offHoursText }], choice, nodeId,
  }
}

// The owner, an admin or marketing can hand the chat back to the bot before the pause ends.
export async function resumeBot(db: Firestore, request: CallableRequest<unknown>, now = Date.now()): Promise<{ ok: true }> {
  const actor = await requireActor(db, request)
  const leadId = String(((request.data ?? {}) as { leadId?: unknown }).leadId ?? '').trim()
  if (!leadId || leadId.includes('/')) throw new HttpsError('invalid-argument', 'Lead is required')
  const lead = (await db.doc(`crm_leads/${leadId}`).get()).data() as Record<string, unknown> | undefined
  const isOwner = !!lead && normaliseEmail(lead.execEmail) === actor.email
  if (!['admin', 'marketing'].includes(actor.role) && !isOwner) throw new HttpsError('permission-denied', 'Only the owner, an admin or marketing can resume the bot')
  if (!lead) throw new HttpsError('not-found', 'Unknown lead')
  const key = String(lead.phoneKey ?? '') || phoneKey(String(lead.phone ?? ''))
  const ref = db.doc(`wa_bot_sessions/${key}`)
  if ((await ref.get()).exists) {
    // Clearing nodeId makes the next message start from the welcome menu.
    await db.doc(`crm_leads/${leadId}`).update({ waBotPausedUntil: 0 })
    await ref.update({ pausedUntil: 0, pausedBy: null, nodeId: '', step: 'menu', draft: null, invalid: 0 })
    await db.collection('lead_activities').doc().create({ lead_id: leadId, at: new Date(now).toISOString(), kind: 'note', author_email: actor.email, author_name: actor.email, body: 'Bot resumed', meta: { bot: true }, edited_at: null })
  }
  return { ok: true }
}

export const waBotResume = onCall(async request => resumeBot(getFirestore(), request))

// A person replying in the chat takes over: the pause starts or is extended.
export async function extendPause(db: Firestore, lead: Record<string, unknown>, now: number): Promise<void> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { waBot?: unknown } | undefined
  const bot = sanitizeBot(doc?.waBot)
  if (!bot.enabled) return
  const ref = db.doc(`wa_bot_sessions/${String(lead.phoneKey ?? '') || phoneKey(String(lead.phone ?? ''))}`)
  const snap = await ref.get()
  if (!snap.exists) return
  const current = Number((snap.data() as { pausedUntil?: unknown }).pausedUntil) || 0
  const pausedUntil = Math.max(current, now + bot.handover.pauseHours * HOUR_MS)
  await ref.update({ pausedUntil, pausedBy: 'staff' })
  // Lead docs carry their own id; the mirror lets the lead thread show the pause.
  if (typeof lead.id === 'string' && lead.id) await db.doc(`crm_leads/${lead.id}`).update({ waBotPausedUntil: pausedUntil })
}
