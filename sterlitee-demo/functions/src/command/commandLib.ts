// Command centre totals. Pure; money in paise; days are India calendar days.
import { forecastByMonth, overdueByOwner, type ForecastRow } from '../crm/collectionForecastLib'

type Row = Record<string, unknown>

export const BLOCKS = ['sales', 'collections', 'marketing', 'people', 'exceptions'] as const
export type Block = (typeof BLOCKS)[number]

export type CommandSettings = {
  windows: number[]
  blocks: Record<Block, string[]>
  overdueDays: number
  staleLeadDays: number
  approvalDays: number
  taskOverdueDays: number
  cacheMinutes: number
}

// Admin always sees every block. A role listed here still sees only what it may read.
export const DEFAULT_COMMAND: CommandSettings = {
  windows: [30, 60, 90],
  blocks: { sales: ['manager', 'executive'], collections: ['manager', 'accounts'], marketing: ['manager'], people: ['manager'], exceptions: ['manager', 'accounts', 'executive'] },
  overdueDays: 7,
  staleLeadDays: 7,
  approvalDays: 3,
  taskOverdueDays: 1,
  cacheMinutes: 15,
}

// crm_settings.doc.command. A missing or bad value takes the default; an empty role list leaves admin only.
export function sanitizeCommand(raw: unknown): CommandSettings {
  const stored = (raw ?? {}) as Row
  const d = DEFAULT_COMMAND
  const whole = (value: unknown, min: number, max: number, fallback: number): number =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : fallback
  const windows = Array.isArray(stored.windows)
    ? [...new Set(stored.windows.filter((days): days is number => Number.isInteger(days) && days >= 1 && days <= 365))].sort((a, b) => a - b).slice(0, 4)
    : []
  const blocks = (stored.blocks ?? {}) as Row
  return {
    windows: windows.length ? windows : d.windows,
    blocks: Object.fromEntries(BLOCKS.map(block => [block, Array.isArray(blocks[block]) ? (blocks[block] as unknown[]).filter((role): role is string => typeof role === 'string') : d.blocks[block]])) as Record<Block, string[]>,
    overdueDays: whole(stored.overdueDays, 0, 365, d.overdueDays),
    staleLeadDays: whole(stored.staleLeadDays, 1, 365, d.staleLeadDays),
    approvalDays: whole(stored.approvalDays, 0, 365, d.approvalDays),
    taskOverdueDays: whole(stored.taskOverdueDays, 0, 365, d.taskOverdueDays),
    cacheMinutes: whole(stored.cacheMinutes, 1, 1440, d.cacheMinutes),
  }
}

export const DAY_MS = 86_400_000

// A stored time as milliseconds: a number, an ISO string or a Firestore timestamp; NaN when there is none.
export function msOf(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Date.parse(value)
  const stamp = value as { toDate?: () => Date } | null | undefined
  return stamp?.toDate ? stamp.toDate().getTime() : NaN
}

export const istDate = (ms: number): string => (Number.isFinite(ms) ? new Date(ms + 19_800_000).toISOString().slice(0, 10) : '')

export const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

// "The last N days" includes today.
const since = (today: string, days: number): string => addDays(today, 1 - days)

// `bookings` are the deals the dashboard counts, less the cancelled ones; deal values are in rupees.
export function salesTotals(bookings: Row[], today: string, windows: number[]) {
  return windows.map(days => {
    const made = bookings.filter(deal => {
      const day = istDate(msOf(deal.created))
      return day >= since(today, days) && day <= today
    })
    return { days, bookings: made.length, valuePaise: made.reduce((sum, deal) => sum + (Number.isFinite(deal.value) ? Math.round((deal.value as number) * 100) : 0), 0) }
  })
}

// Money received in the last N days and falling due in today and the N - 1 days after it.
export function collectionTotals(due: ForecastRow[], receipts: Row[], today: string, windows: number[]) {
  const live = receipts.filter(receipt => receipt.status === 'active' && !receipt.reversalOf)
  const overdue = overdueByOwner(due, today)
  return {
    overduePaise: overdue.reduce((sum, owner) => sum + owner.paise, 0),
    overdueCount: overdue.reduce((sum, owner) => sum + owner.count, 0),
    windows: windows.map(days => {
      // The receivables forecast splits certified from uncertified; its months are added up to the window's end.
      const buckets = forecastByMonth(due.filter(row => row.dueOn && row.dueOn <= addDays(today, days - 1)), today)
      return {
        days,
        collectedPaise: live.filter(receipt => String(receipt.receivedOn) >= since(today, days) && String(receipt.receivedOn) <= today).reduce((sum, receipt) => sum + (Number(receipt.amountPaise) || 0), 0),
        duePaise: buckets.reduce((sum, bucket) => sum + bucket.totalPaise, 0),
        certifiedPaise: buckets.reduce((sum, bucket) => sum + bucket.certifiedPaise, 0),
        uncertifiedPaise: buckets.reduce((sum, bucket) => sum + bucket.uncertifiedPaise, 0),
      }
    }),
  }
}

// One row per person, from records the caller may read.
export function peopleTotals(input: { bookings: Row[]; visits: Row[]; openTasks: Row[]; overdueTasks: Row[] }, doneStates: string[], today: string, days: number) {
  const people = new Map<string, { email: string; bookings: number; visitsDone: number; openTasks: number; overdueTasks: number }>()
  const count = (rows: Row[], key: 'bookings' | 'visitsDone' | 'openTasks' | 'overdueTasks') => {
    for (const row of rows) {
      const email = String(row.execEmail ?? '').toLowerCase()
      if (!email) continue
      const person = people.get(email) ?? people.set(email, { email, bookings: 0, visitsDone: 0, openTasks: 0, overdueTasks: 0 }).get(email)!
      person[key] += 1
    }
  }
  const recent = (value: unknown) => {
    const day = istDate(msOf(value))
    return day >= since(today, days) && day <= today
  }
  count(input.bookings.filter(deal => recent(deal.created)), 'bookings')
  count(input.visits.filter(visit => doneStates.includes(String(visit.status)) && recent(visit.when)), 'visitsDone')
  count(input.openTasks, 'openTasks')
  count(input.overdueTasks, 'overdueTasks')
  return [...people.values()].sort((a, b) => a.email.localeCompare(b.email))
}
