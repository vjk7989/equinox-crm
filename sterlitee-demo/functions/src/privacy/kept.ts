// The records outside the lead's own that an erase has to answer for. What is tied to the person by an id is cleared;
// what is only found by text may be someone else's, so it is listed for a person to check.
import { FieldPath, FieldValue, type Firestore, type Query } from 'firebase-admin/firestore'
import { emailOf, personalFields, phoneKeyOf, valuesAt } from './privacyLib'
import type { Entry, Found, Plan, Row } from './store'

const PAGE = 1000

async function eachDoc(query: Query, visit: (id: string, row: Row, path: string) => void): Promise<void> {
  const ordered = query.orderBy(FieldPath.documentId()).limit(PAGE)
  for (let after: unknown; ;) {
    const page = (await (after ? ordered.startAfter(after) : ordered).get()).docs
    for (const snap of page) visit(snap.id, snap.data() as Row, snap.ref.path)
    if (page.length < PAGE) return
    after = page[page.length - 1]
  }
}

type Reached = { phone: string; email: string }
// Whether their number or email is written anywhere in the record.
const mentions = (row: Row, reached: Reached[]) => {
  const words = JSON.stringify(row).toLowerCase()
  const digits = words.replace(/(?<=\d)[\s\-().]+(?=\d)/g, '')
  return reached.some(({ phone, email }) => (!!phone && digits.includes(phone)) || (!!email && words.includes(email)))
}

