import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

export type MetaForm = { id: string; name: string; status: string; questions: { key: string; label: string; type: string }[] }
export type BackfillCounts = { created: number; duplicate: number; skipped: number; failed: number; seen: number }
export type BackfillPage = BackfillCounts & { cursor?: string }

const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'metaAdmin')(data).then(result => result.data)

export const listForms = () => call<{ forms: MetaForm[] }>({ action: 'listForms' }).then(data => data.forms)
export const retryLead = (leadgenId: string) => call<{ outcome: string }>({ action: 'retry', leadgenId }).then(data => data.outcome)
export const subscribePage = () => call<{ subscribed: boolean }>({ action: 'subscribePage' })
export const backfillPage = (formId: string, since: string, dryRun: boolean, cursor?: string) => call<BackfillPage>({ action: 'backfill', formId, since, dryRun, ...(cursor ? { cursor } : {}) })

const ZERO: BackfillCounts = { created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0 }

// Follows the cursor until Meta has no more pages; a dry run and an apply both end the same way.
export async function runBackfill(
  fetchPage: (cursor?: string) => Promise<BackfillPage>,
  onProgress: (totals: BackfillCounts, pages: number) => void = () => undefined,
  maxPages = 200,
): Promise<BackfillCounts> {
  const totals = { ...ZERO }
  let cursor: string | undefined
  for (let pages = 1; pages <= maxPages; pages++) {
    const page = await fetchPage(cursor)
    for (const key of Object.keys(ZERO) as (keyof BackfillCounts)[]) totals[key] += Number(page[key]) || 0
    onProgress({ ...totals }, pages)
    if (!page.cursor || page.cursor === cursor) break
    cursor = page.cursor
  }
  return totals
}

// A server message can end in a bare status like " [503]"; people should not see it.
export const stripErrorCode = (message: string) => message.replace(/\s*\[\d{3}\]\s*$/, '')

export function friendlyMetaError(error: unknown): string {
  const raw = (error ?? {}) as { code?: unknown; message?: unknown }
  const code = typeof raw.code === 'string' ? raw.code : ''
  const message = typeof raw.message === 'string' ? stripErrorCode(raw.message) : ''
  if (code.endsWith('permission-denied')) return 'You do not have permission to manage Meta.'
  if (code.endsWith('unauthenticated')) return 'Please sign in again.'
  if (code.endsWith('failed-precondition')) return message || 'Meta is not set up yet: add the Page id first.'
  if (code.endsWith('invalid-argument')) return message || 'Check the values and try again.'
  if (code.endsWith('unavailable')) return message || 'Meta could not be reached. Try again in a moment.'
  if (code.endsWith('deadline-exceeded')) return 'Meta took too long to answer. Try again.'
  // The SDK sets message to the bare word 'internal' for unhandled server errors.
  if (code.endsWith('internal') || code.endsWith('unknown')) return 'Something went wrong. Try again.'
  return message || 'Something went wrong. Try again.'
}
