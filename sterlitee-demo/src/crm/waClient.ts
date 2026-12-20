import { useEffect, useState } from 'react'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'

// wa_messages/{wamid}: inbound docs carry `text`, outbound docs carry `body`; `at` is an ISO string.
export type WaMessage = { id: string; direction: 'in' | 'out'; status: string; text: string; template: string; at: number; error: string; bot: boolean }
export type WaTick = 'received' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed'

const WINDOW_MS = 24 * 3600_000

const str = (value: unknown) => (typeof value === 'string' ? value : '')

// Firestore timestamps, ISO strings and epoch numbers all show up depending on who wrote the field.
export function millisOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') return Date.parse(value) || 0
  if (value && typeof value === 'object') {
    const stamp = value as { toMillis?: () => number; seconds?: number }
    const at = typeof stamp.toMillis === 'function' ? stamp.toMillis() : typeof stamp.seconds === 'number' ? stamp.seconds * 1000 : 0
    return Number.isFinite(at) ? at : 0
  }
  return 0
}

export const windowRemainingMs = (lastInboundAt: unknown, now: number): number => {
  const at = millisOf(lastInboundAt)
  // A future time beyond 60 s of clock skew is distrusted, as on the server.
  return at && at <= now + 60_000 ? Math.min(WINDOW_MS, Math.max(0, at + WINDOW_MS - now)) : 0
}
export const isWindowOpen = (lastInboundAt: unknown, now: number): boolean => windowRemainingMs(lastInboundAt, now) > 0

export function countdownText(remainingMs: number): string {
  if (!(remainingMs > 0)) return 'Reply window closed'
  const minutes = Math.ceil(remainingMs / 60_000)
  const hours = Math.floor(minutes / 60)
  return `${hours > 0 ? `${hours}h ` : ''}${minutes % 60}m left to reply`
}

export function tickState(direction: string, rawStatus: string): WaTick {
  if (direction === 'in') return 'received'
  const status = rawStatus.toLowerCase()
  if (status === 'read' || status === 'delivered' || status === 'sent' || status === 'failed') return status
  return 'queued'
}

export const TICK_MARKS: Record<WaTick, string> = { received: '', queued: '◷', sent: '✓', delivered: '✓✓', read: '✓✓', failed: '!' }

export function parseMessage(id: string, raw: Record<string, unknown>): WaMessage {
  const direction = raw.direction === 'in' ? 'in' : 'out'
  const error = typeof raw.error === 'string' ? raw.error : raw.error && typeof raw.error === 'object' ? str((raw.error as { title?: unknown }).title) : ''
  const template = str(raw.template)
  return {
    id, direction, status: str(raw.status), at: millisOf(raw.at), error, bot: raw.bot === true,
    text: str(direction === 'in' ? raw.text : raw.body || raw.text) || (template ? `Template: ${template}` : direction === 'in' && str(raw.type) && raw.type !== 'text' ? '[media]' : ''), template,
  }
}

export const sortMessages = (messages: WaMessage[]): WaMessage[] => [...messages].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))

type CrmTemplate = { id: string; name: string; channel: string; api?: { enabled?: boolean; name?: string; language?: string } }

// With `statuses` (wa_templates) only APPROVED templates are offered.
// Without it (not loaded, or the read was refused) every live template is offered and Meta rejects the rest.
export function pickableTemplates<TTemplate extends CrmTemplate>(templates: TTemplate[], statuses: Record<string, { status: string }> | null): TTemplate[] {
  return templates.filter(template => {
    if (template.channel !== 'whatsapp' || template.api?.enabled !== true || !template.api.name) return false
    return !statuses || statuses[`${template.api.name}_${template.api.language || 'en'}`]?.status === 'APPROVED'
  })
}

export const newNonce = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)

export function friendlySendError(error: unknown): string {
  const raw = (error ?? {}) as { code?: unknown; message?: unknown }
  const code = str(raw.code)
  const message = str(raw.message)
  if (code.endsWith('permission-denied')) return message || 'You cannot send WhatsApp messages on this lead.'
  if (code.endsWith('unauthenticated')) return 'Please sign in again.'
  if (code.endsWith('failed-precondition') || code.endsWith('invalid-argument') || code.endsWith('not-found') || code.endsWith('resource-exhausted')) return message || 'Check the message and try again.'
  return 'Something went wrong. Try again.'
}

export type SendInput = { leadId: string; text?: string; templateId?: string; nonce: string }
export const sendWhatsApp = (input: SendInput) => httpsCallable<SendInput, { outboxId: string }>(functions, 'waSendManual')(input).then(result => result.data)

export function useWaMessages(leadId: string, enabled: boolean): WaMessage[] {
  const [messages, setMessages] = useState<WaMessage[]>([])
  useEffect(() => {
    if (!enabled || !leadId) return undefined
    return onSnapshot(query(collection(db, 'wa_messages'), where('leadId', '==', leadId)), snapshot => {
      setMessages(sortMessages(snapshot.docs.map(row => parseMessage(row.id, row.data()))))
    }, () => setMessages([]))
  }, [enabled, leadId])
  return messages
}

// Meta approval status per `${name}_${language}`; null until loaded or when the rules refuse the read, so the caller falls back to every live template.
export function useApprovalStatuses(enabled: boolean): Record<string, { status: string }> | null {
  const [items, setItems] = useState<Record<string, { status: string }> | null>(null)
  useEffect(() => {
    if (!enabled) return undefined
    return onSnapshot(collection(db, 'wa_templates'), snapshot => {
      setItems(Object.fromEntries(snapshot.docs.map(row => [row.id, { status: str(row.data().status).toUpperCase() }])))
    }, () => setItems(null))
  }, [enabled])
  return items
}

// The bot's state for one lead. waBotPausedUntil (epoch ms) is mirrored onto the lead by the bot; the session itself is server-only.
export type BotState = { kind: 'active' } | { kind: 'paused'; until: number } | { kind: 'off' }

export function botState(bot: { enabled: boolean; testNumbers: string[] }, lead: Record<string, unknown>, now: number): BotState {
  const digits = (value: unknown) => String(value ?? '').replace(/\D/g, '').slice(-10)
  const key = digits(lead.phone)
  if (!bot.enabled || (bot.testNumbers.length > 0 && !bot.testNumbers.some(number => digits(number) === key))) return { kind: 'off' }
  const until = Number(lead.waBotPausedUntil)
  return Number.isFinite(until) && until > now ? { kind: 'paused', until } : { kind: 'active' }
}

export const canResumeBot = (isMarketingOrAdmin: boolean, leadOwnerEmail: unknown, userEmail: string) => isMarketingOrAdmin || (userEmail !== '' && String(leadOwnerEmail ?? '').trim().toLowerCase() === userEmail.trim().toLowerCase())

export const resumeBot = (leadId: string) => httpsCallable<{ leadId: string }, { ok: true }>(functions, 'waBotResume')({ leadId }).then(result => result.data)

export function friendlyResumeError(error: unknown): { message: string; unavailable: boolean } {
  const code = String((error as { code?: unknown } | null)?.code ?? '')
  if (/not-found|unimplemented/.test(code)) return { message: 'Resume is not available yet.', unavailable: true }
  if (/permission-denied/.test(code)) return { message: 'Only the owner, an admin or marketing can resume the bot.', unavailable: false }
  return { message: 'Could not resume the bot. Try again.', unavailable: false }
}