// A full name as whole words: "Asha Rao" is not in "Natasha Raoji". One word alone is too common to go by.
const wholeNames = (names: unknown[]) => {
  const all = names.map(name => JSON.stringify(String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')).slice(1, -1)).filter(name => name.includes(' '))
  const found = all.length ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${[...new Set(all)].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'u') : null
  return (row: unknown) => !!found && found.test(JSON.stringify(row).toLowerCase().replace(/\\[ntr]/g, ' ').replace(/\s+/g, ' '))
}

const byHand = (what: string) => `${what} is kept, with what was written in it. Check it by hand.`
const byLaw = (what: string) => `${what} is kept by law.`
// Tied to the person by booking, customer or deal, or naming them.
const LINKED: [string, string][] = [
  ['crm_design_changes', byHand('A change request')], ['crm_service_requests', byHand('A service request')],
  ['crm_payments', byLaw('A payment record')], ['crm_receipts', byLaw('A receipt')], ['crm_demands', byLaw('A payment demand')],
  ['crm_refunds', byLaw('A refund record')], ['crm_documents', byLaw('A document issued to them')], ['crm_commissions', byLaw('A commission record')],
]
const MENTIONED: [string, string][] = [
  ['workflow_runs', byHand('A workflow')], ['work_reports', byHand('A work report')], ['shared_documents', byHand('An older shared copy')],
  ['crm_units', byHand('A villa record')],
  ['wa_stats', 'The day\'s sending count is kept for the sending limit. It holds the number only.'],
  ['wa_optouts', 'Kept so that no message is ever sent to this number again.'],
]

export type Theirs = {
  who: Reached; leads: Found[]; applicants: Row[]; bookings: Found[]
  leadIds: Set<string>; customerIds: string[]; dealIds: string[]
  // Customers and deals that are this person's own, not just ones they appear on.
  ownCustomers: string[]; ownDeals: string[]
  // What the plan already erases, and what it already keeps with a reason of its own.
  erasing: Entry[]; why: Record<string, string>
}

const STILL_MAKES = ' It goes on making tasks with this name until someone changes it.'

// open: what is listed and will go on writing the person down, so the erase cannot be called complete.
export async function keptElsewhere(db: Firestore, theirs: Theirs): Promise<{ kept: [string, string][]; cleared: Entry[]; open: string[] }> {
  const { leadIds, why } = theirs
  const reached = [
    theirs.who,
    ...theirs.leads.flatMap(({ row }) => [{ email: emailOf(row.email), phone: phoneKeyOf(row.phone) }, { email: '', phone: phoneKeyOf(row.altPhone) }]),
    ...theirs.applicants.map(applicant => ({ email: emailOf(applicant.email), phone: phoneKeyOf(applicant.phone) })),
  ]
  const byName = wholeNames([...theirs.leads.map(({ row }) => row.name), ...theirs.applicants.map(applicant => applicant.name)])
  const named = (row: unknown) => mentions(row as Row, reached) || byName(row)
  const customers = new Set(theirs.customerIds)
  const deals = new Set(theirs.dealIds)
  const bookings = new Set(theirs.bookings.map(booking => booking.id))
  const units = new Set(theirs.bookings.map(booking => String(booking.row.unitId ?? '')).filter(Boolean))
  const linked = (row: Row) => bookings.has(String(row.bookingId)) || customers.has(String(row.customerId)) || deals.has(String(row.dealId))
  const ownCustomers = new Set(theirs.ownCustomers)
  const ownDeals = new Set(theirs.ownDeals)
  const ownBookings = new Set(theirs.bookings.filter(({ row }) => ownCustomers.has(String(row.customerId)) || ownDeals.has(String(row.dealId))).map(booking => booking.id))
  const own = (row: Row) => ownBookings.has(String(row.bookingId)) || ownCustomers.has(String(row.customerId))
  const erasing = new Set(theirs.erasing.map(entry => `${entry.c}/${entry.id}`))
  const kept = new Map<string, string>()
  const list = (path: string, reason: string) => { if (!erasing.has(path) && !why[path]) kept.set(path, reason) }
  const cleared: Entry[] = []
  // Payments, refunds and the like on their own booking or customer.
  const ownRecords = new Set<string>()

  const pass = async (name: string, reason: string, tied: (row: Row) => boolean) =>
    eachDoc(db.collection(name), (id, row) => { if (tied(row) || named(row)) list(`${name}/${id}`, reason) })
  for (const [name, reason] of LINKED) {
    await eachDoc(db.collection(name), (id, row) => {
      if (own(row)) ownRecords.add(id)
      // The missing-papers line names the applicants.
      if (name === 'crm_documents' && own(row) && Array.isArray(row.kycMissing) && row.kycMissing.length) cleared.push({ c: name, id, f: ['kycMissing'] })
      if (linked(row) || named(row)) list(`${name}/${id}`, reason)
    })
  }
  await Promise.all([
    ...MENTIONED.map(([name, reason]) => pass(name, reason, () => false)),
    pass('unit_events', byHand('A villa history entry'), row => units.has(String(row.unitId))),
    pass('attribution_log', byHand('A partner change'), row => leadIds.has(String(row.leadId))),
    eachDoc(db.collection('user_views'), (id, row) => { if (named(row.views)) list(`user_views/${id}`, byHand('A saved search')) }),
  ])
  await eachDoc(db.collection('crm_bank_lines'), (id, row) => {
    if (kept.has(String(row.match)) || named(row)) list(`crm_bank_lines/${id}`, byLaw('A bank statement line'))
  })

  // Tasks of their leads are erased, with the history and comments under them. Any other task is only listed.
  const theirTasks = new Set(theirs.erasing.filter(entry => entry.c === 'crm_tasks').map(entry => entry.id))
  await eachDoc(db.collection('crm_tasks').select('leadId', 'lead', 'title', 'notes'), (id, row) => {
    if (leadIds.has(String(row.leadId ?? ''))) theirTasks.add(id)
    else if (named(row)) list(`crm_tasks/${id}`, byHand('A task'))
  })
  const under = (name: string, field: string) => eachDoc(db.collectionGroup(name).select(field), (_, row, path) => {
    const [collection, taskId] = path.split('/')
    if (collection === 'crm_tasks' && !theirTasks.has(taskId) && named(row)) list(`crm_tasks/${taskId}`, byHand('A task'))
  })
  await Promise.all([under('history', 'changes'), under('comments', 'text')])

  // The notes under a deal of theirs go with it.
  for (const dealId of theirs.ownDeals.filter(id => !why[`crm_deals/${id}`])) {
    await eachDoc(db.collection(`crm_deals/${dealId}/negotiations`), (id, row) => { if (row.note) cleared.push({ c: `crm_deals/${dealId}/negotiations`, id, f: ['note'] }) })
  }

  const open: string[] = []
  const today = new Date().toISOString().slice(0, 10)
  await eachDoc(db.collection('task_recurrences'), (id, row) => {
    const path = `task_recurrences/${id}`
    const f = personalFields({ personal: ['title', 'notes'] }, row)
    if (leadIds.has(String(row.leadId)) || ownCustomers.has(String(row.customerId))) {
      if (f.length || !row.paused) cleared.push({ c: 'task_recurrences', id, f })
    } else if (named(row)) {
      const running = !row.paused && !(row.endDate && String(row.endDate) < today)
      list(path, byHand('A repeating task') + (running ? STILL_MAKES : ''))
      if (running && kept.has(path)) open.push(path)
    }
  })

  // An approval about any of their records, or naming them. Only one about a record tied by id ties an alert to them.
  const tiedIds = new Set([...[...erasing].map(path => path.split('/')[1]), ...leadIds, ...ownCustomers, ...ownDeals, ...ownBookings, ...ownRecords])
  const subjects = new Set([...[...kept.keys()].map(path => path.split('/')[1]), ...tiedIds, ...customers, ...deals, ...bookings, ...units])
  const ownApprovals = new Set<string>()
  await eachDoc(db.collection('approvals'), (id, row) => {
    if (tiedIds.has(String(row.subjectId))) ownApprovals.add(id)
    if (subjects.has(String(row.subjectId)) || named(row)) list(`approvals/${id}`, byHand('An approval'))
  })

  // Staff alerts with no lead. One tied to them loses its words; one that only names them is listed.
  const emails = new Set(reached.map(one => one.email).filter(Boolean))
  const answered = theirs.erasing.filter(entry => entry.c === 'questionnaire_responses').map(entry => `notifications/q-${entry.id}-`)
  await Promise.all(['notifications', 'mail_outbox'].map(c => eachDoc(db.collection(c), (id, row, path) => {
    if (erasing.has(path)) return
    const tied = !row.leadId && (own(row) || ownRecords.has(String(row.paymentId)) || ownApprovals.has(String(row.approvalId)) || answered.some(start => path.startsWith(start)))
    // Mail to someone else on the same customer record is not theirs to clear.
    const theirMail = c === 'notifications' || row.staff === true || valuesAt(row, 'to').some(to => emails.has(emailOf(to)))
    const fields = c === 'notifications' ? ['title', 'body'] : ['subject', 'body', 'context', 'attachment', ...(row.staff === true ? [] : ['to'])]
    const f = personalFields({ personal: fields }, row)
    if (tied && theirMail) { if (f.length) cleared.push({ c, id, f }) } else if (named(row)) list(path, byHand('A staff alert'))
  })))
  return { kept: [...kept], cleared, open }
}

// Takes their words out of the history and comments under a task. Safe to run again.
async function clearTask(db: Firestore, taskId: string): Promise<void> {
  const writes: { path: string; patch: Row }[] = []
  await eachDoc(db.collection(`crm_tasks/${taskId}/history`), (_, row, path) => {
    const held = ['lead', 'title', 'notes'].filter(field => (row.changes as Row | undefined)?.[field])
    if (held.length) writes.push({ path, patch: Object.fromEntries(held.map(field => [`changes.${field}`, FieldValue.delete()])) })
  })
  await eachDoc(db.collection(`crm_tasks/${taskId}/comments`), (_, row, path) => {
    if (row.text && row.text !== 'Erased') writes.push({ path, patch: { text: 'Erased' } })
  })
  for (let from = 0; from < writes.length; from += PAGE) await Promise.all(writes.slice(from, from + PAGE).map(({ path, patch }) => db.doc(path).update(patch)))
}

export async function clearTasks(db: Firestore, taskIds: string[]): Promise<void> {
  for (let from = 0; from < taskIds.length; from += 10) await Promise.all(taskIds.slice(from, from + 10).map(taskId => clearTask(db, taskId)))
}

const taskIdsOf = (entries: Entry[]) => entries.filter(entry => entry.c === 'crm_tasks').map(entry => entry.id)

// Before anything else: a run that stopped halfway may have erased a task and not yet what is under it.
export async function clearErasedTasks(db: Firestore, entries: Entry[]): Promise<void> {
  const ids = taskIdsOf(entries)
  const erased = await Promise.all(ids.map(async id => ((await db.doc(`crm_tasks/${id}`).get()).data()?.eraseMark ? id : '')))
  await clearTasks(db, erased.filter(Boolean))
}

export const clearWritten = (db: Firestore, entries: Entry[]) => clearTasks(db, taskIdsOf(entries))

// Every task of their leads, whether or not its own fields still held anything.
export async function clearLeadTasks(db: Firestore, plan: Plan): Promise<void> {
  const ids: string[] = []
  for (let from = 0; from < plan.leadIds.length; from += 30) {
    for (const task of (await db.collection('crm_tasks').where('leadId', 'in', plan.leadIds.slice(from, from + 30)).get()).docs) {
      if (!plan.why[`crm_tasks/${task.id}`]) ids.push(task.id)
    }
  }
  await clearTasks(db, ids)
}
