// Who may receive a scheduled report: asked when it is built and again when the mail goes out.
import { createHash } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import type { Actor } from '../hr/auth'
import { OWNER_EMAIL } from '../lib'
import { mayRunAdSync } from '../metaAdsLib'
import { roleMayExport } from '../security/exportPermitLib'
import { goneEmails } from '../tasks/access'
import { accessOf } from './access'
import { sanitizeCommand, type Block } from './commandLib'

type Row = Record<string, unknown>

// Kept on the queued mail. `access` is what the person could read when the file was built.
export type ReportRef = { scheduleId: string; date: string; blocks: Block[]; access: string }

// The person as they stand now, or null when they have left or lost access.
export async function staffActor(db: Firestore, email: string, gone: Set<string>): Promise<Actor | null> {
  if (gone.has(email)) return null
  if (email === OWNER_EMAIL) return { email, isAdmin: true, isHr: true, role: 'admin' }
  const role = String((await db.doc(`allowlist/${email}`).get()).data()?.role ?? '')
  return role && role !== 'gre-desk' ? { email, isAdmin: role === 'admin', isHr: role === 'admin', role } : null
}

// Changes whenever the person's role, scope or right to see or export one of the blocks does.
export async function accessStamp(db: Firestore, actor: Actor, blocks: Block[]): Promise<string> {
  const doc = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc ?? {}) as Row
  const { security, ...scope } = await accessOf(db, actor, doc)
  const command = sanitizeCommand(doc.command)
  const allowed = blocks.map(block => (actor.isAdmin || command.blocks[block].includes(actor.role)) && roleMayExport(security, `report-${block}`, actor))
  return JSON.stringify([actor.role, scope, mayRunAdSync(actor.role, doc.permissions), blocks, allowed])
}

// One refusal per person, schedule, report and India date, however often the run repeats.
export async function logRefusals(db: Firestore, entry: { by: string; role: string; at: string }, scheduleId: string, date: string, refused: { block: Block; rows: number }[]): Promise<void> {
  for (const { block, rows } of refused) {
    const id = createHash('sha1').update(`${scheduleId}:${date}:${entry.by}:${block}`).digest('hex')
    try {
      await db.doc(`export_log/report-refused-${id}`).create({ ...entry, dataset: `report-${block}`, rows, permitted: false })
    } catch (error) {
      if ((error as { code?: unknown }).code !== 6) throw error
    }
  }
}

// False, and logged, when the person may no longer receive the file already built.
export async function mayStillReceive(db: Firestore, email: string, report: ReportRef, now: number): Promise<boolean> {
  const actor = await staffActor(db, email, await goneEmails(db))
  if (actor && (await accessStamp(db, actor, report.blocks)) === report.access) return true
  await logRefusals(db, { by: email, role: actor?.role ?? '', at: new Date(now).toISOString() }, report.scheduleId, report.date, report.blocks.map(block => ({ block, rows: 0 })))
  return false
}
