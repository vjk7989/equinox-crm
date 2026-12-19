// One negotiation round on a deal. Rounds are append-only: stored in crm_deals/{id}/negotiations, never edited or removed.
export type NegotiationRound = { id: string; price: number; discount: number; approver: string; note: string; by: string; created: string }
export type RoundInput = { price: unknown; discount: unknown; approver: unknown; note: unknown }
export type RoundFields = { price: number; discount: number; approver: string; note: string }

export const MAX_NOTE = 500
export const MAX_APPROVER = 80

const money = (value: unknown): number | null => {
  const text = String(value ?? '').replace(/[,\s₹]/g, '')
  if (!text) return null
  const parsed = Number(text)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : NaN
}

// Price discussed is required; discount asked may be empty (0) but not above the price.
export function checkRound(input: RoundInput): { ok: true; fields: RoundFields } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const price = money(input.price)
  const discount = money(input.discount)
  const approver = String(input.approver ?? '').trim()
  const note = String(input.note ?? '').trim()
  if (price === null || Number.isNaN(price) || price <= 0) errors.price = 'Enter the price discussed'
  if (discount !== null && Number.isNaN(discount)) errors.discount = 'Enter the discount as a number'
  else if (price && discount && discount > price) errors.discount = 'Discount cannot exceed the price'
  if (!approver) errors.approver = 'Choose who approves'
  else if (approver.length > MAX_APPROVER) errors.approver = `Approver can be ${MAX_APPROVER} characters at most`
  if (note.length > MAX_NOTE) errors.note = `Note can be ${MAX_NOTE} characters at most`
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, fields: { price: price as number, discount: discount ?? 0, approver, note } }
}

// Oldest first, so the deal reads as the conversation happened; ties keep their stored order.
export const sortRounds = (rounds: NegotiationRound[]): NegotiationRound[] =>
  rounds.map((round, index) => ({ round, index })).sort((a, b) => a.round.created.localeCompare(b.round.created) || a.index - b.index).map(item => item.round)

const toIso = (value: unknown) => (typeof value === 'object' && value !== null && 'toDate' in value ? (value as { toDate: () => Date }).toDate().toISOString() : typeof value === 'string' ? value : '')

export const roundFromDoc = (id: string, data: Record<string, unknown>): NegotiationRound => ({
  id, price: Number(data.price) || 0, discount: Number(data.discount) || 0, approver: String(data.approver ?? ''), note: String(data.note ?? ''), by: String(data.by ?? ''), created: toIso(data.created),
})
