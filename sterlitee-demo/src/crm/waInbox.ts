// Pure helpers for the WhatsApp page. wa_messages docs: { direction: 'in' | 'out', leadId, to?, text?, body?, status, at: ISO }.
export type WaMessage = { id?: string; direction?: string; leadId?: string; to?: string; phoneKey?: string; text?: string; body?: string; status?: string; at?: string; template?: string | null }
export type Conversation = { leadId: string; messages: number; lastInboundAt: string; lastAt: string; preview: string; windowOpen: boolean }

export const WINDOW_MS = 24 * 60 * 60 * 1000
const IST_MS = 330 * 60 * 1000
const time = (iso?: string) => { const value = Date.parse(iso ?? ''); return Number.isFinite(value) ? value : 0 }
const bodyOf = (message: WaMessage) => (message.text || message.body || (message.template ? `[template ${message.template}]` : '')).trim()

// The 24 h customer-service window is open while the last inbound message is under 24 h old.
export const isWindowOpen = (lastInboundAt: string | undefined, now: number): boolean => {
  const at = time(lastInboundAt)
  return at > 0 && now - at < WINDOW_MS && at <= now + 60_000
}

// One row per lead, newest inbound first; leads that never wrote in come after, ordered by their last message.
export function groupConversations(messages: WaMessage[], now: number): Conversation[] {
  const byLead = new Map<string, WaMessage[]>()
  for (const message of messages) if (message.leadId) byLead.set(message.leadId, [...(byLead.get(message.leadId) ?? []), message])
  return [...byLead.entries()].map(([leadId, list]) => {
    const last = list.reduce((a, b) => (time(b.at) >= time(a.at) ? b : a))
    const inbound = list.filter(item => item.direction === 'in')
    const lastInboundAt = inbound.length ? inbound.reduce((a, b) => (time(b.at) >= time(a.at) ? b : a)).at ?? '' : ''
    return { leadId, messages: list.length, lastInboundAt, lastAt: last.at ?? '', preview: bodyOf(last), windowOpen: isWindowOpen(lastInboundAt, now) }
  }).sort((a, b) => time(b.lastInboundAt) - time(a.lastInboundAt) || time(b.lastAt) - time(a.lastAt) || a.leadId.localeCompare(b.leadId))
}

export const istDay = (instant: number | string): string => {
  const ms = typeof instant === 'string' ? time(instant) : Number.isFinite(instant) ? instant : 0
  return new Date(ms + IST_MS).toISOString().slice(0, 10)
}

const todaysOutbound = (messages: WaMessage[], now: number) => messages.filter(item => item.direction === 'out' && time(item.at) > 0 && istDay(item.at as string) === istDay(now))

// Distinct recipients messaged since IST midnight (the daily cap counts these).
export const uniqueRecipientsToday = (messages: WaMessage[], now: number): number =>
  new Set(todaysOutbound(messages, now).map(item => item.to || item.leadId || '').filter(Boolean)).size

export type StatusCounts = { sent: number; delivered: number; read: number; failed: number }
// Cumulative: a read message was also delivered and sent; failed ones were never sent.
export function statusCountsToday(messages: WaMessage[], now: number): StatusCounts {
  const counts: StatusCounts = { sent: 0, delivered: 0, read: 0, failed: 0 }
  for (const item of todaysOutbound(messages, now)) {
    if (item.status === 'failed') { counts.failed++; continue }
    counts.sent++
    if (item.status === 'delivered' || item.status === 'read') counts.delivered++
    if (item.status === 'read') counts.read++
  }
  return counts
}

export const countBy = <T,>(items: T[], key: (item: T) => string | undefined): Record<string, number> =>
  items.reduce<Record<string, number>>((acc, item) => { const name = key(item) || 'UNKNOWN'; acc[name] = (acc[name] ?? 0) + 1; return acc }, {})

// Lead name for display; ids the user may not see (or that no longer exist) read "Unknown lead" with the id kept as secondary text.
export const leadDisplay = (leadId: string, names: Record<string, string> = {}): { name: string; id: string } => ({
  name: Object.prototype.hasOwnProperty.call(names, leadId) && names[leadId].trim() ? names[leadId] : 'Unknown lead',
  id: leadId,
})
