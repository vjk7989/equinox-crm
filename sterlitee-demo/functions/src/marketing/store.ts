// Firestore reads shared by the marketing callables.
import type { Firestore, Query, QuerySnapshot, Transaction } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import type { Actor } from '../hr/auth'
import { idsWhere, sanitizeLists } from '../crm/listsLib'
import { computeKpis, sanitizeDashboard } from '../crm/summaryLib'
import { sanitizeBot } from '../waBotLib'
import { istDay, mayRunAdSync } from '../metaAdsLib'
import { addMonths, isMonth, isSpendingBill, monthSpend, sanitizeMarketing, type MarketingSettings, type ReportInput, type SpendRow } from './mktLib'

export type Row = Record<string, unknown>

export const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const idOf = (value: unknown, label: string): string => {
  const id = text(value)
  if (!id || id.includes('/')) throw new HttpsError('invalid-argument', `${label} is not valid`)
  return id
}
export const monthOf = (value: unknown): string => {
  if (!isMonth(value)) throw new HttpsError('invalid-argument', 'Month must be YYYY-MM')
  return value
}
export const paiseOf = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new HttpsError('invalid-argument', 'Amount must be whole paise, zero or more')
  return value as number
}
export const versionCheck = (stored: Row, version: unknown) => {
  if (stored.version !== version) throw new HttpsError('aborted', 'Someone else changed this record. Reload and try again.')
}

export const crmDoc = async (db: Firestore): Promise<Row> => ((await db.doc('shared_documents/crm_settings').get()).data()?.doc ?? {}) as Row

// Admin, or a role the admin lists under permissions.marketingRoles (the Meta ads permission).
export function assertMarketing(actor: Actor, doc: Row): MarketingSettings {
  if (!mayRunAdSync(actor.role, doc.permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return sanitizeMarketing(doc.marketing)
}

type Read = (query: Query) => Promise<QuerySnapshot>
export const plainRead: Read = query => query.get()
export const txRead = (tx: Transaction): Read => query => tx.get(query)

// Spend rows that count: not archived, and a linked bill not cancelled or rejected since.
export async function countedSpend(db: Firestore, read: Read, query: Query): Promise<SpendRow[]> {
  const rows = (await read(query)).docs.map(doc => doc.data() as SpendRow & { archived?: boolean; billId?: string }).filter(row => row.archived !== true)
  const counted = await Promise.all(rows.map(async row => !row.billId || isSpendingBill((await db.doc(`crm_bills/${row.billId}`).get()).data()?.status)))
  return rows.filter((_, index) => counted[index])
}

// meta_ad_stats spend is in rupees. A month with no rows is absent, so typed spend is used for it.
export async function syncedMeta(db: Firestore, read: Read, from: string, to: string): Promise<{ paise: Record<string, number>; days: Record<string, number> }> {
  const snap = await read(db.collection('meta_ad_stats').where('date', '>=', `${from}-01`).where('date', '<=', `${to}-31`))
  const rupees: Record<string, number> = {}
  const dates = new Set<string>()
  for (const doc of snap.docs) {
    dates.add(String(doc.data().date))
    const month = String(doc.data().date).slice(0, 7)
    rupees[month] = (rupees[month] ?? 0) + (Number(doc.data().spend) || 0)
  }
  const days: Record<string, number> = {}
  for (const date of dates) days[date.slice(0, 7)] = (days[date.slice(0, 7)] ?? 0) + 1
  return { paise: Object.fromEntries(Object.entries(rupees).map(([month, value]) => [month, Math.round(value * 100)])), days }
}

// What a channel has spent in a month, across all projects.
export async function channelSpent(db: Firestore, read: Read, settings: MarketingSettings, month: string, channelId: string): Promise<number> {
  const rows = await countedSpend(db, read, db.collection('mkt_spend').where('month', '==', month).where('channelId', '==', channelId))
  const synced = settings.channels.some(item => item.id === channelId && item.metaSynced) ? (await syncedMeta(db, read, month, month)).paise[month] : undefined
  return monthSpend(month, rows, synced, settings).byChannel.get(channelId) ?? 0
}

const iso = (value: unknown) => (value && typeof (value as { toDate?: unknown }).toDate === 'function' ? (value as { toDate: () => Date }).toDate().toISOString() : value)

// Whole collections a caller has already read, each row with its id. `cancelled` holds the cancelled bookings.
export type LoadedRows = { leads: Row[]; deals: Row[]; visits: Row[]; cancelled: Row[] }
const plainRows = async (query: Query): Promise<Row[]> => (await query.get()).docs.map(row => ({ ...row.data(), id: row.id }))

// Everything buildReport needs for a range, including the twelve earlier months its changes compare with.
export async function loadReportInput(db: Firestore, doc: Row, settings: MarketingSettings, from: string, to: string, projectId: string, loaded?: LoadedRows): Promise<ReportInput> {
  const earliest = addMonths(from, -12)
  const [leads, deals, visits, bookings, spend, synced] = await Promise.all([
    loaded?.leads ?? plainRows(db.collection('crm_leads')), loaded?.deals ?? plainRows(db.collection('crm_deals')), loaded?.visits ?? plainRows(db.collection('crm_visits')),
    loaded?.cancelled ?? plainRows(db.collection('crm_bookings').where('status', '==', 'cancelled')),
    countedSpend(db, plainRead, db.collection('mkt_spend').where('month', '>=', earliest).where('month', '<=', to)),
    syncedMeta(db, plainRead, earliest, to),
  ])
  const rows = (list: Row[]): Row[] => list.map(row => ({ ...row, created: iso(row.created) }))
  const lists = sanitizeLists(doc.lists)
  const dealRows = rows(deals)
  // A booking is cancelled by its finance record (B-<deal id>) or by the deal's own status.
  const cancelledDealIds = new Set([
    ...bookings.map(row => String(row.id).replace(/^B-/, '')),
    ...dealRows.filter(deal => ['lost', 'cancelled'].includes(String(deal.status ?? '').trim().toLowerCase())).map(deal => String(deal.id)),
  ])
  return {
    from, to, projectId, settings, qualify: sanitizeBot(doc.waBot).qualify,
    doneStates: idsWhere(lists.visitStatuses, item => item.state === 'done'),
    leads: rows(leads), visits: rows(visits),
    bookings: computeKpis({ leads: [], deals: dealRows, inventory: [], visits: [] }, lists, sanitizeDashboard(doc.dashboard)).bookings,
    cancelledDealIds, spend, synced: synced.paise, syncedDays: synced.days, today: istDay(new Date()),
  }
}
