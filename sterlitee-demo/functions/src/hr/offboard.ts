import '../options'
// One routine for every way an employee leaves: lock the account, remove access, hand over open CRM work, mark them exited.
import { getAuth } from 'firebase-admin/auth'
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { execEmailFor } from '../leadIntake'
import { isOwnerEmail, normaliseEmail } from '../lib'
import { sanitizeLists } from '../crm/listsLib'
import { requireActor, requireHr } from './auth'
import { istDate, loadEmployees } from './store'

const FALLBACK_FINAL_STATUSES = ['pre-not-interested', 'pre-false-enquiry', 'sm-sold', 'sm-lost']
// Lost or cancelled deals are finished too, whatever the stage list calls them.
const isClosedStage = (closedStages: Set<string>, stage: string) => closedStages.has(stage) || /lost|cancel/i.test(stage)
const OPEN_VISIT_STATUSES = ['Scheduled', 'Rescheduled']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

// Shared by adminSetDisabled and offboarding so a deactivation always also ends the signed-in sessions.
export async function setAccountDisabled(email: string, disabled: boolean): Promise<void> {
  const auth = getAuth()
  let user
  try {
    user = await auth.getUserByEmail(email)
  } catch (error) {
    // Google-only invitees have no Auth user yet; the allowlist change covers them.
    if ((error as { code?: string }).code === 'auth/user-not-found') return
    throw error
  }
  await auth.updateUser(user.uid, { disabled })
  if (disabled) await auth.revokeRefreshTokens(user.uid)
}

type Overlay = Record<string, unknown>

export type OffboardResult = { email: string; reassignedTo: string; moved: { leads: number; deals: number; tasks: number; visits: number }; alreadyExited: boolean }

export async function offboardEmployee(db: Firestore, input: { email: string; reassignTo?: string }): Promise<OffboardResult> {
  const email = normaliseEmail(input.email)
  if (!email || isOwnerEmail(email)) throw new HttpsError('failed-precondition', 'This account cannot be offboarded')
  const employees = await loadEmployees(db)
  const employee = Object.values(employees).find(item => (item.email ?? '').toLowerCase() === email)
  const managerEmail = (employee?.managerEmail ?? '').toLowerCase()
  const manager = (employee?.managerEmpId ? employees[employee.managerEmpId] : undefined) ?? (managerEmail ? Object.values(employees).find(item => (item.email ?? '').toLowerCase() === managerEmail) : undefined)
  const target = (input.reassignTo ?? '').trim() || manager?.crmName || manager?.name || ''

  await setAccountDisabled(email, true)

  const stamp = new Date().toISOString()
  return db.runTransaction(async (tx: Transaction) => {
    const collections = { leads: 'crm_leads', deals: 'crm_deals', visits: 'crm_visits', tasks: 'crm_tasks' } as const
    const [access, settings, crmSettings, ...owned] = await Promise.all([
      tx.get(db.doc('shared_documents/access')),
      tx.get(db.doc('shared_documents/lead_settings')),
      tx.get(db.doc('shared_documents/crm_settings')),
      ...Object.values(collections).map(name => tx.get(db.collection(name))),
    ])
    const allowlistRef = db.doc(`allowlist/${email}`)
    const exitRef = db.doc(`hr_exits/${employee?.id ?? '_'}`)
    const exit = employee ? await tx.get(exitRef) : null
    const alreadyExited = employee?.status === 'exited'

    const finalIds = new Set(rowsOfStatuses(settings.data()) ?? FALLBACK_FINAL_STATUSES)
    // Closed stages are the ones the admin flagged closed; no settings document gives the built-in default (Possession).
    const closedStages = new Set(sanitizeLists((crmSettings.data() as { doc?: { lists?: unknown } } | undefined)?.doc?.lists).dealStages.filter(item => item.closed).map(item => item.id))
    const moved = { leads: 0, deals: 0, tasks: 0, visits: 0 }
    const writes: [FirebaseFirestore.DocumentReference, Record<string, unknown>][] = []
    const managerName = manager?.crmName || manager?.name || ''
    const targetEmail = (target && execEmailFor(access.data(), target)) || (target && target === managerName ? normaliseEmail(manager?.email) : '')
    if (targetEmail && targetEmail !== email) {
      const isOpen: Record<keyof typeof moved, (row: Overlay) => boolean> = {
        leads: row => !finalIds.has(String(row.status)),
        deals: row => !isClosedStage(closedStages, String(row.stage)),
        visits: row => OPEN_VISIT_STATUSES.includes(String(row.status)),
        tasks: row => row.status === 'Open' || row.status === undefined,
      }
      Object.keys(collections).forEach((key, index) => {
        for (const row of owned[index].docs) {
          // Compared case-insensitively here because Firestore equality cannot be, and a few legacy rows may hold mixed case.
          if (String(row.data().execEmail ?? '').trim().toLowerCase() !== email || !isOpen[key as keyof typeof moved](row.data())) continue
          moved[key as keyof typeof moved] += 1
          writes.push([row.ref, { exec: target, execEmail: targetEmail }])
        }
      })
    }

    const accessData = access.data()
    const accessDoc = (accessData?.doc ?? {}) as Record<string, unknown>
    const overrides = isRecord(accessDoc.overrides) ? accessDoc.overrides : {}
    if (access.exists && (overrides[email] as { status?: string } | undefined)?.status !== 'Deactivated') {
      writes.push([access.ref, { ...accessData, doc: { ...accessDoc, overrides: { ...overrides, [email]: { ...(isRecord(overrides[email]) ? (overrides[email] as object) : {}), status: 'Deactivated' } } }, updatedAt: stamp }])
    }

    for (const [ref, data] of writes) tx.update(ref, data)
    tx.delete(allowlistRef)
    if (employee && !alreadyExited) {
      tx.update(db.doc(`hr_employees/${employee.id}`), { status: 'exited', exitedAt: Date.now(), lastWorkingDay: employee.lastWorkingDay || istDate(Date.now()) })
      if (exit?.exists) tx.set(exitRef, { status: 'exited', exitedAt: Date.now() }, { merge: true })
    }
    return { email, reassignedTo: target, moved, alreadyExited }
  })
}

function rowsOfStatuses(stored: Record<string, unknown> | undefined): string[] | null {
  const statuses = (stored?.doc as { statuses?: unknown } | undefined)?.statuses
  if (!Array.isArray(statuses)) return null
  const finals = statuses.filter(item => isRecord(item) && item.isFinal === true).map(item => String((item as Overlay).id))
  return finals.length ? finals : null
}

export const hrOffboard = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  requireHr(actor)
  const data = (request.data ?? {}) as { email?: unknown; reassignTo?: unknown }
  const email = normaliseEmail(data.email)
  if (!email) throw new HttpsError('invalid-argument', 'Email is required')
  if (email === actor.email) throw new HttpsError('failed-precondition', 'You cannot offboard yourself')
  return offboardEmployee(db, { email, reassignTo: typeof data.reassignTo === 'string' ? data.reassignTo : undefined })
})
