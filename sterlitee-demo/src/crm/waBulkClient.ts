import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

export type BulkFilter = { statuses: string[]; sources: string[]; projects: string[]; tags: string[]; createdFrom: string; createdTo: string }
export type BulkPreview = { matched: number; eligible: number; optedOut: number; noConsent: number; noPhone: number; capRemaining: number; sample: unknown[] }
export type BulkSent = { jobId: string; enqueued: number; skipped: number }

export const EMPTY_FILTER: BulkFilter = { statuses: [], sources: [], projects: [], tags: [], createdFrom: '', createdTo: '' }

const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'waBulk')(data).then(result => result.data)

export const previewBulk = (filter: BulkFilter, templateId: string) => call<BulkPreview>({ action: 'preview', filter, templateId })
export const sendBulk = (filter: BulkFilter, templateId: string) => call<BulkSent>({ action: 'send', filter, templateId })

export function friendlyBulkError(error: unknown): string {
  const raw = (error ?? {}) as { code?: unknown; message?: unknown }
  const code = typeof raw.code === 'string' ? raw.code : ''
  const message = typeof raw.message === 'string' ? raw.message.trim() : ''
  if (code.endsWith('permission-denied')) return 'You do not have permission to send WhatsApp campaigns.'
  if (code.endsWith('internal') || code.endsWith('unknown') || message === 'internal') return 'Something went wrong. Try again.'
  return message || 'Something went wrong. Try again.'
}

export const retryFailed = (outboxId: string) => httpsCallable<{ outboxId: string }, { outboxId: string }>(functions, 'waRetry')({ outboxId }).then(result => result.data.outboxId)
