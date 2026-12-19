import type { Firestore } from 'firebase-admin/firestore'
import { graph, GRAPH_BASE } from './graphClient'
import { withPageToken } from './metaToken'
import { processLeadgen, type FetchLike } from './metaProcess'
import type { MetaLead, MetaSettings } from './metaLib'

export const MAX_PER_CALL = 500
const PAGE_SIZE = 100
const MAX_PAGES = 20
const LEAD_FIELDS = 'id,created_time,field_data,form_id,ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name,platform'

export type BackfillResult = { created: number; duplicate: number; skipped: number; failed: number; seen: number; cursor?: string; truncated?: boolean }
type Page = { data?: MetaLead[]; paging?: { next?: string; cursors?: { after?: string } } }
type Settings = { meta: MetaSettings; googleAdsAssignees?: string[] }

// Pages /{formId}/leads (newest first) through processLeadgen, at most MAX_PER_CALL per call. `cursor` in the result means more remain.
export async function backfillForm(
  db: Firestore,
  settings: Settings,
  opts: { formId: string; sinceSeconds: number; token: string; dryRun: boolean; cursor?: string; pageId?: string; base?: string },
): Promise<BackfillResult> {
  const result: BackfillResult = { created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0 }
  const filtering = JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: opts.sinceSeconds - 1 }])
  let query: Record<string, string | number | undefined> = { fields: LEAD_FIELDS, limit: PAGE_SIZE, filtering, after: opts.cursor }
  let cursor: string | undefined
  let truncated = false
  for (let fetched = 0; fetched < MAX_PAGES; fetched++) {
    const pageCursor = typeof query.after === 'string' ? query.after : undefined
    const base = opts.base ?? GRAPH_BASE
    const page = await withPageToken(opts.token, opts.pageId ?? '', base, token => graph<Page>(`${opts.formId}/leads`, { token, base, query }))
    let capped = false
    for (const lead of page.data ?? []) {
      // Cap hit inside a page: resume from this page's own cursor; the re-read leads are skipped as duplicates.
      if (result.seen >= MAX_PER_CALL) { capped = true; break }
      result.seen++
      if (opts.dryRun) continue
      // The lead is already in hand, so processLeadgen's own Graph fetch is answered locally.
      const local: FetchLike = async () => ({ ok: true, status: 200, json: async () => lead })
      try {
        const outcome = await processLeadgen(db, settings, { leadgenId: lead.id, formId: opts.formId, pageId: opts.pageId ?? '', adId: lead.ad_id ?? '' }, opts.token, local)
        if (outcome === 'created' || outcome === 'duplicate') result[outcome]++
        else if (outcome === 'fetch_failed') result.failed++
        else result.skipped++
      } catch {
        result.failed++
      }
    }
    if (capped) { cursor = pageCursor; truncated = !pageCursor; break }
    const next = page.paging?.next
    cursor = undefined
    if (!next) break
    const params = new URL(next).searchParams
    cursor = page.paging?.cursors?.after ?? params.get('after') ?? undefined
    if (!cursor) { truncated = true; break }
    if (result.seen >= MAX_PER_CALL) break
    query = Object.fromEntries([...params].filter(([key]) => key !== 'access_token'))
  }
  if (cursor) result.cursor = cursor
  if (truncated) result.truncated = true
  return result
}
