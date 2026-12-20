// Loan / registration / handover progress and IST-safe date maths. Pure.
export interface ChecklistItem { done?: boolean; hidden?: boolean }

export function checklistProgress(items: ChecklistItem[]): { done: number; total: number; pct: number } {
  const visible = items.filter(i => !i.hidden)
  const done = visible.filter(i => i.done).length
  return { done, total: visible.length, pct: visible.length ? Math.round((done / visible.length) * 100) : 0 }
}

const IST_OFFSET_MS = 330 * 60_000
const pad = (n: number) => String(n).padStart(2, '0')

// Calendar date (y, m 0-based, d) of an instant or YYYY-MM-DD string, as seen in IST.
function istParts(input: Date | string): { y: number; m: number; d: number } {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const [y, m, d] = input.split('-').map(Number)
    const chk = new Date(Date.UTC(y, m - 1, d))
    if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m - 1 || chk.getUTCDate() !== d) throw new Error('Invalid date')
    return { y, m: m - 1, d }
  }
  if (input == null || typeof input === 'boolean') throw new Error('Invalid date')
  const t = new Date(input).getTime()
  if (!Number.isFinite(t)) throw new Error('Invalid date')
  const s = new Date(t + IST_OFFSET_MS)
  return { y: s.getUTCFullYear(), m: s.getUTCMonth(), d: s.getUTCDate() }
}

// Adds whole months in IST, clamping to month end (31 Jan + 1 month = 28/29 Feb). Returns YYYY-MM-DD.
export function addMonthsIst(input: Date | string, months: number): string {
  if (!Number.isInteger(months)) throw new Error('months must be a whole number')
  const { y, m, d } = istParts(input)
  const total = y * 12 + m + months
  const ny = Math.floor(total / 12)
  const nm = total - ny * 12
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate()
  return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, last))}`
}

export const dlpEndsOn = (possessionOn: Date | string, dlpMonths: number): string => addMonthsIst(possessionOn, dlpMonths)

export const warrantyEndsOn = (startOn: Date | string, warrantyMonths: number): string => addMonthsIst(startOn, warrantyMonths)

// Warranty end per handover item; items without a positive month count are skipped.
export function warrantyEnds(
  items: { id: string; warrantyMonths?: number }[],
  possessionOn: Date | string,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const it of items) {
    const m = Number(it.warrantyMonths)
    if (Number.isInteger(m) && m > 0) out[it.id] = warrantyEndsOn(possessionOn, m)
  }
  return out
}
