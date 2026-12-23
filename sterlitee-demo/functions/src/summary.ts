import './options'
import { FieldPath, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { sanitizeLists } from './crm/listsLib'
import { isArchivedLead } from './archived'
import { isFinalLeadFor } from './crm/finalStatuses'
import { onlyScoreChanged } from './crm/scoringLib'
import { computeKpis, sanitizeDashboard } from './crm/summaryLib'
import { istDate } from './googleAdsLib'

const SUMMARY_PATH = 'shared_documents/dashboard_summary'

// Timestamps (created) become ISO strings so computeKpis sees the same shapes the app does.
const plain = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value && typeof (value as { toDate?: unknown }).toDate === 'function' ? (value as { toDate: () => Date }).toDate().toISOString() : value]))

// Full recompute from the collections: cheap at a few hundred rows, and it cannot drift from the app's own figures.
export async function recomputeSummary(db: Firestore, options: { reconcile?: boolean } = {}): Promise<void> {
  const [leads, deals, units, visits, settings, current, leadSettings] = await Promise.all([
    db.collection('crm_leads').get(), db.collection('crm_deals').get(), db.collection('crm_units').get(), db.collection('crm_visits').get(),
    db.doc('shared_documents/crm_settings').get(), db.doc(SUMMARY_PATH).get(),
    db.doc('shared_documents/lead_settings').get(),
  ])
  const rows = (snapshot: typeof leads) => snapshot.docs.map(row => ({ ...plain(row.data()), id: row.id }))
  const config = (settings.data() as { doc?: { lists?: unknown; dashboard?: unknown } } | undefined)?.doc
  const result = computeKpis({ leads: rows(leads).filter(lead => !isArchivedLead(lead)), deals: rows(deals), inventory: rows(units), visits: rows(visits) }, sanitizeLists(config?.lists), sanitizeDashboard(config?.dashboard), new Date(), 'Asia/Kolkata', isFinalLeadFor(leadSettings.data()))
  const previous = (current.data() as { doc?: { kpis?: unknown; stageCounts?: unknown; reconciledAt?: string } } | undefined)?.doc
  const unchanged = JSON.stringify(previous?.kpis) === JSON.stringify(result.kpis) && JSON.stringify(previous?.stageCounts) === JSON.stringify(result.stageCounts)
  if (unchanged && !options.reconcile) return
  const now = new Date().toISOString()
  await db.doc(SUMMARY_PATH).set({ doc: { kpis: result.kpis, stageCounts: result.stageCounts, updatedAt: now, reconciledAt: options.reconcile ? now : previous?.reconciledAt ?? '' }, updatedAt: now })
}

// 512MiB: each run loads every lead, deal, unit and visit. maxInstances bounds concurrent full loads during bulk writes.
const FULL_LOAD = { memory: '512MiB', maxInstances: 5 } as const
const onChange = (document: string) => onDocumentWritten({ document, ...FULL_LOAD }, async () => recomputeSummary(getFirestore()))
type LeadEvent = { data?: { before: { exists: boolean; data: () => Record<string, unknown> | undefined }; after: { exists: boolean; data: () => Record<string, unknown> | undefined } } }

// The nightly score job rewrites many leads; its score-only writes never change the KPIs, so skip them.
export async function leadSummaryHandler(event: LeadEvent, db: Firestore = getFirestore()): Promise<void> {
  const before = event.data?.before, after = event.data?.after
  if (before?.exists && after?.exists && onlyScoreChanged(before.data() ?? null, after.data() ?? {})) return
  await recomputeSummary(db)
}
export const summaryOnLead = onDocumentWritten({ document: 'crm_leads/{id}', ...FULL_LOAD }, event => leadSummaryHandler(event as unknown as LeadEvent))
export const summaryOnDeal = onChange('crm_deals/{id}')
export const summaryOnUnit = onChange('crm_units/{id}')
export const summaryOnVisit = onChange('crm_visits/{id}')

// Each day of wa_stats holds the numbers messaged that day; the sending limit reads today's only.
export async function purgeWaStats(db: Firestore, now = new Date()): Promise<void> {
  const old = await db.collection('wa_stats').where(FieldPath.documentId(), '<', istDate(new Date(now.getTime() - 7 * 86_400_000))).get()
  await Promise.all(old.docs.map(day => day.ref.delete()))
}

export const summaryNightly = onSchedule({ schedule: '30 2 * * *', timeZone: 'Asia/Kolkata', retryCount: 0, memory: '512MiB' }, async () => {
  await purgeWaStats(getFirestore())
  await recomputeSummary(getFirestore(), { reconcile: true })
})
