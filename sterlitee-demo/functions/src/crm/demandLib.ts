// Demand eligibility and reminder scheduling. Pure; dates are IST 'YYYY-MM-DD'.

export interface DemandRow {
  id: string
  balancePaise: number
  needsCertification?: boolean
}
export type SkipReason = 'demanded' | 'needs-certificate' | 'settled'
export interface DemandPlan { eligible: DemandRow[]; skipped: { id: string; reason: SkipReason }[] }

/** certifiedIds: row ids that hold a certificate. demandedIds: rows already on a demand. */
export function planDemand(rows: DemandRow[], certifiedIds: Iterable<string>, demandedIds: Iterable<string>): DemandPlan {
  const cert = new Set(certifiedIds)
  const done = new Set(demandedIds)
  const plan: DemandPlan = { eligible: [], skipped: [] }
  const seen = new Set<string>()
  for (const r of rows) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    if (r.balancePaise <= 0) plan.skipped.push({ id: r.id, reason: 'settled' })
    else if (done.has(r.id)) plan.skipped.push({ id: r.id, reason: 'demanded' })
    else if (r.needsCertification && !cert.has(r.id)) plan.skipped.push({ id: r.id, reason: 'needs-certificate' })
    else plan.eligible.push(r)
  }
  return plan
}

export interface ReminderOffsets { before: number[]; after: number[] }
export interface ReminderDate { offset: string; date: string }

function shift(d: string, days: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}
const clean = (a: number[]) => [...new Set(a.filter((n) => Number.isInteger(n) && n >= 0))].sort((x, y) => x - y)

/** Offsets are 'b<N>' (N days before due) and 'a<N>' (N days after). Sorted by date. */
export function reminderDates(dueOn: string, offsets: ReminderOffsets): ReminderDate[] {
  const out: ReminderDate[] = [
    ...clean(offsets.before).filter((n) => !(n === 0 && clean(offsets.after).includes(0))).map((n) => ({ offset: `b${n}`, date: shift(dueOn, -n) })),
    ...clean(offsets.after).map((n) => ({ offset: `a${n}`, date: shift(dueOn, n) })),
  ]
  return out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))
}

export function reminderKey(demandId: string, offset: string): string {
  return `${demandId}:${offset}`
}

/** Reminders due on or before today whose key is not yet sent. One per offset. */
export function dueReminders(demandId: string, dueOn: string, offsets: ReminderOffsets, today: string, sentKeys: Iterable<string>): (ReminderDate & { key: string })[] {
  const sent = new Set(sentKeys)
  return reminderDates(dueOn, offsets)
    .filter((r) => r.date <= today)
    .map((r) => ({ ...r, key: reminderKey(demandId, r.offset) }))
    .filter((r) => !sent.has(r.key))
}

// A cancelled or archived booking owes nothing, as the booking stands now; its rows stay for the accounts.
export const isLapsed = (booking: { status?: unknown; archived?: unknown } | undefined) => booking?.status === 'cancelled' || booking?.archived === true

// Rows made before they named their booking still name their deal.
export function bookingOf(row: object): string {
  const { bookingId, dealId } = row as { bookingId?: unknown; dealId?: unknown }
  if (typeof bookingId === 'string' && bookingId) return bookingId
  return typeof dealId === 'string' && dealId ? `B-${dealId}` : ''
}

export function withoutLapsed<T extends object>(payments: T[], bookings: Record<string, unknown>[]): T[] {
  const off = new Set(bookings.filter(isLapsed).map(booking => booking.id))
  return payments.filter(payment => !off.has(bookingOf(payment)))
}
