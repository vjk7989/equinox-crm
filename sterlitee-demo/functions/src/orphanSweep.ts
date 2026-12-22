import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { isPortalToken } from './hr/auth'
import { isArchivedLead } from './archived'
import { chooseAssignee } from './assignStore'
import { sanitizeAssign } from './crm/assignLib'
import { parseStatusRules } from './crm/leadTriggersLib'
import { execEmailFor } from './leadIntake'
import { sanitizeGoogleAds } from './googleAdsLib'
import { googleBlocked, isOwnerEmail, normaliseEmail, OWNER_EMAIL } from './lib'
import { sanitizeWebsite } from './websiteLib'

const AUTHOR = 'system:orphan-sweep'
export const ORPHAN_REASON = 'Owner deactivated / held by admin'
type Row = Record<string, unknown>
type Pick = (pointer: number) => Promise<{ exec: string; nextIndex: number }>
export type OrphanMove = { id: string; from: string; to: string; toEmail: string }

const text = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

// Emails whose open leads should be moved: admins/owners, and people who are Deactivated or removed.
export function orphanEmails(accessDoc: unknown, adminEmails: Iterable<string> = []): Set<string> {
  const data = (accessDoc as { doc?: { users?: unknown; overrides?: unknown; removed?: unknown } } | null | undefined)?.doc
  const overrides = typeof data?.overrides === 'object' && data.overrides !== null ? (data.overrides as Record<string, Row>) : {}
  const out = new Set<string>()
  for (const email of adminEmails) if (text(email)) out.add(text(email))
  for (const item of Array.isArray(data?.removed) ? data.removed : []) if (text(item)) out.add(text(item))
  for (const user of Array.isArray(data?.users) ? (data.users as Row[]) : []) {
    const email = text(user?.email)
    if (!email) continue
    const override = overrides[email]
    const role = text(override?.roleId) || text(user?.roleId)
    const status = text(override?.status) || text(user?.status)
    if (status === 'deactivated' || role === 'admin' || role === 'owner') out.add(email)
  }
  return out
}

const isHeld = (lead: Row, orphans: ReadonlySet<string>) => orphans.has(text(lead.execEmail)) || (!text(lead.execEmail) && text(lead.exec) === 'admin')

// Pure planner. Open = not final, not archived. Each orphan lead takes one pick; the pointer advances once per lead.
export async function planOrphans(leads: { id: string; data: Row }[], orphans: ReadonlySet<string>, finals: ReadonlySet<string>, pick: Pick, pointer: number, emailOf: (name: string) => string): Promise<{ moves: OrphanMove[]; nextIndex: number }> {
  const moves: OrphanMove[] = []
  let next = pointer
  const held = leads.filter(lead => !isArchivedLead(lead.data) && !finals.has(String(lead.data.status ?? '')) && isHeld(lead.data, orphans)).sort((a, b) => a.id.localeCompare(b.id))
  for (const lead of held) {
    const chosen = await pick(next)
    const toEmail = emailOf(chosen.exec)
    if (!chosen.exec || !toEmail || orphans.has(toEmail.toLowerCase())) break
    next = chosen.nextIndex
    moves.push({ id: lead.id, from: String(lead.data.exec ?? '') || String(lead.data.execEmail ?? ''), to: chosen.exec, toEmail })
  }
  return { moves, nextIndex: next }
}

async function plan(db: Firestore, now = new Date()) {
  const [settingsSnap, accessSnap, rulesSnap, websiteInteg, adsInteg, allowlist] = await Promise.all([
    db.doc('shared_documents/crm_settings').get(), db.doc('shared_documents/access').get(), db.doc('shared_documents/lead_settings').get(),
    db.doc('integrations/website').get(), db.doc('integrations/googleAds').get(), db.collection('allowlist').get(),
  ])
  const doc = (settingsSnap.data() as { doc?: { assignment?: unknown; website?: unknown; googleAds?: unknown } } | undefined)?.doc
  if (!sanitizeAssign(doc?.assignment).reclaimOrphans) return { enabled: false as const, moves: [] as OrphanMove[] }
  const access = accessSnap.data()
  const admins = [...allowlist.docs.filter(row => text(row.data().role) === 'admin').map(row => row.id)]
  const orphans = orphanEmails(access, admins)
  orphans.add(OWNER_EMAIL)
  const names = sanitizeWebsite(doc?.website).assignees ?? sanitizeGoogleAds(doc?.googleAds).assignees ?? adsInteg.data()?.assignees
  const assignees = (Array.isArray(names) ? names : []).filter((name): name is string => typeof name === 'string' && !!name)
    .filter(name => { const email = execEmailFor(access, name, true); return !!email && !orphans.has(email.toLowerCase()) })
  const finals = new Set(parseStatusRules(rulesSnap.data()).filter(rule => rule.isFinal).map(rule => rule.id))
  const leads = (await db.collection('crm_leads').get()).docs.map(row => ({ id: row.id, data: row.data() as Row }))
  const pointer = Number(websiteInteg.data()?.nextIndex) || 0
  const result = await planOrphans(leads, orphans, finals, next => chooseAssignee(db, assignees, next, new Set<string>(), access, now), pointer, name => execEmailFor(access, name, true))
  return { enabled: true as const, ...result, orphans, finals }
}

async function apply(db: Firestore, now = new Date()) {
  const result = await plan(db, now)
  if (!result.enabled || !result.moves.length) return result
  for (const move of result.moves) {
    const leadRef = db.doc(`crm_leads/${move.id}`)
    // Re-check inside the write so a lead that was handed on meanwhile is not taken back.
    await db.runTransaction(async tx => {
      const fresh = await tx.get(leadRef)
      if (!fresh.exists || isArchivedLead(fresh.data()) || !isHeld(fresh.data() as Row, result.orphans) || result.finals.has(String(fresh.data()?.status ?? ''))) return
      tx.update(leadRef, { exec: move.to, execEmail: move.toEmail, updatedBy: AUTHOR })
      tx.create(db.collection('lead_activities').doc(), {
        lead_id: move.id, at: now.toISOString(), kind: 'system', author_email: AUTHOR, author_name: 'System',
        body: `Reassigned from ${move.from} to ${move.to} by ${AUTHOR}. Reason: ${ORPHAN_REASON}`, meta: { reassign: true, orphanSweep: true, to: move.toEmail }, edited_at: null,
      })
    })
  }
  await db.doc('integrations/website').set({ nextIndex: result.nextIndex }, { merge: true })
  return result
}

export const orphanLeadSweep = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 }, async () => {
  await apply(getFirestore())
})

// Admin only: what the sweep would do now, with nothing written. Ids only.
export const orphanSweepDryRun = onCall(async request => {
  const token = request.auth?.token
  const email = normaliseEmail(token?.email)
  const db = getFirestore()
  const allowed = !!token && token.email_verified === true && !!email && !isPortalToken(token) && !googleBlocked(token) && (isOwnerEmail(email) || (await db.doc(`allowlist/${email}`).get()).data()?.role === 'admin')
  if (!allowed) throw new HttpsError('permission-denied', 'Admins only')
  const result = await plan(db)
  return { enabled: result.enabled, moves: result.moves.map(move => ({ id: move.id, to: move.to })) }
})
